import { relative } from 'node:path';
import type { Ask } from './ask.js';
import { callsTold, keepAsk, keepHeld, keepStopped, openAskOf, type KeptFiles, type KeptPicks, type OpenAsk, type Place } from './askKeep.js';
import { askTwice, hasReached, isAnotherDue, MOST_TRIES, TOO_OLD, type NotSent, type Try, type TryWorld } from './askTries.js';
import { HELD, type Purse } from './dayPurse.js';
import { orInstead } from './failedStep.js';
import { callsLeft, callsNotMade, endOfAnswer, SET_ASIDE, UNTOUCHED, withCall, withEnd, withHeld, type CallEnd, type Closed, type ClosedBy, type CountedCall, type MarketFile, type MarketState } from './marketFile.js';
import { hasStarted, type Listed } from './plannedGame.js';
import { hasAnswer, HELD_BY_CAP, isFollowed, NOT_READ_YET, picksIn, publicRecords, STOOD, isEndOf, type Again, type KeptPublic } from './publicRecord.js';
import type { RunClock } from './runClock.js';
import { againOf, isTooLate, marketRead } from './secondRead.js';
import { publicFolder, askFolder } from './agentsHome.js';
import type { MarketKey } from './types.js';

/** What asking a market gets from outside, beside what a try does: the run's clock with its reads of the board, the purse that pays its calls, and its two outputs. */
export interface MarketWorld extends TryWorld, RunClock {
  purse: Purse;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** One market of an ask: where its files go, and the file that has the count of its calls and what of it has no end yet. */
export interface AskedPlace extends Place {
  market: MarketKey;
  file: MarketFile;
}

/** How a market ended in a run, or an ask of it. */
export interface MarketEnd {
  isKept: boolean;
}

/** What is said of a market that is closed with no pick, by why. */
const WHY_CLOSED: Record<ClosedBy, string> = {
  'calls used up': `its ${MOST_TRIES} calls are used up`,
  'game started': 'its game has started',
  'count not read': 'the count of its calls cannot be read, so they are taken as used up',
};

/** What is said where a try did not reach the model and the market has a call left. */
const LEFT_FOR_LATER = 'the one that was made did not reach the model, and the other one is left for a later run.';

/** What is said of an answer that is no pick, by how the read after it ended. */
const NO_PICK: Record<Exclude<Again['end'], typeof STOOD>, string> = {
  moved: 'the number that the model was shown did not stand',
  started: 'the game had started at the read after it',
  'not settled': 'no read of the board settled it before the start of the game',
};

/** What one read said after the last call of an ask: how the number stands, the game's start by it or by the one before, when the board last fetched the number, and what is said where it settled nothing. */
interface Settled {
  again: Again;
  start: number;
  takenAt: number | null;
  words: string | null;
}

/**
 * Makes one ask of one market with the calls that are left for it. Each call is counted on the disk before it goes out, and
 * what came of it and what it cost are there before the board is read again. An answer that this read cannot settle stays
 * there for a later run. `anew` is the read at whose number this run asks the market once more: where the number had moved,
 * or had become too old before a call could go out. Otherwise it is null.
 */
export async function askMarket(ask: Ask, place: AskedPlace, key: string, world: MarketWorld): Promise<{ end: MarketEnd; anew: Listed | null }> {
  const { file, market } = place;
  const before = file.read();
  const { calls, stopped: stoppedBefore, after } = before;
  const earlier = { callsBefore: calls.length, stoppedBefore, after };
  const most = callsLeft(before);
  const asked = await askTwice(ask, key, world, {
    most,
    begins: (ready) =>
      world.purse.leave({
        path: file.path,
        ready,
        counts: (at, reserve) => file.write(withCall(file.read(), at, reserve)),
        holds: () => {
          const state = file.read();
          const held = state.came === null ? openAskOf(ask, { tries: [], notAgain: HELD, ...earlier }) : null;
          file.write(withHeld(state, { start: ready.start, ask: held }));
        },
      }),
    settles: async (made, last) => {
      const open = openAskOf(ask, { tries: made, notAgain: null, ...earlier });
      const came = endOf(last);
      await world.purse.pays({
        path: file.path,
        at: last.at,
        cost: came.cost,
        ends: () => {
          const state = file.read();
          file.write({ ...state, calls: withEnd(state.calls, last.at, came), stopped: [], came: open });
        },
      });
      const listed = await world.read(ask.game);
      return { open, listed, ...settledBy(open, market, listed, false, world) };
    },
  });
  if (typeof asked === 'string') return { end: { isKept: false }, anew: asked === TOO_OLD ? await world.read(ask.game) : null };
  const { tries, notAgain, settled, isOld } = asked;
  const { isKept, isMoved, closed } = endAsk(place, settled.open, settled, { tries, notAgain }, world);
  const isLeft = callsLeft(file.read()) > 0;
  const last = tries.at(-1);
  const isThere = last !== undefined && hasReached(last);
  const why = isLeft && !isThere ? LEFT_FOR_LATER : settled.words;
  if (why !== null && last !== undefined && isAnotherDue(last) && tries.length < most) world.err(`There was no other try: ${why}`);
  sayClosed(market, closed, world);
  if (isOld && isLeft) return { end: { isKept }, anew: await world.read(ask.game) };
  return { end: { isKept }, anew: isMoved && isThere && isLeft ? settled.listed : null };
}

/** What came of a call, and what it cost: nothing where it never had a connection, and null where that is not known. */
const endOf = (last: Try): { end: CallEnd; cost: number | null } => ({
  end: last.checked === null && !hasReached(last) ? 'not reached' : endOfAnswer(last.checked?.faults ?? null),
  cost: last.came.isConnected ? last.cost : 0,
});

/**
 * Ends what earlier runs left of a market, with no call, and closes it where no other call can go out for it. An answer
 * that is on the disk ends by the public record that is made of it already, or by this read of the board. Null where this
 * run ended nothing.
 */
export function endEarlier(place: AskedPlace, listed: Listed, world: MarketWorld): MarketEnd | null {
  const { file, market, home, trial } = place;
  const before = file.find();
  if (before === null) return closeUncounted(place, UNTOUCHED, world);
  if (before.came === null && before.closed !== null) {
    if (trial) world.err(`The ${market} is not asked: its trial is closed. To start it over, set the file ${relative(home, file.path)} aside by hand: add \`${SET_ASIDE}\` to the end of its name, or once more where that name is taken.`);
    return null;
  }
  const end = before.came === null ? null : settleEarlier(place, before.came, listed, world);
  const state = file.read();
  const { calls, held } = state;
  if (state.came !== null || state.closed !== null || (calls.length === 0 && held === null)) return end;
  const closed = closedWithout(calls, marketRead(listed, market, world.clock()).end === 'started');
  if (closed === null) return end;
  if (held !== null) endHeld(place, held.ask, world);
  file.write({ ...state, held: null, stopped: (held?.ask ?? null) === null ? state.stopped : [], closed });
  sayClosed(market, closed, world);
  return { isKept: false };
}

/** Ends an ask that the cap held back until its game had started: with a record that has no try, unless the one of an earlier call says it. */
function endHeld(place: AskedPlace, ask: OpenAsk | null, world: MarketWorld): void {
  world.err(`The cap on what a day's asks cost held back an ask on the ${place.market} until its game had started.`);
  if (ask === null) return;
  const { public: made, noPublic } = keepHeld(place, ask);
  if (made !== null) world.out(`public record: ${relative(place.home, made)}`);
  if (noPublic !== null) world.err(noPublic);
}

/**
 * Closes a market whose count does not have each call that the records tell of, as they stand now. It comes before each
 * ask, after what an earlier one left is ended: a check that was made before a record was added gives no leave for a
 * call. Null where nothing ended.
 */
export function endUncounted(place: AskedPlace, world: MarketWorld): MarketEnd | null {
  const state = place.file.read();
  return state.came !== null || state.closed !== null || isCounted(place, state) ? null : closeUncounted(place, state, world);
}

/** Whether a market's file has each call that the records of its asks tell of. A trial's is not held to them: it is started over without its file. */
function isCounted(place: AskedPlace, { calls }: MarketState): boolean {
  if (place.trial) return true;
  const told = callsTold(place, place.market);
  const counted = calls.map(({ at }) => at);
  return told !== null && calls.length >= told.most && [...told.times].every((at) => counted.includes(at));
}

/** Closes a market whose count cannot be read. What there is of its file stays under another name. One that has a pick in a public record is closed with it. */
function closeUncounted(place: AskedPlace, state: MarketState, world: MarketWorld): MarketEnd | null {
  const { file, market, home } = place;
  const isPick = recordsOf(place).some((record) => picksIn(record).includes(market));
  const closed = isPick ? WITH_A_PICK : withNone('count not read');
  const aside = file.setAside();
  file.write({ ...state, came: null, held: null, closed });
  sayClosed(market, closed, world);
  if (aside !== null) world.err(`The file of the ${market} that cannot be used is kept as ${relative(home, aside)}.`);
  return isPick ? null : { isKept: false };
}

const recordsOf = ({ home, trial, entrant, game }: Place): KeptPublic[] => publicRecords(publicFolder(askFolder(home, trial)), entrant, game).records;

function settleEarlier(place: AskedPlace, came: OpenAsk, listed: Listed, world: MarketWorld): MarketEnd {
  const { market } = place;
  const { open } = came;
  const settled = settledBy(came, market, listed, true, world);
  const made = typeof open === 'string' ? undefined : recordsOf(place).find((record) => isEndOf(record, open));
  if (made === undefined) {
    const { isKept, closed } = endAsk(place, came, settled, { tries: [], notAgain: place.file.read().held === null ? null : HELD }, world);
    sayClosed(market, closed, world);
    return { isKept };
  }
  keepStopped(place, came, made);
  const isPick = picksIn(made).length > 0;
  sayClosed(market, writeEnd(place, { isPick, after: isFollowed(made) ? made.sha256 : null, isStarted: hasStarted(settled.start, nowAfter(came, world)) }), world);
  return { isKept: isPick };
}

const WITH_A_PICK: Closed = { how: 'pick', why: null };
const withNone = (why: ClosedBy): Closed => ({ how: 'no pick', why });

/** What closes a market that has no pick after these calls, or null while another one can go out. */
function closedWithout(calls: readonly CountedCall[], isStarted: boolean): Closed | null {
  if (callsNotMade(calls) === 0) return withNone('calls used up');
  return isStarted ? withNone('game started') : null;
}

/** Writes at once that the ask of a market has its records, what came of its answer, and whether the market is closed by it. */
function writeEnd({ file }: AskedPlace, { isPick, after, isStarted }: { isPick: boolean; after: string | null; isStarted: boolean }): Closed | null {
  const state = file.read();
  const calls = state.calls.map((call) => (call.end === 'answered' ? { ...call, end: isPick ? ('pick' as const) : ('voided' as const) } : call));
  const closed = isPick ? WITH_A_PICK : (state.closed ?? closedWithout(calls, isStarted));
  file.write({ ...state, calls, came: null, held: closed === null ? state.held : null, after, closed });
  return closed;
}

/** Says that a market is closed with no pick. The lines on a pick say that one of its own. */
function sayClosed(market: MarketKey, closed: Closed | null, { err }: MarketWorld): void {
  if (closed?.how === 'no pick') err(`The ${market} is closed with no pick: ${WHY_CLOSED[closed.why]}.`);
}

/** The time now after the answer of an open ask, in milliseconds. It is never before the answer came, also in a later run whose clock is behind. */
const nowAfter = ({ cameAt }: OpenAsk, { clock }: MarketWorld): number => Math.max(clock(), cameAt);

/** What a read of the board says of an open ask. Where the comparing itself throws, the read settled nothing, and the kind of the error is said. */
const settledBy = (open: OpenAsk, market: MarketKey, listed: Listed, late: boolean, world: MarketWorld): Settled => {
  const { shown, start } = open;
  return orInstead<Settled>(
    () => {
      const read = marketRead(listed, market, nowAfter(open, world));
      const takenAt = read.end === 'read' ? read.number.pollCapturedAt : null;
      return { again: againOf(shown, market, read, late), start: read.start ?? start, words: read.end === 'not settled' ? read.words : null, takenAt };
    },
    (kind) => ({ again: { ...NOT_READ_YET, late }, start, takenAt: null, words: `The reading of the board failed (${kind}).` }),
  );
};

/** Ends an ask by the read after its last call, or leaves its answer open where a later read can still settle it. */
function endAsk(
  place: AskedPlace,
  open: OpenAsk,
  { again, start, words }: Settled,
  { tries, notAgain }: { tries: readonly Try[]; notAgain: NotSent | null },
  world: MarketWorld,
): { isKept: boolean; isMoved: boolean; closed: Closed | null } {
  const { file, market } = place;
  const isAnswered = typeof open.open !== 'string' && hasAnswer(open.open);
  if (isAnswered && again.end === 'not settled' && !isTooLate(again, start, nowAfter(open, world))) {
    if (start !== open.start) file.write({ ...file.read(), came: { ...open, start } });
    world.err(`The answer on the ${market} waits for a read of the board that settles whether its number stood. ${words}`);
    return { isKept: false, isMoved: false, closed: null };
  }
  const kept = keepAsk(place, open, { again, start, notAgain }, world.clock);
  const isMoved = again.end === 'moved';
  const isPick = kept.answers.length + kept.answeredBefore.length > 0;
  const closed = writeEnd(place, { isPick, after: isMoved || notAgain?.why === HELD_BY_CAP ? kept.sha256 : null, isStarted: hasStarted(start, nowAfter(open, world)) });
  tell(place, kept, tries, notAgain, world);
  if (isAnswered && again.end !== STOOD) world.err(`The answer on the ${market} is no pick: ${NO_PICK[again.end]}.`);
  return { isKept: kept.answers.length > 0 && kept.noEntry === null, isMoved, closed };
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
