import { relative } from 'node:path';
import { z } from 'zod';
import { textOf, type OpenAsk } from './askKeep.js';
import { MOST_TRIES } from './askTries.js';
import { SHA256_HEX } from './canonical.js';
import { bytesAt, replaceFile, setAside } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import { readPublicRecord } from './publicRecord.js';

/**
 * What came of a call. `out` is one with no end on the disk, `answered` a good answer whose number no read of the board has
 * settled yet, and `voided` a good answer that became no pick.
 */
const CALL_ENDS = ['out', 'not reached', 'no answer', 'faults', 'answered', 'voided', 'pick'] as const;
export type CallEnd = (typeof CALL_ENDS)[number];

/** Why a market is closed with no pick. */
const CLOSED_BY = ['calls used up', 'game started', 'count not read'] as const;
export type ClosedBy = (typeof CLOSED_BY)[number];

/** One call for a market: when it went out, what came of it, and what it costs. */
export interface CountedCall {
  at: string;
  end: CallEnd;
  /** What stands for its cost until that is known, in millionths of a dollar, or null for a call from before there was one. */
  reserve: number | null;
  /** Its cost in millionths of a dollar, or null while that is not known. */
  cost: number | null;
}

/** How a market ended for its entrant: with a pick, or with none and why. */
export type Closed = { how: 'pick'; why: null } | { how: 'no pick'; why: ClosedBy };

/** An ask that the cap of the day holds back: the start of its game, in milliseconds, and the ask itself, or null where the record of an earlier call says it. */
export interface HeldAsk {
  start: number;
  ask: OpenAsk | null;
}

/** What the disk says of one entrant and one market, over every run. */
export interface MarketState {
  /** Every call that was ever made for it. A call is here before it goes out. */
  calls: readonly CountedCall[];
  /** The time of each call that was stopped before its end and that no record tells of. It may have been paid for. */
  stopped: readonly string[];
  /** The ask whose last call came back and that has no end yet, or null. It is ended also where the market is closed. */
  came: OpenAsk | null;
  /** The ask that waits for room under the cap of a day, or null. */
  held: HeldAsk | null;
  /** The SHA-256 of the public record that the next ask names: the last one, where its number had moved or the cap held back its next call. Otherwise null. */
  after: string | null;
  closed: Closed | null;
}

/** The file of one entrant and one market. It stays when the market is closed. */
export interface MarketFile {
  path: string;
  /** What it says, or null where it is there and is not of its form. @throws {NotAsked} when it cannot be opened. */
  find: () => MarketState | null;
  /** What it says. @throws {NotAsked} when it cannot be read. */
  read: () => MarketState;
  write: (state: MarketState) => void;
  /** Gives the file as it stands a second name, under which it stays. Null where there is no file. */
  setAside: () => string | null;
}

/** What a person adds to the end of the name of a closed trial's file, to start the trial over. */
export const SET_ASIDE = '.closed';

/** A market for which no call was ever made. */
export const UNTOUCHED: MarketState = { calls: [], stopped: [], came: null, held: null, after: null, closed: null };

/** How many of the calls that a market can ever have are not made yet. */
export const callsNotMade = (calls: readonly CountedCall[]): number => Math.max(MOST_TRIES - calls.length, 0);

/** How many more calls may go out for a market: none while an answer waits, and none once it is closed. */
export const callsLeft = ({ calls, came, closed }: MarketState): number => (came === null && closed === null ? callsNotMade(calls) : 0);

/** A market of which one more call goes out, at a time in milliseconds and with what stands for its cost. */
export function withCall(state: MarketState, at: number, reserve: number): MarketState {
  const time = new Date(at).toISOString();
  return { ...state, held: null, calls: [...state.calls, { at: time, end: 'out', reserve, cost: null }], stopped: [...state.stopped, time] };
}

/** A market whose next call the cap of the day holds back. Of an ask that it held before, the first one stays. */
export const withHeld = (state: MarketState, held: HeldAsk): MarketState => ({ ...state, held: state.held === null ? held : { ...state.held, start: held.start } });

/** The calls of a market with what came of the one that went out at a time in milliseconds, and what that cost. Of more than one it is the last. */
export function withEnd(calls: readonly CountedCall[], at: number, came: Pick<CountedCall, 'end' | 'cost'>): CountedCall[] {
  const last = calls.map((call) => Date.parse(call.at)).lastIndexOf(at);
  return calls.map((call, index) => (index === last ? { ...call, ...came } : call));
}

/** What came of a call, by the faults of its answer, or by null where it gave none. */
export function endOfAnswer(faults: readonly unknown[] | null): CallEnd {
  if (faults === null) return 'no answer';
  return faults.length === 0 ? 'answered' : 'faults';
}

const timeForm = z.string().datetime();
const askForm = z
  .object({
    public: z.union([z.object({ text: z.string() }).strict(), z.object({ why: z.string() }).strict()]),
    own: z.record(z.unknown()),
    at: z.number().int(),
    cameAt: z.number().int(),
    start: z.number().int(),
    shown: z.object({ text: z.string(), changedAt: z.number().int() }).strict(),
  })
  .strict()
  .nullable();
const callForm = z.object({ at: timeForm, end: z.enum(CALL_ENDS) }).strict();
const sumForm = z.number().int().min(0).nullable();

/** The form of the file before a call had its cost in it. */
const withoutCostForm = z
  .object({
    version: z.literal('market-calls-v1'),
    calls: z.array(callForm),
    stopped: z.array(timeForm),
    came: askForm,
    after: z.string().regex(SHA256_HEX).nullable(),
    closed: z
      .discriminatedUnion('how', [z.object({ how: z.literal('pick'), why: z.null() }).strict(), z.object({ how: z.literal('no pick'), why: z.enum(CLOSED_BY) }).strict()])
      .nullable(),
  })
  .strict();

const FORM = 'market-calls-v2';
const currentForm = withoutCostForm.extend({
  version: z.literal(FORM),
  calls: z.array(callForm.extend({ reserve: sumForm, cost: sumForm })),
  held: z.object({ start: z.number().int(), ask: askForm }).strict().nullable(),
});

/** The form of the file before the calls were counted. It was there only while something was open. No call goes out after it. */
const uncountedForm = z.object({ version: z.literal('open-ask-v1'), stopped: z.array(timeForm), came: askForm }).strict();

const fileForm = z.discriminatedUnion('version', [currentForm, withoutCostForm, uncountedForm]);

/** The file at a path under the home folder. */
export function marketFile(home: string, path: string): MarketFile {
  const notRead = (): NotAsked => new NotAsked(`The file ${relative(home, path)} cannot be read.`);
  const bytes = (): Buffer | null => {
    try {
      return bytesAt(path);
    } catch {
      throw notRead();
    }
  };
  const find = (): MarketState | null => {
    const found = bytes();
    return found === null ? UNTOUCHED : stateIn(found.toString('utf8'));
  };
  const read = (): MarketState => {
    const state = find();
    if (state === null) throw notRead();
    return state;
  };
  const write = ({ came, held, ...rest }: MarketState): void =>
    replaceFile(path, textOf({ version: FORM, ...rest, came: askIn(came), held: held === null ? null : { ...held, ask: askIn(held.ask) } }));
  return {
    path,
    find,
    read,
    write,
    setAside: () => {
      const found = bytes();
      return found === null ? null : setAside(path, found);
    },
  };
}

/** An ask as the file holds it. */
function askIn(ask: OpenAsk | null): object | null {
  if (ask === null) return null;
  const { open, ...rest } = ask;
  return { public: typeof open === 'string' ? { why: open } : { text: open.text }, ...rest };
}

function stateIn(text: string): MarketState | null {
  try {
    const file = fileForm.parse(JSON.parse(text));
    const open = askOf(file.came);
    if (file.version === 'open-ask-v1') return open === null ? null : { ...UNTOUCHED, stopped: file.stopped, came: open, closed: { how: 'no pick', why: 'count not read' } };
    const { stopped, after, closed } = file;
    const kept = { stopped, came: open, after, closed };
    if (file.version === 'market-calls-v1') return { ...kept, calls: file.calls.map((call) => ({ ...call, reserve: null, cost: null })), held: null };
    return { ...kept, calls: file.calls, held: file.held === null ? null : { start: file.held.start, ask: askOf(file.held.ask) } };
  } catch {
    return null;
  }
}

/** An ask that the file holds. */
function askOf(ask: z.infer<typeof askForm>): OpenAsk | null {
  if (ask === null) return null;
  const { public: open, ...rest } = ask;
  return { open: 'why' in open ? open.why : readPublicRecord(Buffer.from(open.text)), ...rest };
}
