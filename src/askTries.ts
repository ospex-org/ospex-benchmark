import { correctionOf, requestOf, type Ask, type ModelRequest } from './ask.js';
import { redactSecretsInJson } from './config.js';
import { kindOf, orInstead } from './failedStep.js';
import { NotAsked } from './gameInput.js';
import { checkAnswer, refused, type Checked } from './modelAnswer.js';
import type { Call, Came } from './modelCall.js';
import { costOf, priceOf, type Price, type Prices } from './modelCost.js';
import { isTooOld } from './marketNumber.js';
import { isHttpError, readTurn, turnNotRead, type Turn } from './modelTurn.js';
import { hasStarted, startedWords } from './plannedGame.js';
import type { Times } from './runClock.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { HELD_BY_CAP, misfitsOf, NOT_READ_YET, STOOD, type Again, type PublicRecord } from './publicRecord.js';

/** The most calls that are ever made for one entrant and one market, over every run. */
export const MOST_TRIES = 2;

/** One call to a model, and what came of it. */
export interface Try {
  /** The time at which it was sent, in milliseconds, and the seconds until its end, by the count that no change of the clock moves. */
  at: number;
  seconds: number;
  /** The time of its end, in milliseconds: those seconds after it was sent. */
  cameAt: number;
  request: ModelRequest;
  came: Came;
  turn: Turn;
  /** What the check said of its answer, or null when it gave none. */
  checked: Checked | null;
  /** What it cost in millionths of a dollar at the published price beside it, or null for what is not known. */
  cost: number | null;
  price: Price | null;
  /** Why the cost could not be reckoned, or null. It is said, and no record has it. */
  noCost: string | null;
  /** What the read of the board after it said of the number that the model was shown. */
  again: Again;
}

/** Why a request is not sent: as one word, and as it is said. */
export interface NotSent {
  why: Exclude<PublicRecord['notAgain'], 'old' | null>;
  words: string;
}

/** The tries of one ask in their order, and why a further one was not made where one was due. */
export interface Tried {
  tries: readonly Try[];
  notAgain: NotSent | null;
}

/** What a try gets from outside: the call to a model's provider, the published prices, and its two times, of which the clock is the run's. */
export interface TryWorld extends Times {
  call: Call;
  prices: Prices;
}

/** What the read of the board after a try said: how the number stands, and the game's start by then, in milliseconds. */
export interface AfterTry {
  again: Again;
  start: number;
}

/** The same with the time at which the board last fetched the number of that read, in milliseconds, or null where it had none. */
export interface ReadAfterTry extends AfterTry {
  takenAt: number | null;
}

/** What is said of a number that became too old before its call could go out. */
export const TOO_OLD = 'too old';

/** A request with its text, the start of its game in milliseconds, and why it may not go out at a time, or null. */
export interface Ready {
  request: ModelRequest;
  body: string;
  start: number;
  whyNot: (at: number) => NotSent | typeof TOO_OLD | null;
}

/** The leave of a call: the time and the count at which it was counted on the disk, both in milliseconds, or why it does not go out. */
export type Leave = { at: number; countAt: number } | NotSent | typeof TOO_OLD;

/** What stands around each try of an ask: the most of them, what counts each one before it goes out, and what keeps the tries so far and reads the board again. */
export interface AroundTries<After extends ReadAfterTry> {
  most: number;
  begins: (ready: Ready) => Promise<Leave>;
  settles: (tries: readonly Try[], last: Try) => Promise<After>;
}

/** An ask that made a call, with what the read after the last one said. `isOld` says that a second one was due and that its number had become too old for it. */
export interface Made<After> extends Tried {
  settled: After;
  isOld: boolean;
}

/** Why an ask made no call: the cap of the day holds it, or its number became too old. */
export type NotMade = typeof HELD_BY_CAP | typeof TOO_OLD;

/** Whether a try gave no answer to use, so that another one is due while the number stands. */
export const isAnotherDue = ({ checked }: Try): boolean => checked?.faults.length !== 0;

/** Whether a try got as far as the model. One with no connection did not, and neither did one that the provider answered with an error of HTTP. */
export const hasReached = ({ came }: Try): boolean => came.isConnected && !isHttpError(came);

/**
 * Asks a model, and once more when that gave no answer to use and the number still stands: after an answer with faults
 * with that answer and each fault, and after no finished answer with the first request as it was. After a try that did
 * not reach the model there is no other one here: it is left for a later run. No call goes out without its leave.
 *
 * @throws {NotAsked} when no call may be made at all.
 */
export async function askTwice<After extends ReadAfterTry>(ask: Ask, key: string, world: TryWorld, { most, begins, settles }: AroundTries<After>): Promise<Made<After> | NotMade> {
  const first = requestOf(ask);
  const [{ number }] = ask.asked;
  const ready = readyOf(ask, first, number.pollCapturedAt, world);
  if ('why' in ready) throw new NotAsked(ready.words);
  const tries: Try[] = [];
  const goesOut = async (request: Ready, call: Call): Promise<{ last: Try; settled: After } | NotSent | typeof TOO_OLD> => {
    const leave = await begins(request);
    if (leave === TOO_OLD || 'why' in leave) return leave;
    const last = await tryOnce(ask, { ...request, ...leave }, key, { ...world, call });
    tries.push(last);
    const settled = await settles(tries, last);
    last.again = settled.again;
    return { last, settled };
  };
  const made = await goesOut(ready, world.call);
  if (made === TOO_OLD) return TOO_OLD;
  if ('why' in made) {
    if (made.why === HELD_BY_CAP) return HELD_BY_CAP;
    throw new NotAsked(made.words);
  }
  let { last, settled } = made;
  while (isAnotherDue(last) && hasReached(last) && tries.length < most) {
    const { again: { end }, start, takenAt } = settled;
    if (end !== STOOD) return { tries, notAgain: end === 'started' ? hasBegun(ask) : null, settled, isOld: false };
    const next = orInstead<Ready | NotSent>(
      () => readyOf({ ...ask, start }, requestAfter(first, last), takenAt ?? 0, world),
      (kind) => ({ why: 'failed', words: `The making of the second request failed (${kind}).` }),
    );
    if ('why' in next) return { tries, notAgain: next, settled, isOld: false };
    const again = await goesOut(next, orBrokenOff(world.call));
    if (again === TOO_OLD) return { tries, notAgain: null, settled, isOld: true };
    if ('why' in again) return { tries, notAgain: again, settled, isOld: false };
    ({ last, settled } = again);
  }
  return { tries, notAgain: null, settled, isOld: false };
}

/** The request that follows a try with no pick. */
const requestAfter = (first: ModelRequest, { turn: { answer }, checked }: Try): ModelRequest =>
  checked === null || answer === null ? first : correctionOf(first, answer, checked.faults);

/** A request that can go out now, or why it does not. `takenAt` is when the board last fetched the number in it, in milliseconds. */
const readyOf = (ask: Ask, request: ModelRequest, takenAt: number, { clock }: Times): Ready | NotSent =>
  whyNotSent(ask, request, clock()) ?? {
    request,
    body: JSON.stringify(request),
    start: ask.start,
    whyNot: (at) => {
      if (hasStarted(ask.start, at)) return hasBegun(ask);
      return isTooOld({ pollCapturedAt: takenAt }, at) ? TOO_OLD : null;
    },
  };

const hasBegun = ({ game }: Ask): NotSent => ({ why: 'started', words: startedWords(game) });

function whyNotSent(ask: Ask, request: ModelRequest, now: number): NotSent | null {
  if (hasStarted(ask.start, now)) return hasBegun(ask);
  const body = JSON.stringify(request);
  if (redactSecretsInJson(body) === body) return null;
  return { why: 'secret', words: 'What would be sent holds a secret of this program, or more layers of escapes than are read for one.' };
}

/** A call that gives one that throws as one that broke off. */
const orBrokenOff =
  (call: Call): Call =>
  async (body, key) => {
    try {
      return await call(body, key);
    } catch (error) {
      return { status: null, id: null, body: '', broken: `it failed (${kindOf(error)})`, isConnected: true };
    }
  };

/** One call and what came of it. Where the reading, the check or the cost of it throws, the try says so and stands. */
async function tryOnce(ask: Ask, { request, body, at, countAt }: Pick<Ready, 'request' | 'body'> & { at: number; countAt: number }, key: string, { call, prices, count }: TryWorld): Promise<Try> {
  const came = await call(body, key);
  const took = count() - countAt;
  const turn = orInstead(() => readTurn(came), (kind) => turnNotRead(came, `the reading of what came failed (${kind})`));
  const judged = orInstead<Pick<Try, 'turn' | 'checked'>>(
    () => ({ turn, checked: turn.answer === null ? null : checkWhole(ask, turn.answer) }),
    (kind) => ({ turn: { ...turn, answer: null, why: `the check of the answer failed (${kind})`, noAnswer: 'not checked' }, checked: null }),
  );
  const costs = orInstead<Pick<Try, 'cost' | 'price' | 'noCost'>>(
    () => ({ cost: costOf(turn, prices), price: priceOf(turn.model, prices), noCost: null }),
    (kind) => ({ cost: null, price: null, noCost: `its reckoning failed (${kind})` }),
  );
  return { at, seconds: took / MS_PER_SECOND, cameAt: at + took, request, came, ...judged, ...costs, again: NOT_READ_YET };
}

/** An answer held to its form, and then each of its picks to the format of an entry. */
function checkWhole(ask: Ask, answer: string): Checked {
  const checked = checkAnswer(answer, ask.league, ask.asked.map(({ market }) => market));
  const misfits = checked.said === null ? [] : misfitsOf(ask, checked.said);
  return misfits.length === 0 ? checked : refused(misfits.map(({ market, why }) => ({ place: `picks.${market}`, message: `with the facts it makes no entry. ${why}` })));
}
