import { z } from 'zod';
import { faultsOf, TICKS_PER_POINT, type MarketNumber } from './marketNumber.js';
import { nameForm } from './modelAnswer.js';
import { fairChances } from './odds.js';
import { MS_PER_SECOND, shown, startSchema, type BoardBlock, type BoardGame } from './publicBoard.js';
import { easternTime } from './slateDate.js';
import type { MarketKey } from './types.js';

/** The form of what a model is shown of a game. */
export const GAME_INPUT_VERSION = 'game-input-v2';

/** The version of a part that no model is given yet. */
export const NOT_GIVEN = 'none';

const INDENT = 2;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const UNDER_A_MINUTE = 'less than a minute';

/** A team's name, held to the form of a name in an answer. What is wrong with one is said without the name. */
const teamForm = z.string().superRefine((name, context) => {
  for (const { message } of nameForm.safeParse(name).error?.issues ?? []) context.addIssue({ code: 'custom', message });
});

/** What is read here of a game's entry on the board, and the time of that read. */
const entrySchema = z.object({
  start: startSchema,
  read: startSchema,
  identity: shown(z.object({ home: teamForm, away: teamForm })),
});

/** An ask that is not made. Its message says why. */
export class NotAsked extends Error {}

/** A market that a model is asked, with the market's number for it. */
export interface AskedMarket {
  market: MarketKey;
  number: MarketNumber;
}

/**
 * What a model is shown of a game, as it is sent, and the start of the game in milliseconds. The text is made of the
 * board's read and of the markets alone, so it is the same for every entrant that is asked the same markets from the
 * same read.
 *
 * @throws {NotAsked} for a game that has started, now or at the board's read, or whose entry cannot be read.
 */
export function gameInput(game: BoardGame, block: BoardBlock, asked: readonly AskedMarket[], now: number): { input: string; start: number } {
  const entry = entrySchema.safeParse({ ...game, read: block.time });
  if (!entry.success) throw new NotAsked(`The board's entry of game ${game.gameId} has another form (${faultsOf(entry.error)}).`);
  const { identity } = entry.data;
  const start = Number(entry.data.start) * MS_PER_SECOND;
  const read = Number(entry.data.read) * MS_PER_SECOND;
  if (hasStarted(start, Math.max(now, read))) throw new NotAsked(startedWords(game.gameId));
  if (!identity.shown) throw new NotAsked(`The board does not show the teams of game ${game.gameId} (${identity.why}).`);
  const input = {
    league: game.league,
    away: identity.value.away,
    home: identity.value.home,
    now: easternTime(read),
    start: easternTime(start),
    startsIn: durationOf(start - read),
    markets: Object.fromEntries(asked.map(({ market, number }) => [market, shownNumber(market, number, read)])),
    notebook: { version: NOT_GIVEN },
    sheet: { version: NOT_GIVEN },
  };
  return { input: JSON.stringify(input, null, INDENT), start };
}

/** Whether a game that starts at a time has started, both in milliseconds. */
export const hasStarted = (start: number, now: number): boolean => start <= now;

/** What is said of a game that is not asked because it has started. */
export const startedWords = (game: string): string => `Game ${game} has started.`;

function shownNumber(market: MarketKey, { lineTicks, sides: [first, second], changedAt }: MarketNumber, read: number) {
  const [chance, otherChance] = fairChances(first.price, second.price);
  const line = lineTicks / TICKS_PER_POINT;
  const priced = {
    price: { [first.side]: first.price, [second.side]: second.price },
    chance: { [first.side]: chance, [second.side]: otherChance },
    lastMoved: `${durationOf(read - changedAt)} ago`,
  };
  if (market === 'moneyline') return priced;
  return { line: market === 'spread' ? { away: -line, home: line } : line, ...priced };
}

/** A length of time in whole minutes, rounded down, without the parts that are zero. */
function durationOf(ms: number): string {
  const minutes = Math.floor(ms / MS_PER_MINUTE);
  if (minutes < 1) return UNDER_A_MINUTE;
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const parts = { day: Math.floor(hours / HOURS_PER_DAY), hour: hours % HOURS_PER_DAY, minute: minutes % MINUTES_PER_HOUR };
  return Object.entries(parts)
    .filter(([, count]) => count > 0)
    .map(([unit, count]) => `${count} ${unit}${count === 1 ? '' : 's'}`)
    .join(' ');
}
