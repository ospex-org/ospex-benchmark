import { relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { daysFolder } from './agentsHome.js';
import type { Leave, NotSent, Ready } from './askTries.js';
import { capOf, oneMoreWords, standingCap, stopOf, stopWords } from './dayCap.js';
import { dayFile, dayOf, pathIn, reckoned, untoldBefore, waitingIn, wholeOf, whyNoSum, withCost, type DayState, type Stop } from './dayFile.js';
import { underDayLock, underTellingLock, type LockWorld } from './dayLock.js';
import { mostOfCalls } from './dayMost.js';
import { NotAsked } from './gameInput.js';
import { priceOf, reserveOf, type Prices } from './modelCost.js';
import type { ModelEntrant } from './modelEntrants.js';
import { HELD_BY_CAP } from './publicRecord.js';
import type { Times } from './runClock.js';

/** What the purse of a run gets from outside: a lock with its wait, the time, the entrants with their prices, the file of the standing cap, and what tells the operator something. */
export interface PurseWorld extends LockWorld, Times {
  models: readonly ModelEntrant[];
  prices: Prices;
  dayCap: string;
  /** Puts lines where those of `err` go, and ends once all of them are written whole. It fails where they could not be. */
  tell: (lines: readonly string[]) => Promise<void>;
}

/** A call that asks for room: the file of its market, its request, and what puts either end on the market's own file. */
export interface Wanted {
  path: string;
  ready: Ready;
  /** Counts the call, at its time and with its reserve. */
  counts: (at: number, reserve: number) => void;
  /** Says that its ask waits. */
  holds: () => void;
}

/** A call that came back: the file of its market, when it went out, its cost or null where that is not known, and what puts its end on the market's own file. */
export interface Paid {
  path: string;
  at: number;
  cost: number | null;
  ends: () => void;
}

/** The one purse from which every call to a model is paid, as one run uses it. */
export interface Purse {
  /**
   * Gives leave to a call where the sum of its day and its reserve are within the cap, and has both on the disk by then.
   * Otherwise its ask waits. Once a day has reached its cap no further call gets leave under that cap.
   */
  leave: (wanted: Wanted) => Promise<Leave>;
  /** Puts the end of a call on the disk. A cost above the reserve that got leave is in the file of its day first, before the market's own file is even read, so that no loss of that one takes it back. */
  pays: (paid: Paid) => Promise<void>;
  /** Tells the operator what the cap held in this run, and what no run could say of an earlier day. Each run ends with it, also one that stops early. */
  end: () => Promise<void>;
}

/** Why a call does not go out that the cap holds back. */
export const HELD: NotSent = { why: HELD_BY_CAP, words: "The cap on what a day's asks cost held it back." };

/** What the operator is told of a day in one go: the lines, the stop that they tell of, and the files of the markets whose asks they tell of. */
interface News {
  lines: string[];
  stop: Stop;
  files: readonly string[];
}

/** The purse of a run. */
export function dayPurse(home: string, world: PurseWorld): Purse {
  const { models, prices, dayCap, clock, count, err, tell } = world;
  const most = mostOfCalls(home, models, prices);
  const fileOf = (day: string): ReturnType<typeof dayFile> => dayFile(home, day, most.read);
  const heldOn = new Map<string, string[]>();
  const reserves = new Map<string, number>();
  let saidWhy: string | null = null;

  const step = ({ path, ready, counts, holds }: Wanted, reserve: number): Leave => {
    const at = clock();
    const countAt = count();
    const whyNot = ready.whyNot(at);
    if (whyNot !== null) return whyNot;
    const day = dayOf(at);
    const onDisk = fileOf(day);
    const { state, sum } = reckoned(home, onDisk.read());
    const cap = capOf(state, standingCap(dayCap));
    const stop = stopOf(state, cap);
    const file = pathIn(home, path);
    const others = state.waits.filter((wait) => wait.file !== file);
    const time = new Date(at).toISOString();
    if (stop === null && wholeOf(sum) + reserve <= cap) {
      most.keep(reserve);
      reserves.set(path, reserve);
      onDisk.write({ ...state, calls: [...state.calls, { file, at: time, most: reserve }], waits: others });
      counts(at, reserve);
      return { at, countAt };
    }
    const reached: Stop = { why: 'reached', at: time, cap, sum: wholeOf(sum), next: reserve, isTold: false };
    onDisk.write({ ...state, stop: stop ?? reached, waits: others.length < state.waits.length ? state.waits : [...others, { file, isTold: false }] });
    holds();
    heldOn.set(day, [...(heldOn.get(day) ?? []), file]);
    return HELD;
  };

  const newsOf = (day: string, held: readonly string[]): News | null => {
    const now = clock();
    const { state, sum } = reckoned(home, fileOf(day).read());
    const { stop, waits } = state;
    if (stop === null) return null;
    const isOver = dayOf(now) !== day;
    if (!stop.isTold) {
      const stopped = { day, state, sum, standing: standingCap(dayCap), waits: waitingIn(home, state, now), isOver };
      return { lines: stopWords(stop, stopped), stop, files: waits.map(({ file }) => file) };
    }
    const newly = waits.filter(({ file, isTold }) => !isTold && (isOver || held.includes(file))).map(({ file }) => file);
    return newly.length === 0 ? null : { lines: newly.map((file) => oneMoreWords(day, file)), stop, files: newly };
  };

  const tells = (day: string, held: readonly string[]): Promise<void> =>
    underTellingLock(home, world, async () => {
      const news = await underDayLock(home, world, () => newsOf(day, held));
      if (news === null || !(await isWritten(tell(news.lines)))) return;
      await underDayLock(home, world, () => {
        const onDisk = fileOf(day);
        onDisk.write(withTold(onDisk.read(), news));
      });
    });

  return {
    leave: async (wanted) => {
      const { request, body } = wanted.ready;
      const price = priceOf(request.model, prices);
      if (price === null) throw new NotAsked(`${request.model} has no price in prices/models.json, so the most that a call can cost is not known, and none goes out.`);
      try {
        return await underDayLock(home, world, () => step(wanted, reserveOf(request, body, price)));
      } catch (error) {
        const why = whyNoSum(home, error);
        if (why === null) throw error;
        wanted.holds();
        if (why !== saidWhy) for (const line of noSumWords(home, why)) err(line);
        saidWhy = why;
        return HELD;
      }
    },
    pays: async ({ path, at, cost, ends }) => {
      const costsMore = (known: number): void => {
        try {
          most.keep(known);
        } finally {
          const onDisk = fileOf(dayOf(at));
          onDisk.write(withCost(onDisk.read(), { file: pathIn(home, path), at: new Date(at).toISOString(), cost: known }));
        }
      };
      try {
        if (cost !== null && cost > (reserves.get(path) ?? 0)) await underDayLock(home, world, () => costsMore(cost));
      } catch (error) {
        if (whyNoSum(home, error) === null) throw error;
      } finally {
        ends();
      }
    },
    end: async () => {
      for (const [day, files] of heldOn) await tells(day, files);
      for (const day of untoldBefore(home, dayOf(clock()))) await tells(day, []);
    },
  };
}

/** A day of which the operator was told these news. */
const withTold = (state: DayState, { stop, files }: News): DayState => ({
  ...state,
  stop: isDeepStrictEqual(state.stop, stop) ? { ...stop, isTold: true } : state.stop,
  waits: state.waits.map((wait) => (files.includes(wait.file) ? { ...wait, isTold: true } : wait)),
});

/** Whether something was written whole. */
const isWritten = (writing: Promise<void>): Promise<boolean> =>
  writing.then(
    () => true,
    () => false,
  );

/** What the operator is told where no sum can be bounded: what happened, what it touches, and what can be done. */
const noSumWords = (home: string, why: string): string[] => [
  `What the asks of this day cost cannot be held against the cap: ${why}`,
  'No call goes out to a model until it can. An ask whose game starts by then gets no pick. Answers that came are kept. Entries, the baselines and the recording go on.',
  `The next run asks again once this is put right. Take nothing out of ${relative(home, daysFolder(home))}: a day is reckoned from what is there.`,
];
