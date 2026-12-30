import { relative } from 'node:path';
import type { Ask } from './ask.js';
import { keepAsk, keepStopped, openAskOf, type KeptFiles, type KeptPicks, type OpenAsk, type Place } from './askKeep.js';
import type { OpenFile } from './askLock.js';
import { askTwice, isAnotherDue, type NotSent, type Try, type TryWorld } from './askTries.js';
import { orInstead } from './failedStep.js';
import type { Listed } from './plannedGame.js';
import { hasAnswer, NOT_READ_YET, picksIn, publicRecords, STOOD, isEndOf, type Again } from './publicRecord.js';
import type { RunClock } from './runClock.js';
import { againOf, isTooLate, marketRead } from './secondRead.js';
import { publicFolder, askFolder } from './agentsHome.js';
import type { MarketKey } from './types.js';

/** What asking a market gets from outside, beside what a try does: the run's clock with its reads of the board, and its two outputs. */
export interface MarketWorld extends TryWorld, RunClock {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** One market of an ask: where its files go, and the file that says what of it has no end yet. */
export interface AskedPlace extends Place {
  market: MarketKey;
  file: OpenFile;
}

/** What is left to do for a market in a run: the most calls, and the SHA-256 of the record of an answer that did not stand, which the next record names. */
export interface Left {
  calls: number;
  after: string | null;
}

/** How a market ended in a run, or an ask of it: whether its pick is kept, and what is left to do. */
export interface MarketEnd extends Left {
  isKept: boolean;
}

/** What is said of an answer that is no pick, by how the read after it ended. */
const NO_PICK: Record<Exclude<Again['end'], typeof STOOD>, string> = {
  moved: 'the number that the model was shown did not stand',
  started: 'the game had started at the read after it',
  'not settled': 'no read of the board settled it before the start of the game',
};

/** What one read said after the last call of an ask: how the number stands, the game's start by it or by the one before, and what is said where it settled nothing. */
interface Settled {
  again: Again;
  start: number;
  words: string | null;
}

/**
 * Makes one ask of one market, and hands on the last read of the board. What came of each call is on the disk before the
 * board is read again. An answer that this read cannot settle stays there for a later run.
 */
export async function askMarket(ask: Ask, place: AskedPlace, { calls, after }: Left, key: string, world: MarketWorld): Promise<{ end: MarketEnd; listed: Listed }> {
  const { file, market } = place;
  const { stopped: stoppedBefore } = file.read();
  const { tries, notAgain, settled } = await askTwice(ask, key, world, {
    most: calls,
    begins: () => file.begins(world.clock()),
    settles: async (made) => {
      const open = openAskOf(ask, { tries: made, notAgain: null, stoppedBefore, after });
      file.write({ stopped: [], came: open });
      const listed = await world.read(ask.game);
      return { open, listed, ...settledBy(open, market, listed, false, world) };
    },
  });
  const { isKept, isMoved, after: next } = endAsk(place, [], settled.open, settled, { tries, notAgain }, world);
  const last = tries.at(-1);
  if (settled.words !== null && last !== undefined && isAnotherDue(last) && tries.length < calls) world.err(`There was no other try: ${settled.words}`);
  return { end: { isKept, calls: isMoved ? calls - tries.length : 0, after: next }, listed: settled.listed };
}

/**
 * Ends the ask of a market whose answer an earlier run left on the disk, with no call: by the public record that is made
 * of it already, or by a read of the board. Null where there is none.
 */
export function endEarlier(place: AskedPlace, listed: Listed, world: MarketWorld): MarketEnd | null {
  const { file, market, home, trial, entrant, game } = place;
  const { stopped, came } = file.read();
  if (came === null) return null;
  const { open } = came;
  const made = typeof open === 'string' ? undefined : publicRecords(publicFolder(askFolder(home, trial)), entrant, game).records.find((record) => isEndOf(record, open));
  if (made !== undefined) {
    keepStopped(place, came, made);
    file.write({ stopped, came: null });
    return picksIn(made).length > 0 ? { isKept: true, calls: 0, after: null } : { isKept: false, calls: 1, after: made.sha256 };
  }
  const { isKept, isWaiting, after } = endAsk(place, stopped, came, settledBy(came, market, listed, true, world), { tries: [], notAgain: null }, world);
  return { isKept, calls: isKept || isWaiting ? 0 : 1, after };
}

/** The time now after the answer of an open ask, in milliseconds. It is never before the answer came, also in a later run whose clock is behind. */
const nowAfter = ({ cameAt }: OpenAsk, { clock }: MarketWorld): number => Math.max(clock(), cameAt);

/** What a read of the board says of an open ask. Where the comparing itself throws, the read settled nothing, and the kind of the error is said. */
const settledBy = (open: OpenAsk, market: MarketKey, listed: Listed, late: boolean, world: MarketWorld): Settled => {
  const { shown, start } = open;
  return orInstead<Settled>(
    () => {
      const read = marketRead(listed, market, nowAfter(open, world));
      return { again: againOf(shown, market, read, late), start: read.start ?? start, words: read.end === 'not settled' ? read.words : null };
    },
    (kind) => ({ again: { ...NOT_READ_YET, late }, start, words: `The reading of the board failed (${kind}).` }),
  );
};

/** Ends an ask by the read after its last call, or leaves its answer open where a later read can still settle it. */
function endAsk(
  place: AskedPlace,
  stopped: readonly string[],
  open: OpenAsk,
  { again, start, words }: Settled,
  { tries, notAgain }: { tries: readonly Try[]; notAgain: NotSent | null },
  world: MarketWorld,
): { isKept: boolean; isMoved: boolean; isWaiting: boolean; after: string | null } {
  const { file, market } = place;
  const isAnswered = typeof open.open !== 'string' && hasAnswer(open.open);
  if (isAnswered && again.end === 'not settled' && !isTooLate(again, start, nowAfter(open, world))) {
    if (start !== open.start) file.write({ stopped, came: { ...open, start } });
    world.err(`The answer on the ${market} waits for a read of the board that settles whether its number stood. ${words}`);
    return { isKept: false, isMoved: false, isWaiting: true, after: null };
  }
  const kept = keepAsk(place, open, { again, start, notAgain }, world.clock);
  file.write({ stopped, came: null });
  tell(place, kept, tries, notAgain, world);
  if (isAnswered && again.end !== STOOD) world.err(`The answer on the ${market} is no pick: ${NO_PICK[again.end]}.`);
  const isMoved = again.end === 'moved';
  return { isKept: kept.answers.length > 0 && kept.noEntry === null, isMoved, isWaiting: false, after: isMoved ? kept.sha256 : null };
}

function tell({ home, market }: AskedPlace, kept: KeptFiles, tries: readonly Try[], notAgain: NotSent | null, world: MarketWorld): void {
  const { out, err } = world;
  if (kept.public !== null) out(`public record: ${relative(home, kept.public)}`);
  out(`record: ${relative(home, kept.record)}`);
  tellPicks(home, kept, world);
  if (kept.noPublic !== null) err(`No pick is kept. ${kept.noPublic}`);
  for (const [index, { turn, checked, noCost }] of tries.entries()) {
    const which = `${index + 1} on the ${market}`;
    if (turn.why !== null) err(`Try ${which} gave no answer: ${turn.why}.`);
    for (const fault of checked?.faults ?? []) err(`The answer of try ${which} is not used: ${fault}.`);
    if (noCost !== null) err(`The cost of try ${which} is not known: ${noCost}.`);
  }
  if (notAgain !== null) err(`There was no other try: ${notAgain.words}`);
  for (const answered of kept.answeredBefore) err(`The ${answered} got a kept answer from another ask, which stays.`);
}

/** Says each file that was kept of an ask's picks, and why an entry is not there. */
export function tellPicks(home: string, { entries, answers, noEntry }: KeptPicks, { out, err }: Pick<MarketWorld, 'out' | 'err'>): void {
  for (const { market, file } of entries) out(`${market}: entry, ${relative(home, file)}`);
  for (const { market, side, file } of answers) out(`${market}: ${side}, ${relative(home, file)}`);
  if (noEntry !== null) err(`No ${entries.length === 0 ? '' : 'other '}entry was written: ${noEntry}`);
}
