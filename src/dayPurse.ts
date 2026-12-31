import { relative } from 'node:path';
import { daysFolder } from './agentsHome.js';
import type { Leave, NotSent, Ready } from './askTries.js';
import { capOf, oneMoreWords, reachedWords, standingCap } from './dayCap.js';
import { dayFile, dayOf, pathIn, reckoned, waitingIn, wholeOf, whyNoSum, type DayState } from './dayFile.js';
import { underDayLock, type LockWorld } from './dayLock.js';
import { NotAsked } from './gameInput.js';
import { mostOfAny, priceOf, reserveOf, type Prices } from './modelCost.js';
import type { ModelEntrant } from './modelEntrants.js';
import { HELD_BY_CAP } from './publicRecord.js';
import type { Times } from './runClock.js';

/** What the purse of a run gets from outside: a lock with its wait, the time, the entrants with their prices, and the file of the standing cap. */
export interface PurseWorld extends LockWorld, Times {
  models: readonly ModelEntrant[];
  prices: Prices;
  dayCap: string;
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

/** The one purse from which every call to a model is paid, as one run uses it. */
export interface Purse {
  /**
   * Gives leave to a call where the sum of its day and its reserve are within the cap, and has both on the disk by then.
   * Otherwise its ask waits. Once a day has reached its cap no further call gets leave under that cap.
   */
  leave: (wanted: Wanted) => Promise<Leave>;
  /** Keeps what the run's calls cost, and tells the operator what the cap holds. */
  end: () => Promise<void>;
}

/** Why a call does not go out that the cap holds back. */
export const HELD: NotSent = { why: HELD_BY_CAP, words: "The cap on what a day's asks cost held it back." };

/** The purse of a run. */
export function dayPurse(home: string, world: PurseWorld): Purse {
  const { models, prices, dayCap, clock, count, err } = world;
  const most = mostOfAny(models, prices);
  const heldOn = new Map<string, string[]>();
  let saidWhy: string | null = null;

  const step = ({ path, ready, counts, holds }: Wanted, reserve: number): Leave => {
    const at = clock();
    const countAt = count();
    const whyNot = ready.whyNot(at);
    if (whyNot !== null) return whyNot;
    const day = dayOf(at);
    const onDisk = dayFile(home, day, most);
    const { state, sum } = reckoned(home, onDisk.read());
    const cap = capOf(state, standingCap(dayCap));
    const file = pathIn(home, path);
    const others = state.waits.filter((wait) => wait.file !== file);
    const time = new Date(at).toISOString();
    if (state.reached?.cap !== cap && wholeOf(sum) + reserve <= cap) {
      onDisk.write({ ...state, calls: [...state.calls, { file, at: time, most: reserve }], waits: others });
      counts(at, reserve);
      heldOn.set(day, heldOn.get(day) ?? []);
      return { at, countAt };
    }
    const reached = state.reached?.cap === cap ? state.reached : { at: time, cap, sum, next: reserve, isTold: false };
    onDisk.write({ ...state, reached, waits: others.length < state.waits.length ? state.waits : [...others, { file, isTold: false }] });
    holds();
    heldOn.set(day, [...(heldOn.get(day) ?? []), file]);
    return HELD;
  };

  const told = (day: string, state: DayState, files: readonly string[]): DayState => {
    const { reached, waits } = state;
    if (reached === null || files.length === 0) return state;
    if (!reached.isTold) {
      for (const line of reachedWords(day, reached, standingCap(dayCap), waitingIn(home, state, clock()))) err(line);
      return { ...state, reached: { ...reached, isTold: true }, waits: waits.map((wait) => ({ ...wait, isTold: true })) };
    }
    for (const { file, isTold } of waits) if (!isTold && files.includes(file)) err(oneMoreWords(file));
    return { ...state, waits: waits.map((wait) => (files.includes(wait.file) ? { ...wait, isTold: true } : wait)) };
  };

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
    end: async () => {
      if (heldOn.size === 0) return;
      await underDayLock(home, world, () => {
        for (const [day, files] of heldOn) {
          const onDisk = dayFile(home, day, most);
          onDisk.write(told(day, reckoned(home, onDisk.read()).state, files));
        }
      });
    },
  };
}

/** What the operator is told where no sum can be bounded: what happened, what it touches, and what can be done. */
const noSumWords = (home: string, why: string): string[] => [
  `What the asks of this day cost cannot be held against the cap: ${why}`,
  'No call goes out to a model until it can. An ask whose game starts by then gets no pick. Answers that came are kept. Entries, the baselines and the recording go on.',
  `The next run asks again once this is put right. Take nothing out of ${relative(home, daysFolder(home))}: a day is reckoned from what is there.`,
];
