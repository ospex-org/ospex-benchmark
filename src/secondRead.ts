import { canonicalize } from './canonical.js';
import { marketNumber, type MarketNumber, type Offered } from './marketNumber.js';
import { hasStarted, plannedGame, startedWords, type Listed, type PlannedGame } from './plannedGame.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { againForm, blockForm, blockIn, numberIn, STOOD, type Again } from './publicRecord.js';
import type { MarketKey } from './types.js';

/** A game's teams and league, and a market's line and both its prices: two reads of the board with the same text have the same number. */
export const numberText = ({ away, home, league }: Pick<PlannedGame, 'away' | 'home' | 'league'>, { lineTicks, sides }: Offered): string =>
  canonicalize({ away, home, league, lineTicks, sides });

/** A number that a model was shown: its text, and when it had last changed, in milliseconds. */
export interface ShownNumber {
  text: string;
  changedAt: number;
}

/** What one read of the board says of a market, with the game's start in milliseconds, or null where it says none. */
export type MarketRead =
  | { end: 'read'; block: Again['read']; start: number; planned: PlannedGame; number: MarketNumber }
  | { end: 'started'; block: Again['read']; start: number }
  | { end: 'not settled'; block: Again['read']; start: number | null; why: NonNullable<Again['why']>; words: string };

const notRead = (words: string): MarketRead => ({ end: 'not settled', block: null, start: null, why: 'not read', words });

/** Reads one market out of one read of the board. `clock` is this machine's time, in milliseconds. */
export function marketRead(listed: Listed, market: MarketKey, clock: number): MarketRead {
  if (typeof listed === 'string') return notRead(listed);
  const { game } = listed;
  const block = blockIn(listed.block);
  if (!blockForm.safeParse(block).success) return notRead('No record can hold the block of the read.');
  const planned = plannedGame(game, listed.block, clock);
  if (planned === startedWords(game.gameId)) return { end: 'started', block, start: Number(game.start) * MS_PER_SECOND };
  if (typeof planned === 'string') return notRead(planned);
  const number = marketNumber(game, market, planned.now);
  const start = planned.startsAt;
  if (!('why' in number)) return { end: 'read', block, start, planned, number };
  return { end: 'not settled', block, start, why: number.secondsOld === null ? 'no number' : 'too old', words: `For the ${market} ${number.why}.` };
}

/**
 * What a record says of a read after an answer: whether the number that the model was shown stands. A read that comes
 * late, in a later run, asks also that the number has not changed since it was shown: it cannot see what the board had
 * when the answer came.
 */
export function againOf(shown: ShownNumber, market: MarketKey, read: MarketRead, late: boolean): Again {
  if (read.end !== 'read') return { end: read.end, why: read.end === 'started' ? null : read.why, late, read: read.block };
  const { block, planned, number } = read;
  const isSame = numberText(planned, number) === shown.text && (!late || number.changedAt === shown.changedAt);
  const again: Again = { end: isSame ? STOOD : 'moved', why: null, late, read: block, ...numberIn(market, number) };
  return againForm.safeParse(again).success ? again : { end: 'not settled', why: 'no number', late, read: block };
}

/** Whether no later read can settle an answer: the board was not read, and the game has started by the start that was last read. */
export const isTooLate = ({ why }: Again, start: number, clock: number): boolean => why === 'not read' && hasStarted(start, clock);
