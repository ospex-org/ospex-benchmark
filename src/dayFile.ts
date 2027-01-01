import { statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod/v4';
import { askFolder, daysFolder, locksFolder, namesIn } from './agentsHome.js';
import { textOf } from './askKeep.js';
import type { MostOfCalls } from './dayMost.js';
import { bytesAt, nextTextOf, replaceFile, setAside } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import { callsNotMade, marketFile, type CountedCall, type MarketState } from './marketFile.js';
import { hasStarted } from './plannedGame.js';
import { easternCalendarDay } from './slateDate.js';

const MS_PER_DAY = 86_400_000;
const FORM = 'ask-day-v1';

const timeForm = z.iso.datetime();
const sumForm = z.int().min(0);

/** What the calls of a day come to, in millionths of a dollar: what is known as a cost, and what is a reserve that stands for one, of `notKnown` calls. */
export interface DaySum {
  known: number;
  reserve: number;
  notKnown: number;
}

const stopForm = z.discriminatedUnion('why', [
  z.strictObject({ why: z.literal('reached'), at: timeForm, cap: sumForm, sum: sumForm, next: sumForm, isTold: z.boolean() }),
  z.strictObject({ why: z.literal('file lost'), isTold: z.boolean() }),
]);

/**
 * Why no further call goes out on a day, and whether the operator was told.
 * - `reached`: the day reached a cap, with the time, that cap, the sum by then and the reserve that had no room beside it;
 * - `file lost`: the day's file was damaged or gone, and it can have said that.
 */
export type Stop = Readonly<z.infer<typeof stopForm>>;

const stateForm = z.strictObject({
  calls: z.array(z.strictObject({ file: z.string(), at: timeForm.nullable(), most: sumForm })),
  waits: z.array(z.strictObject({ file: z.string(), isTold: z.boolean() })),
  raises: z.array(z.strictObject({ at: timeForm, cap: sumForm })),
  stop: stopForm.nullable(),
});
const fileForm = stateForm.extend({ version: z.literal(FORM), day: z.iso.date() });

/**
 * What the disk says of the asks of one day. Sums are in millionths of a dollar.
 * - `calls`: the file of each call's market under the home folder, the call's time, or null for one that is only taken to
 *   have been made, and the most that it ever stood at;
 * - `waits`: the file of the market of each ask that the cap held, and whether the operator was told of it;
 * - `raises`: each cap that took the place of the standing one on this day. The last one holds;
 * - `stop`: why no further call goes out on it until another cap takes the place of the one that it has, or null.
 */
export type DayState = Readonly<z.infer<typeof stateForm>>;
type DayCall = DayState['calls'][number];

/** The file of one day. */
export interface DayFile {
  /**
   * What it says. Where there is none, or it cannot be read, it is made anew from the files of all markets. A day that had
   * a file has then reached its cap, since that file can have said so.
   */
  read: () => DayState;
  /** Puts another text in its place. One that cannot be read stays under a second name. */
  write: (state: DayState) => void;
}

/** The day of a time in the US East. */
export const dayOf = (ms: number): string => easternCalendarDay(new Date(ms).toISOString());

/** A path as a day's file names it: from the home folder, with plain slashes. */
export const pathIn = (home: string, path: string): string => relative(home, path).replaceAll('\\', '/');

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;
const dayPath = (home: string, day: string): string => join(daysFolder(home), `${day}.json`);

/** The days before one whose files say that the operator was not told of a stop, or of an ask that it held. A file that cannot be read says nothing here. */
export const untoldBefore = (home: string, before: string): string[] =>
  namesIn(daysFolder(home))
    .flatMap((name) => DAY_FILE.exec(name)?.[1] ?? [])
    .filter((day) => day < before && hasUntold(earlierDay(home, day)))
    .sort();

/** What the file of a day says that is over, or null where it cannot be read. */
function earlierDay(home: string, day: string): DayState | null {
  try {
    return stateIn(bytesAt(dayPath(home, day)), day);
  } catch {
    return null;
  }
}

const hasUntold = (state: DayState | null): boolean => state !== null && state.stop !== null && [state.stop, ...state.waits].some(({ isTold }) => !isTold);

/** The file of a day. `most` gives the most that a call can have cost of which nothing else can be read. */
export function dayFile(home: string, day: string, most: MostOfCalls['read']): DayFile {
  const path = dayPath(home, day);
  return {
    read: () => {
      const found = bytesAt(path);
      return stateIn(found, day) ?? madeAnew(home, day, { most, wasThere: found !== null });
    },
    write: (state) => {
      const text = textOf({ version: FORM, day, ...state });
      const found = bytesAt(path);
      if (found?.toString('utf8') === text) return;
      if (found !== null && stateIn(found, day) === null) setAside(path, found);
      replaceFile(path, text);
    },
  };
}

/** What the text of a day's file says, or null where there is none, or none of its form and its day. */
function stateIn(bytes: Buffer | null, day: string): DayState | null {
  try {
    const { version: _, day: named, ...state } = fileForm.parse(JSON.parse(String(bytes)));
    return named === day ? state : null;
  } catch {
    return null;
  }
}

/** What a market's file says, or null where it cannot be read. */
function marketAt(home: string, path: string): MarketState | null {
  try {
    return marketFile(home, path).find();
  } catch (error) {
    if (error instanceof NotAsked) return null;
    throw error;
  }
}

/** What the names end in of the files in a folder of locks that can be of no market: a lock, a file that is being written, and one that only tries the folder. */
const NO_MARKETS_NAME = /\.(lock|new|probe)$/;

/**
 * The names in a folder of locks, without those of files that are of no market. A person can have given a market's file a name
 * that ends as theirs do. So one of them is left out only with nothing in it, or as the next text of a file that is there too.
 */
function marketNamesIn(folder: string): string[] {
  const names = namesIn(folder);
  const isEmpty = (name: string): boolean => (statSync(join(folder, name), { throwIfNoEntry: false })?.size ?? 0) === 0;
  const isNextText = (name: string): boolean => names.some((each) => name === nextTextOf(each));
  return names.filter((name) => !(NO_MARKETS_NAME.test(name) && (isEmpty(name) || isNextText(name))));
}

/** What a file has of the name of its market's: all up to `.open.json`, or the whole of a name that a person gave it. */
const MARKET_NAME = /^(?:.+?\.open\.json|.+)/;

/** What there is of one market: the file that has its count, by its path under the home folder, and the path and the words of that file and of each one that was set aside. One that got a name of its own by hand counts as a market's too. */
interface MarketFiles {
  file: string;
  paths: readonly string[];
  states: readonly (MarketState | null)[];
}

/** What there is of each market, of trials and others alike. */
const everyMarket = (home: string): MarketFiles[] =>
  [false, true].flatMap((trial) => {
    const folder = locksFolder(askFolder(home, trial));
    const byFile = new Map<string, string[]>();
    for (const name of marketNamesIn(folder)) {
      const file = MARKET_NAME.exec(name)?.[0];
      if (file !== undefined) byFile.set(file, [...(byFile.get(file) ?? []), join(folder, name)]);
    }
    return [...byFile].map(([file, paths]) => ({ file: pathIn(home, join(folder, file)), paths, states: paths.map((path) => marketAt(home, path)) }));
  });

/** Which one of some calls a call is: its time, and how many before it have the same. */
const nameIn = <Row extends { at: string | null }>(calls: readonly Row[], call: Row): string =>
  `${call.at} ${calls.slice(0, calls.indexOf(call)).filter(({ at }) => at === call.at).length}`;

function madeAnew(home: string, day: string, { most, wasThere }: { most: MostOfCalls['read']; wasThere: boolean }): DayState {
  const markets = everyMarket(home);
  return {
    calls: markets.flatMap((market) => callsBy(market, day, most)),
    waits: markets.filter(({ states }) => states.some((state) => (state?.held ?? null) !== null)).map(({ file }) => ({ file, isTold: false })),
    raises: [],
    stop: wasThere || markets.some((market) => hasCallOf(market, day)) ? { why: 'file lost', isTold: false } : null,
  };
}

/** Whether the files of a market have a call that the file of a day counted before it went out. One with no reserve is from before there was such a file. */
const hasCallOf = ({ states }: MarketFiles, day: string): boolean =>
  states.some((state) => state?.calls.some(({ at, reserve }) => reserve !== null && dayOf(Date.parse(at)) === day));

/**
 * The calls of a day that the files of one market tell of. One whose cost they do not say counts at the most, since the
 * day's file can have known it. Where one of them cannot be read or was set aside, or the market's count could not be read,
 * each call that is missing of its two counts as one of this day, at the most: unless no such file was changed on it, or on
 * the day before.
 */
function callsBy({ file, paths, states }: MarketFiles, day: string, most: MostOfCalls['read']): DayCall[] {
  const rows = [...new Map(states.flatMap((state) => (state?.calls ?? []).map((row, _, calls): [string, CountedCall] => [nameIn(calls, row), row]))).values()];
  const known = rows.filter(({ at }) => dayOf(Date.parse(at)) === day).map(({ at, reserve, cost }) => ({ file, at, most: cost === null ? most() : Math.max(reserve ?? 0, cost) }));
  const isWhole = states.length === 1 && states.every((state) => state !== null && state.closed?.why !== 'count not read');
  if (isWhole || paths.every((path) => dayOf(statSync(path).mtimeMs + MS_PER_DAY) < day)) return known;
  return [...known, ...Array.from({ length: callsNotMade(rows) }, () => ({ file, at: null, most: most() }))];
}

/** A day of which a call came to a cost: the last one of a market at a time. */
export function withCost(state: DayState, { file, at, cost }: { file: string; at: string; cost: number }): DayState {
  const last = state.calls.map((call) => call.file === file && call.at === at).lastIndexOf(true);
  if (last < 0) return { ...state, calls: [...state.calls, { file, at, most: cost }] };
  return { ...state, calls: state.calls.map((call, index) => (index === last ? { ...call, most: Math.max(call.most, cost) } : call)) };
}

/** A day by what the files of its calls say now: what the calls come to, how many of them have no end, and the day with the most that each one ever stood at. */
export interface Reckoned {
  state: DayState;
  sum: DaySum;
  out: number;
}

/** Reckons a day: each call at its cost where its market's file has one, and otherwise at its reserve or the most that it ever stood at, whichever is more. */
export function reckoned(home: string, state: DayState): Reckoned {
  const markets = new Map([...new Set(state.calls.map(({ file }) => file))].map((file) => [file, marketAt(home, join(home, file))]));
  const calls = state.calls.map((call) => {
    const name = nameIn(state.calls.filter(({ file }) => file === call.file), call);
    const row = markets.get(call.file)?.calls.find((each, _, rows) => nameIn(rows, each) === name);
    const cost = row?.cost ?? null;
    const stands = cost ?? Math.max(row?.reserve ?? 0, call.most);
    return { call: { ...call, most: Math.max(call.most, stands) }, stands, isKnown: cost !== null, isOut: row?.end === 'out' };
  });
  const sumWhere = (isKnown: boolean): number => calls.reduce((sum, each) => (each.isKnown === isKnown ? sum + each.stands : sum), 0);
  return {
    state: { ...state, calls: calls.map(({ call }) => call) },
    sum: { known: sumWhere(true), reserve: sumWhere(false), notKnown: calls.filter(({ isKnown }) => !isKnown).length },
    out: calls.filter(({ isOut }) => isOut).length,
  };
}

/** Why what a day is reckoned from cannot be used, or null for an error that says nothing of it. Not each error of the disk names its file. */
export function whyNoSum(home: string, error: unknown): string | null {
  if (error instanceof NotAsked) return error.message;
  const { code, path } = error as NodeJS.ErrnoException;
  if (code === undefined) return null;
  return `${path === undefined ? 'A file under days' : pathIn(home, path)} cannot be used (${code}).`;
}

/** Both parts of a day's sum. */
export const wholeOf = ({ known, reserve }: DaySum): number => known + reserve;

/** An ask that waits for room: the file of its market, and the start of its game in milliseconds. */
export interface Wait {
  file: string;
  start: number;
}

/** The asks of a day that still wait at a time, by the starts of their games. */
export const waitingIn = (home: string, { waits }: DayState, now: number): Wait[] =>
  waits
    .flatMap(({ file }) => {
      const held = marketAt(home, join(home, file))?.held ?? null;
      return held === null || hasStarted(held.start, now) ? [] : [{ file, start: held.start }];
    })
    .sort((one, other) => one.start - other.start);
