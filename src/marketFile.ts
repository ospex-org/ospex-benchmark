import { linkSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { z } from 'zod';
import { ownForm, textOf, type OpenAsk } from './askKeep.js';
import { MOST_TRIES } from './askTries.js';
import { SHA256_HEX, sha256Hex } from './canonical.js';
import { replaceFile } from './durableFile.js';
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

/** One call for a market: when it went out, and what came of it. */
export interface CountedCall {
  at: string;
  end: CallEnd;
}

/** How a market ended for its entrant: with a pick, or with none and why. */
export type Closed = { how: 'pick'; why: null } | { how: 'no pick'; why: ClosedBy };

/** What the disk says of one entrant and one market, over every run. */
export interface MarketState {
  /** Every call that was ever made for it. A call is here before it goes out. */
  calls: readonly CountedCall[];
  /** The time of each call that was stopped before its end and that no record tells of. It may have been paid for. */
  stopped: readonly string[];
  /** The ask whose last call came back and that has no end yet, or null. */
  came: OpenAsk | null;
  /** The SHA-256 of the public record that the next ask names: the last one, where its number had moved. Otherwise null. */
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

/** A market for which no call was ever made. */
export const UNTOUCHED: MarketState = { calls: [], stopped: [], came: null, after: null, closed: null };

/** How many of the calls that a market can ever have are not made yet. */
export const callsNotMade = (calls: readonly CountedCall[]): number => Math.max(MOST_TRIES - calls.length, 0);

/** How many more calls may go out for a market: none while an answer waits, and none once it is closed. */
export const callsLeft = ({ calls, came, closed }: MarketState): number => (came === null && closed === null ? callsNotMade(calls) : 0);

/** A market of which one more call goes out, at a time in milliseconds. */
export function withCall(state: MarketState, at: number): MarketState {
  const time = new Date(at).toISOString();
  return { ...state, calls: [...state.calls, { at: time, end: 'out' }], stopped: [...state.stopped, time] };
}

/** The calls of a market with another end of the last one. */
export const withLastEnd = (calls: readonly CountedCall[], end: CallEnd): CountedCall[] =>
  calls.map((call, index) => (index === calls.length - 1 ? { ...call, end } : call));

/** What came of a call, by the faults of its answer, or by null where it gave none. */
export function endOfAnswer(faults: readonly unknown[] | null): CallEnd {
  if (faults === null) return 'no answer';
  return faults.length === 0 ? 'answered' : 'faults';
}

const timeForm = z.string().datetime();
const cameForm = z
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

const FORM = 'market-calls-v1';
const currentForm = z
  .object({
    version: z.literal(FORM),
    calls: z.array(z.object({ at: timeForm, end: z.enum(CALL_ENDS) }).strict()),
    stopped: z.array(timeForm),
    came: cameForm,
    after: z.string().regex(SHA256_HEX).nullable(),
    closed: z
      .discriminatedUnion('how', [z.object({ how: z.literal('pick'), why: z.null() }).strict(), z.object({ how: z.literal('no pick'), why: z.enum(CLOSED_BY) }).strict()])
      .nullable(),
  })
  .strict();

/** The form of the file before the calls were counted. It was there only while something was open. */
const uncountedForm = z.object({ version: z.literal('open-ask-v1'), stopped: z.array(timeForm), came: cameForm }).strict();

const fileForm = z.discriminatedUnion('version', [currentForm, uncountedForm]);

/** The file at a path under the home folder. */
export function marketFile(home: string, path: string): MarketFile {
  const notRead = (): NotAsked => new NotAsked(`The file ${relative(home, path)} cannot be read.`);
  const bytes = (): Buffer | null => {
    try {
      return readFileSync(path);
    } catch (error) {
      if (isError(error, 'ENOENT')) return null;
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
  const write = ({ came, ...rest }: MarketState): void => replaceFile(path, textOf({ version: FORM, ...rest, came: came === null ? null : cameIn(came) }));
  const setAside = (): string | null => {
    const found = bytes();
    if (found === null) return null;
    const aside = `${path}.${sha256Hex(found)}.aside`;
    try {
      linkSync(path, aside);
    } catch (error) {
      if (!isError(error, 'EEXIST')) throw error;
    }
    return aside;
  };
  return { path, find, read, write, setAside };
}

const isError = (error: unknown, code: string): boolean => (error as NodeJS.ErrnoException).code === code;

/** An ask as the file holds it. */
const cameIn = ({ open, ...rest }: OpenAsk): object => ({ public: typeof open === 'string' ? { why: open } : { text: open.text }, ...rest });

function stateIn(text: string): MarketState | null {
  try {
    const { came, ...rest } = fileForm.parse(JSON.parse(text));
    const open = came === null ? null : openIn(came);
    if (rest.version === FORM) {
      const { version: _, ...state } = rest;
      return { ...state, came: open };
    }
    return { ...UNTOUCHED, calls: callsIn(rest.stopped, open), stopped: rest.stopped, came: open };
  } catch {
    return null;
  }
}

function openIn({ public: open, ...rest }: NonNullable<z.infer<typeof cameForm>>): OpenAsk {
  return { open: 'why' in open ? open.why : readPublicRecord(Buffer.from(open.text)), ...rest };
}

/** The calls that a file with no count tells of: those of its open ask, those that this ask says were stopped before it, and those that no record tells of. */
function callsIn(stopped: readonly string[], came: OpenAsk | null): CountedCall[] {
  const { stoppedBefore, tries } = came === null ? { stoppedBefore: [], tries: [] } : ownForm.parse(came.own);
  const out = (at: string): CountedCall => ({ at, end: 'out' });
  return [...stoppedBefore.map(({ at }) => out(at)), ...tries.map(({ at, faults }) => ({ at, end: endOfAnswer(faults) })), ...stopped.map(out)];
}
