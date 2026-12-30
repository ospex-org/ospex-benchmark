import { correctionOf, requestOf, type Ask, type ModelRequest } from './ask.js';
import { redactSecretsInJson } from './config.js';
import { kindOf, orInstead } from './failedStep.js';
import { NotAsked } from './gameInput.js';
import { checkAnswer, refused, type Checked } from './modelAnswer.js';
import type { Call, Came } from './modelCall.js';
import { costOf, priceOf, type Price, type Prices } from './modelCost.js';
import { readTurn, turnNotRead, type Turn } from './modelTurn.js';
import { hasStarted, startedWords } from './plannedGame.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { misfitsOf, NOT_READ_YET, STOOD, type Again, type PublicRecord } from './publicRecord.js';

/** The most calls that are made for one market in one run. */
export const MOST_TRIES = 2;

/** One call to a model, and what came of it. */
export interface Try {
  /** The time at which it was sent, in milliseconds, and the seconds until its end. */
  at: number;
  seconds: number;
  /** The time of its end, in milliseconds. It counts what this machine's clock was behind the block of the ask's read. */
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

/** What a try gets from outside: the call to a model's provider, the published prices, and the time now in milliseconds. */
export interface TryWorld {
  call: Call;
  prices: Prices;
  clock: () => number;
}

/** What the read of the board after a try said: how the number stands, and the game's start by then, in milliseconds. */
export interface AfterTry {
  again: Again;
  start: number;
}

/** What stands around each try of an ask: the most of them, what is done before each one, and what keeps the tries so far and reads the board again. */
export interface AroundTries<After extends AfterTry> {
  most: number;
  begins: () => void;
  settles: (tries: readonly Try[]) => Promise<After>;
}

/** Whether a try gave no answer to use, so that another one is due while the number stands. */
export const isAnotherDue = ({ checked }: Try): boolean => checked?.faults.length !== 0;

/**
 * Asks a model, and once more when that gave no answer to use and the number still stands: after an answer with faults
 * with that answer and each fault, and after no finished answer with the first request as it was. `settled` is what the
 * read after the last try said.
 *
 * @throws {NotAsked} when no call may be made at all.
 */
export async function askTwice<After extends AfterTry>(ask: Ask, key: string, world: TryWorld, { most, begins, settles }: AroundTries<After>): Promise<Tried & { settled: After }> {
  const first = requestOf(ask);
  const ready = readyOf(ask, first, world.clock);
  if ('why' in ready) throw new NotAsked(ready.words);
  const tries: Try[] = [];
  const goesOut = async (request: Ready, call: Call): Promise<{ last: Try; settled: After }> => {
    begins();
    const last = await tryOnce(ask, request, key, { ...world, call });
    tries.push(last);
    const settled = await settles(tries);
    last.again = settled.again;
    return { last, settled };
  };
  let { last, settled } = await goesOut(ready, world.call);
  while (isAnotherDue(last) && tries.length < most) {
    const { again: { end }, start } = settled;
    if (end !== STOOD) return { tries, notAgain: end === 'started' ? hasBegun(ask) : null, settled };
    const next = orInstead<Ready | NotSent>(
      () => readyOf({ ...ask, start }, requestAfter(first, last), world.clock),
      (kind) => ({ why: 'failed', words: `The making of the second request failed (${kind}).` }),
    );
    if ('why' in next) return { tries, notAgain: next, settled };
    ({ last, settled } = await goesOut(next, orBrokenOff(world.call)));
  }
  return { tries, notAgain: null, settled };
}

/** The request that follows a try with no pick. */
const requestAfter = (first: ModelRequest, { turn: { answer }, checked }: Try): ModelRequest =>
  checked === null || answer === null ? first : correctionOf(first, answer, checked.faults);

/** A request with its text and the time at which it goes out, in milliseconds. */
interface Ready {
  request: ModelRequest;
  body: string;
  at: number;
}

/** A request that goes out now, or why it does not. */
const readyOf = (ask: Ask, request: ModelRequest, clock: () => number): Ready | NotSent =>
  whyNotSent(ask, request, clock() + clockLag(ask)) ?? { request, body: JSON.stringify(request), at: clock() };

/** How far this machine's clock was behind the block of the ask's read, in milliseconds. It is taken to be as far behind still. */
const clockLag = ({ block, at }: Ask): number => Math.max(0, Number(block.time) * MS_PER_SECOND - at);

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
      return { status: null, id: null, body: '', broken: `it failed (${kindOf(error)})` };
    }
  };

/** One call and what came of it. Where the reading, the check or the cost of it throws, the try says so and stands. */
async function tryOnce(ask: Ask, { request, body, at }: Ready, key: string, { call, prices, clock }: TryWorld): Promise<Try> {
  const came = await call(body, key);
  const took = Math.max(0, clock() - at);
  const turn = orInstead(() => readTurn(came), (kind) => turnNotRead(came, `the reading of what came failed (${kind})`));
  const judged = orInstead<Pick<Try, 'turn' | 'checked'>>(
    () => ({ turn, checked: turn.answer === null ? null : checkWhole(ask, turn.answer) }),
    (kind) => ({ turn: { ...turn, answer: null, why: `the check of the answer failed (${kind})`, noAnswer: 'not checked' }, checked: null }),
  );
  const costs = orInstead<Pick<Try, 'cost' | 'price' | 'noCost'>>(
    () => ({ cost: costOf(turn, prices), price: priceOf(turn.model, prices), noCost: null }),
    (kind) => ({ cost: null, price: null, noCost: `its reckoning failed (${kind})` }),
  );
  return { at, seconds: took / MS_PER_SECOND, cameAt: at + took + clockLag(ask), request, came, ...judged, ...costs, again: NOT_READ_YET };
}

/** An answer held to its form, and then each of its picks to the format of an entry. */
function checkWhole(ask: Ask, answer: string): Checked {
  const checked = checkAnswer(answer, ask.league, ask.asked.map(({ market }) => market));
  const misfits = checked.said === null ? [] : misfitsOf(ask, checked.said);
  return misfits.length === 0 ? checked : refused(misfits.map(({ market, why }) => ({ place: `picks.${market}`, message: `with the facts it makes no entry. ${why}` })));
}
