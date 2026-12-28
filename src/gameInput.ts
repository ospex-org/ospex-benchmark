import { z } from 'zod';
import { MS_PER_SECOND, shown, SIDES_OF_MARKET, startSchema, type BoardBlock, type BoardGame, type BoardLine } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The form of what a model is shown of a game. */
export const GAME_INPUT_VERSION = 'game-input-v1';

/** The version of a part that no model is given yet. */
export const NOT_GIVEN = 'none';

const TICKS_PER_POINT = 10;
const INDENT = 2;

const numberOrNone = z.number().nullable();
const teamPrices = { homeOddsAmerican: numberOrNone, awayOddsAmerican: numberOrNone };
const changed = { changedAt: z.string().datetime({ offset: true }) };

/** What is read here of a game's entry on the board, beside our own lines. */
const entrySchema = z.object({
  start: startSchema,
  identity: shown(z.object({ home: z.string().min(1), away: z.string().min(1) })),
  reference: shown(
    z.object({
      moneyline: z.object({ ...teamPrices, ...changed }).nullable(),
      spread: z.object({ homeLine: numberOrNone, awayLine: numberOrNone, ...teamPrices, ...changed }).nullable(),
      total: z.object({ line: numberOrNone, overOddsAmerican: numberOrNone, underOddsAmerican: numberOrNone, ...changed }).nullable(),
    }),
  ),
});
type Entry = z.infer<typeof entrySchema>;

const AMERICAN = /^[+-][0-9]+$/;

/** An ask that is not made. Its message says why. */
export class NotAsked extends Error {}

/** A market that a model is asked, with our line for it as the board offers it whole. */
export interface AskedMarket {
  market: MarketKey;
  line: BoardLine;
}

/**
 * What a model is shown of a game, as it is sent, and the start of the game in milliseconds. The text is made of the
 * board's read and of the markets alone, so it is the same for every entrant that is asked the same markets from the
 * same read.
 *
 * @throws {NotAsked} for a game that has started, or whose entry cannot be read.
 */
export function gameInput(game: BoardGame, block: BoardBlock, asked: readonly AskedMarket[], now: number): { input: string; start: number } {
  const read = entrySchema.safeParse(game);
  if (!read.success) throw new NotAsked(`The board's entry of game ${game.gameId} has another form (${faultsOf(read.error)}).`);
  const { identity, reference } = read.data;
  const start = Number(read.data.start) * MS_PER_SECOND;
  if (hasStarted(start, now)) throw new NotAsked(startedWords(game.gameId));
  if (!identity.shown) throw new NotAsked(`The board does not show the teams of game ${game.gameId} (${identity.why}).`);
  const input = {
    league: game.league,
    home: identity.value.home,
    away: identity.value.away,
    start: utc(start),
    read: { time: utc(Number(block.time) * MS_PER_SECOND), block: block.number },
    markets: Object.fromEntries(asked.map(({ market, line }) => [market, { ours: ourNumbers(market, line), outside: outsideNumbers(market, reference) }])),
    notebook: { version: NOT_GIVEN },
    sheet: { version: NOT_GIVEN },
  };
  return { input: JSON.stringify(input, null, INDENT), start };
}

/** Whether a game that starts at a time has started, both in milliseconds. */
export const hasStarted = (start: number, now: number): boolean => start <= now;

/** What is said of a game that is not asked because it has started. */
export const startedWords = (game: string): string => `Game ${game} has started.`;

function ourNumbers(market: MarketKey, { lineTicks, prices }: BoardLine) {
  const price = Object.fromEntries(SIDES_OF_MARKET[market].map((side) => [side, american(prices[side]?.priceAmerican)]));
  const line = lineTicks / TICKS_PER_POINT;
  if (market === 'moneyline') return { price };
  return { line: market === 'spread' ? { home: line, away: -line } : line, price };
}

function american(price: string | undefined): number {
  if (price === undefined || !AMERICAN.test(price)) throw new NotAsked(`The board gives a price that is not an American one: ${price}.`);
  return Number(price);
}

function outsideNumbers(market: MarketKey, reference: Entry['reference']) {
  if (!reference.shown) return null;
  const { moneyline, spread, total } = reference.value;
  if (market === 'moneyline') return moneyline && { price: teamPricesOf(moneyline), changed: changeOf(moneyline) };
  if (market === 'spread') {
    return spread && { line: { home: spread.homeLine, away: spread.awayLine }, price: teamPricesOf(spread), changed: changeOf(spread) };
  }
  return total && { line: total.line, price: { over: total.overOddsAmerican, under: total.underOddsAmerican }, changed: changeOf(total) };
}

const teamPricesOf = ({ homeOddsAmerican, awayOddsAmerican }: { homeOddsAmerican: number | null; awayOddsAmerican: number | null }) => ({
  home: homeOddsAmerican,
  away: awayOddsAmerican,
});

const changeOf = ({ changedAt }: { changedAt: string }): string => utc(Date.parse(changedAt));

/** A time to the second, in UTC. */
const utc = (ms: number): string => new Date(ms).toISOString().replace(/\.[0-9]{3}Z$/, 'Z');

const faultsOf = (error: z.ZodError): string => error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('; ');
