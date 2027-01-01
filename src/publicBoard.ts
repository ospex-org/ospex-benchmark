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
export const MS_PER_SECOND = 1000;
const ANOTHER_FORM = 'a page failed (its answer has another form)';

/** The most characters of a time as the board writes it, and of a block's number. Both are kept as they are written. */
export const MOST_OF_A_TIME = 40;

/** A game's start in seconds, as a decimal string. */
export const startSchema = z.string().regex(/^[0-9]+$/);

/** A block's hash as the chain writes one. */
export const BLOCK_HASH = /^0x[0-9a-f]{64}$/;

const shortDecimal = startSchema.max(MOST_OF_A_TIME);
/** A block as the board names it: its number and its time in seconds as decimal strings, and its hash. */
export const blockSchema = z.object({ number: shortDecimal, hash: z.string().regex(BLOCK_HASH), time: shortDecimal });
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

/** What an entry says of when its game is played. */
const plannedSchema = gameSchema.pick({ gameId: true, league: true }).extend({ start: startSchema });
const openGameSchema = gameSchema.merge(plannedSchema);
const namedEntrySchema = gameSchema.pick({ gameId: true });

const answerSchema = shown(
  z.object({
    block: blockSchema,
    games: z.array(z.unknown()),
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
/** A game's entry. Its start, teams and outside numbers are as the board gave them, and their form is not checked. */
export type BoardGame = z.infer<typeof gameSchema>;
export type BoardLine = z.infer<typeof boardLineSchema>;
type Listing = Extract<z.infer<typeof answerSchema>, { shown: true }>['value'];

/** What one read of the board says of a game. Only `absent` says that the board was read to its end without it. */
export type GameRead =
  | { kind: 'listed'; block: BoardBlock; game: BoardGame }
  | { kind: 'absent' }
  | { kind: 'not read'; why: string };

/** A game that the board lists, the league of its listing, and its start in milliseconds. It holds no line. */
export interface OpenGame {
  gameId: string;
  league: string;
  startsAt: number;
}

/** What a read of the board for one of the open games says of it. */
export type OpenGameRead =
  | { kind: 'listed'; block: BoardBlock; game: BoardGame; startsAt: number }
  | { kind: 'not read'; why: string };

/** A game's whole entry on the board, with the block of the page that gave it, and its start in milliseconds. */
export interface EntryOfGame {
  game: BoardGame;
  block: BoardBlock;
  startsAt: number;
}

/** What one read of whole listings gave of something: one for each game, soonest start first, each part that could not be read by name, and the pages that were read. */
interface EveryGame<Kept> {
  games: Kept[];
  gaps: { what: string; why: string }[];
  pages: number;
}

/**
 * What one read of whole listings gave: their games, soonest start first, and by name each part that could
 * not be read. With `pages` at 0 there was no board at all.
 */
export type OpenGames = EveryGame<OpenGame>;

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
 * Reads the public board once, every page of each league's listing. A page or an entry that cannot be read
 * is a gap and spoils no other. A game that is listed twice is the first of the two. A game that has started
 * is listed until its bets close.
 */
export const readOpenGames = (apiUrl: string, leagues: readonly string[], get: HttpGet = getJson): Promise<OpenGames> =>
  readEveryGame(apiUrl, leagues, get, plannedSchema, (entry) => ({ gameId: entry.gameId, league: entry.league, startsAt: startOf(entry) }));

/** Reads the public board once in the same way, and gives each game's whole entry with its numbers. */
export const readEveryEntry = (apiUrl: string, leagues: readonly string[], get: HttpGet = getJson): Promise<EveryGame<EntryOfGame>> =>
  readEveryGame(apiUrl, leagues, get, openGameSchema, (game, block) => ({ game, block, startsAt: startOf(game) }));

async function readEveryGame<Entry extends { gameId: string; league: string }, Kept extends { startsAt: number }>(
  apiUrl: string,
  leagues: readonly string[],
  get: HttpGet,
  schema: z.ZodType<Entry>,
  keep: (entry: Entry, block: BoardBlock) => Kept,
): Promise<EveryGame<Kept>> {
  const games = new Map<string, Kept>();
  const gaps: EveryGame<Kept>['gaps'] = [];
  let pages = 0;
  for (const league of leagues) {
    const { gap } = await walkListing(apiUrl, league, get, ({ block, games: entries }) => {
      pages += 1;
      for (const entry of entries) {
        const read = readEntry(schema, entry, league);
        if (typeof read === 'string') gaps.push({ what: `${entryName(entry)} on the ${league} listing`, why: read });
        else if (!games.has(read.gameId)) games.set(read.gameId, keep(read, block));
      }
      return null;
    });
    if (gap !== null) gaps.push({ what: `the ${league} listing`, why: gap });
  }
  return { games: [...games.values()].sort((a, b) => a.startsAt - b.startsAt), gaps, pages };
}

/**
 * Reads one of the open games anew from its league's listing, up to the page that holds it, with its start as
 * it is now. Another game's entry that cannot be read does not matter here.
 */
export async function readOpenGame(apiUrl: string, { gameId, league }: OpenGame, get: HttpGet = getJson): Promise<OpenGameRead> {
  const { found, gap } = await walkListing<OpenGameRead>(apiUrl, league, get, ({ block, games }) => {
    const entry = games.find((listed) => gameIdOf(listed) === gameId);
    if (entry === undefined) return null;
    const read = readEntry(openGameSchema, entry, league);
    return typeof read === 'string' ? { kind: 'not read', why: read } : { kind: 'listed', block, game: read, startsAt: startOf(read) };
  });
  return found ?? { kind: 'not read', why: gap ?? `the ${league} listing gives it no more` };
}

/** A game's number as a line may hold it, whatever text the board gave for one. */
export const gameName = (gameId: string): string => `game ${JSON.stringify(gameId.slice(0, WHY_LIMIT))}`;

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
  const { found, gap } = await walkListing<GameRead>(apiUrl, league, get, ({ block, games }) => {
    const read = z.array(gameSchema).safeParse(games);
    if (!read.success) return { kind: 'not read', why: ANOTHER_FORM };
    const game = read.data.find((listed) => listed.gameId === gameId);
    if (game === undefined) return null;
    return game.league === league ? { kind: 'listed', block, game } : { kind: 'not read', why: anotherLeague(game.league) };
  });
  if (found !== null) return found;
  return gap === null ? { kind: 'absent' } : { kind: 'not read', why: gap };
}

/**
 * Walks one league's listing page by page, until `visit` finds something. Without that, `gap` says why the
 * listing was not read to its end, or is null when it was.
 */
async function walkListing<Found>(
  apiUrl: string,
  league: string,
  get: HttpGet,
  visit: (page: Listing) => Found | null,
): Promise<{ found: Found | null; gap: string | null }> {
  const cursors = new Set<string>();
  const endedBy = (gap: string | null): { found: null; gap: string | null } => ({ found: null, gap });
  let cursor: string | undefined;
  let stopped: string | undefined;
  for (let page = 1; ; page += 1) {
    const read = await readPage(pageUrl(apiUrl, league, cursor), get);
    if (typeof read === 'string') return endedBy(read);
    const found = visit(read);
    if (found !== null) return { found, gap: null };
    stopped ??= read.stopped;
    if (page === MAX_PAGES) return endedBy(`${MAX_PAGES} pages were read, and no more are`);
    if (read.next === undefined) return endedBy(stopped === undefined ? null : `a page stopped short (${stopped})`);
    if (cursors.has(read.next)) return endedBy('a cursor came twice');
    cursors.add(read.next);
    cursor = read.next;
  }
}

/** An entry of one league's listing by a schema, or why it cannot be used. */
function readEntry<Entry extends { league: string }>(schema: z.ZodType<Entry>, entry: unknown, league: string): Entry | string {
  const read = schema.safeParse(entry);
  if (read.success) return read.data.league === league ? read.data : anotherLeague(read.data.league);
  const [issue] = read.error.issues;
  const where = issue === undefined ? '' : ` (${issue.path.join('.')}: ${issue.message})`;
  return `its entry has another form${where.slice(0, WHY_LIMIT)}`;
}

function gameIdOf(entry: unknown): string | null {
  const read = namedEntrySchema.safeParse(entry);
  return read.success ? read.data.gameId : null;
}

function entryName(entry: unknown): string {
  const gameId = gameIdOf(entry);
  return gameId === null ? 'a game with no number' : gameName(gameId);
}

const startOf = ({ start }: z.infer<typeof plannedSchema>): number => Number(start) * MS_PER_SECOND;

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
  if (!answer.success) return ANOTHER_FORM;
  return answer.data.shown ? answer.data.value : `an answer was not shown (${answer.data.why})`;
}
