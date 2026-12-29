import { z } from 'zod';
import { lineOf, pricesOf, type MarketNumber } from './marketNumber.js';
import { nameForm } from './modelAnswer.js';
import { fairChances } from './odds.js';
import { otherForm, plannedGame } from './plannedGame.js';
import { MS_PER_SECOND, type BoardBlock, type BoardGame } from './publicBoard.js';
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

const teamsForm = z.object({ identity: z.object({ value: z.object({ home: teamForm, away: teamForm }) }) });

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
  const planned = plannedGame(game, block, now);
  if (typeof planned === 'string') throw new NotAsked(planned);
  const { league, away, home, startsAt: start, readAt: read } = planned;
  const teams = teamsForm.safeParse({ identity: { value: { home, away } } });
  if (!teams.success) throw new NotAsked(otherForm(game.gameId, teams.error));
  const input = {
    league,
    away,
    home,
    now: easternTime(read),
    start: easternTime(start),
    startsIn: durationOf(start - read),
    markets: Object.fromEntries(asked.map(({ market, number }) => [market, shownNumber(market, number, read)])),
    notebook: { version: NOT_GIVEN },
    sheet: { version: NOT_GIVEN },
  };
  return { input: JSON.stringify(input, null, INDENT), start };
}

function shownNumber(market: MarketKey, number: MarketNumber, read: number) {
  const { sides: [first, second], changedAt } = number;
  const [chance, otherChance] = fairChances(first.price, second.price);
  const line = lineOf(market, number);
  return {
    ...(line === null ? {} : { line }),
    price: pricesOf(number),
    chance: { [first.side]: chance, [second.side]: otherChance },
    lastMoved: `${durationOf(read - changedAt)} ago`,
  };
}

/** A length of time in whole minutes, rounded down, without the parts that are zero. */
export function durationOf(ms: number): string {
  const minutes = Math.floor(ms / MS_PER_MINUTE);
  if (minutes < 1) return UNDER_A_MINUTE;
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const parts = { day: Math.floor(hours / HOURS_PER_DAY), hour: hours % HOURS_PER_DAY, minute: minutes % MINUTES_PER_HOUR };
  return Object.entries(parts)
    .filter(([, count]) => count > 0)
    .map(([unit, count]) => `${count} ${unit}${count === 1 ? '' : 's'}`)
    .join(' ');
}
