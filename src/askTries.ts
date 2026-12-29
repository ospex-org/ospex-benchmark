import { correctionOf, requestOf, type Ask, type ModelRequest } from './ask.js';
import { redactSecretsInJson } from './config.js';
import { NotAsked } from './gameInput.js';
import { checkAnswer, refused, type Checked } from './modelAnswer.js';
import type { Call, Came } from './modelCall.js';
import { costOf, priceOf, type Price, type Prices } from './modelCost.js';
import { readTurn, type Turn } from './modelTurn.js';
import { hasStarted, startedWords } from './plannedGame.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { misfitsOf } from './publicRecord.js';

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
}

/** Why a request is not sent: as one word, and as it is said. */
export interface NotSent {
  why: 'started' | 'secret';
  words: string;
}

/** The tries of one ask in their order, and why a further one was not made where one was due. */
export interface Tried {
  tries: Try[];
  notAgain: NotSent | null;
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
  const tries: Try[] = [];
  let request = first;
  while (tries.length < MOST_TRIES) {
    const stopped = whyNotSent(ask, request, world.clock());
    if (stopped !== null && tries.length === 0) throw new NotAsked(stopped.words);
    if (stopped !== null) return { tries, notAgain: stopped };
    const made = await tryOnce(ask, request, key, world);
    tries.push(made);
    if (made.checked?.faults.length === 0) break;
    request = made.checked === null || made.turn.answer === null ? first : correctionOf(first, made.turn.answer, made.checked.faults);
  }
  return { tries, notAgain: null };
}

function whyNotSent({ game, start }: Ask, request: ModelRequest, now: number): NotSent | null {
  if (hasStarted(start, now)) return { why: 'started', words: startedWords(game) };
  const body = JSON.stringify(request);
  if (redactSecretsInJson(body) === body) return null;
  return { why: 'secret', words: 'What would be sent holds a secret of this program, or more layers of escapes than are read for one.' };
}

async function tryOnce(ask: Ask, request: ModelRequest, key: string, { call, prices, clock }: TryWorld): Promise<Try> {
  const at = clock();
  const came = await call(JSON.stringify(request), key);
  const seconds = (clock() - at) / MS_PER_SECOND;
  const turn = readTurn(came);
  const checked = turn.answer === null ? null : checkWhole(ask, turn.answer);
  return { at, seconds, request, came, turn, checked, cost: costOf(turn, prices), price: priceOf(turn.model, prices) };
}

/** An answer held to its form, and then each of its picks to the format of an entry. */
function checkWhole(ask: Ask, answer: string): Checked {
  const checked = checkAnswer(answer, ask.league, ask.asked.map(({ market }) => market));
  const misfits = checked.said === null ? [] : misfitsOf(ask, checked.said);
  return misfits.length === 0 ? checked : refused(misfits.map(({ market, why }) => ({ place: `picks.${market}`, message: `with the facts it makes no entry. ${why}` })));
}
