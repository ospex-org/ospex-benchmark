import { z } from 'zod';
import { describeError } from './config.js';
import { getJson, type HttpGet } from './fetchers.js';

/** The markets of a game, and the two sides of each. */
export const SIDES_OF_MARKET = {
  moneyline: ['home', 'away'],
  spread: ['home', 'away'],
  total: ['over', 'under'],
} as const;

export const marketSchema = z.enum(['moneyline', 'spread', 'total']);
export const sideSchema = z.enum(['home', 'away', 'over', 'under']);
export type SideName = z.infer<typeof sideSchema>;

const MAX_PAGES = 30;
const WHY_LIMIT = 300;

/** A block as the board names it: its number and its time in seconds as decimal strings, and its hash. */
export const blockSchema = z.object({ number: z.string(), hash: z.string(), time: z.string() });
const levelSchema = z.object({ priceDecimal: z.string(), priceAmerican: z.string() });

const shownPageSchema = shown(z.object({ block: blockSchema, final: blockSchema }));
const sideLevelsSchema = z.object({ levels: shown(z.array(levelSchema)), complete: z.boolean() });

const gameSchema = z.object({
  gameId: z.string(),
  league: z.string(),
  start: z.unknown(),
  identity: z.unknown(),
  reference: z.unknown(),
  markets: shown(
    z.object({
      markets: z.array(
        z.object({
          market: marketSchema,
          lineTicks: z.number().int(),
          page: shownPageSchema,
          sides: z.record(sideSchema, sideLevelsSchema),
        }),
      ),
      marketsNotRead: z.number().int(),
      listComplete: z.boolean(),
    }),
  ),
});

const answerSchema = shown(
  z.object({
    block: blockSchema,
    games: z.array(gameSchema),
    stopped: z.string().optional(),
    next: z.string().optional(),
  }),
);

/** One line of one market as the board gave it: its page's anchors, and each side's first price, the bettor's best. */
export const boardLineSchema = z.object({
  lineTicks: z.number().int(),
  page: shownPageSchema,
  prices: z.record(sideSchema, levelSchema),
});

export type BoardBlock = z.infer<typeof blockSchema>;
/** A game's entry. Its start, teams and outside numbers are as the board gave them, and nothing here reads them. */
export type BoardGame = z.infer<typeof gameSchema>;
export type BoardLine = z.infer<typeof boardLineSchema>;
type Listing = Extract<z.infer<typeof answerSchema>, { shown: true }>['value'];

/** What one read of the board says of a game. Only `absent` says that the board was read to its end without it. */
export type GameRead =
  | { kind: 'listed'; block: BoardBlock; game: BoardGame }
  | { kind: 'absent' }
  | { kind: 'not read'; why: string };

/** A market that is offered, by its one line; or why it is not. */
export type Offer = { offered: true; line: BoardLine } | { offered: false; reason: string };

/**
 * Reads the public board once for one game: each league's listing in turn, page by page, up to the page
 * that holds the game. A listing that gives the game with another league than its own counts as not read.
 */
export async function readGame(
  apiUrl: string,
  gameId: string,
  leagues: readonly string[],
  get: HttpGet = getJson,
): Promise<GameRead> {
  const gaps: string[] = [];
  for (const league of leagues) {
    const read = await readLeague(apiUrl, gameId, league, get);
    if (read.kind === 'listed') return read;
    if (read.kind === 'not read') gaps.push(`${league}: ${read.why}`);
  }
  return gaps.length === 0 ? { kind: 'absent' } : { kind: 'not read', why: gaps.join('; ') };
}

/**
 * A market is offered when the game's markets were read whole and exactly one of its lines is complete and
 * priced on both sides.
 */
export function offerOf(game: BoardGame, market: z.infer<typeof marketSchema>): Offer {
  if (!game.markets.shown) return { offered: false, reason: `the game's markets are not shown (${game.markets.why})` };
  const { markets, marketsNotRead, listComplete } = game.markets.value;
  if (!listComplete) return { offered: false, reason: "the list of the game's markets is not complete" };
  if (marketsNotRead !== 0) return { offered: false, reason: "some of the game's markets were not read" };

  const lines: BoardLine[] = [];
  for (const { market: name, lineTicks, page, sides } of markets) {
    if (name !== market) continue;
    const [first, second] = SIDES_OF_MARKET[market];
    const firstPrice = bestPrice(sides[first]);
    const secondPrice = bestPrice(sides[second]);
    if (firstPrice === null || secondPrice === null) continue;
    lines.push({ lineTicks, page, prices: { [first]: firstPrice, [second]: secondPrice } });
  }
  const [line, another] = lines;
  if (line === undefined) return { offered: false, reason: 'no line is priced whole on both sides' };
  if (another !== undefined) return { offered: false, reason: 'more than one line is priced on both sides' };
  return { offered: true, line };
}

/** The form of a part that the board shows, or says why it does not. */
export function shown<T extends z.ZodTypeAny>(value: T) {
  return z.discriminatedUnion('shown', [
    z.object({ shown: z.literal(true), value }),
    z.object({ shown: z.literal(false), why: z.string() }),
  ]);
}

function bestPrice(side: z.infer<typeof sideLevelsSchema> | undefined): z.infer<typeof levelSchema> | null {
  if (side === undefined || !side.complete || !side.levels.shown) return null;
  return side.levels.value[0] ?? null;
}

async function readLeague(apiUrl: string, gameId: string, league: string, get: HttpGet): Promise<GameRead> {
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let stopped: string | undefined;
  for (let page = 1; ; page += 1) {
    const read = await readPage(pageUrl(apiUrl, league, cursor), get);
    if (typeof read === 'string') return { kind: 'not read', why: read };
    const game = read.games.find((listed) => listed.gameId === gameId);
    if (game !== undefined) {
      return game.league === league ? { kind: 'listed', block: read.block, game } : { kind: 'not read', why: anotherLeague(game.league) };
    }
    stopped ??= read.stopped;
    if (page === MAX_PAGES) return { kind: 'not read', why: `${MAX_PAGES} pages were read, and no more are` };
    if (read.next === undefined) {
      return stopped === undefined ? { kind: 'absent' } : { kind: 'not read', why: `a page stopped short (${stopped})` };
    }
    if (cursors.has(read.next)) return { kind: 'not read', why: 'a cursor came twice' };
    cursors.add(read.next);
    cursor = read.next;
  }
}

const anotherLeague = (league: string): string =>
  `its listing gives the game with the league ${JSON.stringify(league.slice(0, WHY_LIMIT))}`;

function pageUrl(apiUrl: string, league: string, cursor: string | undefined): string {
  const query = new URLSearchParams({ sport: league, ...(cursor === undefined ? {} : { cursor }) });
  return `${apiUrl}/v1/markets?${query.toString()}`;
}

async function readPage(url: string, get: HttpGet): Promise<Listing | string> {
  let body: unknown;
  try {
    body = await get(url, {});
  } catch (error) {
    return `a page failed (${describeError(error).replace(/\s+/g, ' ').slice(0, WHY_LIMIT)})`;
  }
  const answer = answerSchema.safeParse(body);
  if (!answer.success) return 'a page failed (its answer has another form)';
  return answer.data.shown ? answer.data.value : `an answer was not shown (${answer.data.why})`;
}
