import { correctionOf, requestOf, type Ask, type ModelRequest } from './ask.js';
import { redactSecretsInJson } from './config.js';
import { kindOf, orInstead } from './failedStep.js';
import { NotAsked } from './gameInput.js';
import { checkAnswer, type Checked } from './modelAnswer.js';
import type { Call, Came } from './modelCall.js';
import { costOf, priceOf, type Price, type Prices } from './modelCost.js';
import { readTurn, turnNotRead, type Turn } from './modelTurn.js';
import { hasStarted, startedWords } from './plannedGame.js';
import { MS_PER_SECOND } from './publicBoard.js';

/** The most calls that one ask makes. */
export const MOST_TRIES = 2;

/** One call to a model, and what came of it. */
export interface Try {
  /** The time at which it was sent, in milliseconds, and the seconds until its end. */
  at: number;
  seconds: number;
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
}

/** The tries of one ask in their order, and why a further one was not made where one was due. */
export interface Tried {
  tries: Try[];
  notAgain: string | null;
}

/** What a try gets from outside: the call to a model's provider, the published prices, and the time now in milliseconds. */
export interface TryWorld {
  call: Call;
  prices: Prices;
  clock: () => number;
}

/**
 * Asks a model, and once more when that gave no pick: after an answer with faults with that answer and each fault, and
 * after no finished answer with the first request as it was.
 *
 * @throws {NotAsked} when no call may be made at all.
 */
export async function askTwice(ask: Ask, key: string, world: TryWorld): Promise<Tried> {
  const first = requestOf(ask);
  const ready = readyOf(ask, first, world.clock);
  if (typeof ready === 'string') throw new NotAsked(ready);
  let last = await tryOnce(ask, ready, key, world);
  const tries = [last];
  while (last.checked?.faults.length !== 0 && tries.length < MOST_TRIES) {
    const next = orInstead(
      () => readyOf(ask, requestAfter(first, last), world.clock),
      (kind) => `The making of the second request failed (${kind}).`,
    );
    if (typeof next === 'string') return { tries, notAgain: next };
    last = await tryOnce(ask, next, key, { ...world, call: orBrokenOff(world.call) });
    tries.push(last);
  }
  return { tries, notAgain: null };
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
const readyOf = (ask: Ask, request: ModelRequest, clock: () => number): Ready | string =>
  whyNotSent(ask, request, clock()) ?? { request, body: JSON.stringify(request), at: clock() };

function whyNotSent({ game, start }: Ask, request: ModelRequest, now: number): string | null {
  if (hasStarted(start, now)) return startedWords(game);
  const body = JSON.stringify(request);
  return redactSecretsInJson(body) === body ? null : 'What would be sent holds a secret of this program, or more layers of escapes than are read for one.';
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
  const seconds = (clock() - at) / MS_PER_SECOND;
  const turn = orInstead(() => readTurn(came), (kind) => turnNotRead(came, `the reading of what came failed (${kind})`));
  const judged = orInstead<Pick<Try, 'turn' | 'checked'>>(
    () => ({ turn, checked: turn.answer === null ? null : checkAnswer(turn.answer, ask.league, ask.asked.map(({ market }) => market)) }),
    (kind) => ({ turn: { ...turn, answer: null, why: `the check of the answer failed (${kind})` }, checked: null }),
  );
  const costs = orInstead<Pick<Try, 'cost' | 'price' | 'noCost'>>(
    () => ({ cost: costOf(turn, prices), price: priceOf(turn.model, prices), noCost: null }),
    (kind) => ({ cost: null, price: null, noCost: `its reckoning failed (${kind})` }),
  );
  return { at, seconds, request, came, ...judged, ...costs };
}
