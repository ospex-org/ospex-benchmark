import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AskWorld } from './askMain.js';
import { PROVIDER_KEY_VARS } from './config.js';
import { PROVIDER } from './modelCall.js';
import { MODELS } from './modelEntrants.js';
import { fairChances } from './odds.js';
import { readPrompt } from './promptFile.js';
import type { BoardBlock, BoardGame } from './publicBoard.js';
import {
  argvOf,
  ask,
  DRAFTED,
  EACH_STRUCK_OUT,
  EVERY_KEY,
  forget,
  keep,
  KEYS,
  marketsAsked,
  PART_OF_A_KEY,
  PISTONS_ANSWER,
  PLAIN,
  PROMPTS,
  provider,
  scored,
  SEARCH,
  startEscaped,
  STRUCK_OUT,
  type AskEnd,
} from './testFixtures/askBench.js';
import { pathsUsed } from './testFixtures/pathsUsed.js';
import {
  Bench,
  boardFetchedAt,
  CAPTURED_AT_MS,
  capturedBoard,
  changed,
  ended,
  fetchGameAt,
  gameOf,
  MOST_OF_A_TIME,
  numbersOf,
  OTHER_BLOCKS,
  page,
  withMostDigits,
  type League,
  type Listing,
} from './testFixtures/picksBench.js';
import { namesIt, reachedFrom } from './testFixtures/sourceReader.js';

const SOURCE = dirname(fileURLToPath(import.meta.url));

const BLAZERS_AT_PISTONS = '769';
const STARS_AT_CANADIENS = '778';
const START_OF_2100 = '4102444800';
const CAPTURED: [League, string][] = (['nba', 'nhl'] as const).flatMap((league) =>
  (capturedBoard()[league][0]?.body as { value: Listing }).value.games.map(({ gameId }): [League, string] => [league, gameId]),
);

const PISTONS_START = '2026-12-28T00:00:00Z';
const PISTONS_INPUT = {
  league: 'nba',
  away: 'Portland Trail Blazers',
  home: 'Detroit Pistons',
  now: 'Sunday, December 27, 2026, 1:32 PM Eastern',
  start: 'Sunday, December 27, 2026, 7:00 PM Eastern',
  startsIn: '5 hours 27 minutes',
  markets: {
    spread: {
      line: { away: 2, home: -2 },
      price: { away: -108, home: -111 },
      chance: { away: 0.497, home: 0.503 },
      lastMoved: '2 minutes ago',
    },
    total: {
      line: 218,
      price: { over: -110, under: -110 },
      chance: { over: 0.5, under: 0.5 },
      lastMoved: '3 hours 3 minutes ago',
    },
  },
  notebook: { version: 'none' },
  sheet: { version: 'none' },
};
const CANADIENS_MARKETS = {
  moneyline: {
    price: { away: -122, home: 106 },
    chance: { away: 0.532, home: 0.468 },
    lastMoved: '1 hour 12 minutes ago',
  },
  total: {
    line: 5.5,
    price: { over: 103, under: -121 },
    chance: { over: 0.473, under: 0.527 },
    lastMoved: '1 hour 12 minutes ago',
  },
};

/** What is sent on the spread of a made-up evening's game, whole. */
const RAPTORS_INPUT = `{
  "league": "nba",
  "away": "New Orleans Pelicans",
  "home": "Toronto Raptors",
  "now": "Monday, December 28, 2026, 11:25 AM Eastern",
  "start": "Monday, December 28, 2026, 7:30 PM Eastern",
  "startsIn": "8 hours 5 minutes",
  "markets": {
    "spread": {
      "line": {
        "away": 4,
        "home": -4
      },
      "price": {
        "away": -110,
        "home": -110
      },
      "chance": {
        "away": 0.5,
        "home": 0.5
      },
      "lastMoved": "2 hours 40 minutes ago"
    }
  },
  "notebook": {
    "version": "none"
  },
  "sheet": {
    "version": "none"
  }
}`;

const show = (bench: Bench, game: string, entrant = SEARCH, over: Partial<AskWorld> = {}): Promise<AskEnd> =>
  ask(bench, ['--game', game, '--entrant', entrant, '--show'], over);

/** How many lines `--show` prints before the first input. */
const LINES_BEFORE = 2;

type Input = Record<string, unknown> & { markets: Record<string, unknown> };

/** The inputs of a game's markets read as one. Each is of one market alone, and all of them say the same of the game. */
function joined(texts: readonly string[]): Input {
  const inputs = texts.map((text) => JSON.parse(text) as Input);
  const [first] = inputs;
  assert.ok(first, 'no input was printed');
  for (const { markets, ...game } of inputs) assert.deepEqual([Object.keys(markets).length, { ...game, markets: first.markets }], [1, first]);
  return { ...first, markets: Object.assign({}, ...inputs.map(({ markets }) => markets)) };
}

const inputOf = ({ out }: AskEnd): Input => joined(out.slice(LINES_BEFORE));

/** Each input in the text that the command printed. */
const inputsIn = (printed: string): string[] => printed.slice(printed.indexOf('\n{') + 1).split(/(?<=^\})\n(?=\{)/m);
const marketsIn = (end: AskEnd): string[] => Object.keys(inputOf(end).markets as object);

function keepAnswer(bench: Bench, name: string, text = '{}'): void {
  mkdirSync(join(bench.home, 'answers'), { recursive: true });
  writeFileSync(join(bench.home, 'answers', `${name}.json`), text);
}

function changeGame(bench: Bench, league: League, id: string, change: (game: BoardGame, listing: Listing) => void): void {
  bench.board = capturedBoard();
  bench.board[league][0] = page(changed(league, (listing) => change(gameOf(listing, id), listing)));
}

type Numbers = Record<string, unknown>;

const secondsOf = (time: string): string => String(Date.parse(time) / 1000);

const FULL_SHA256 = '9db67754a4bb941ae4c3f6e85113be4fadd54ca6bb4ca1be2a8294e0d673eb48';
const PLAIN_SHA256 = '5df3f4c0057828cba56f7e6e9e4fe1670ddbe76e80f9a742fabbabce7ea961dc';
/** Each prompt file by its SHA-256. Version 1 of each prompt has the bytes of its draft 3. */
const SHA256 = {
  'full-draft-3.txt': FULL_SHA256,
  'full-v1.txt': FULL_SHA256,
  'plain-draft-3.txt': PLAIN_SHA256,
  'plain-v1.txt': PLAIN_SHA256,
};

test('what is sent: the prompt by its name, version and SHA-256, the settings of the call, and the input of each market of an NBA game, whole', () =>
  Bench.use(async (bench) => {
    const end = await show(bench, BLAZERS_AT_PISTONS);
    assert.deepEqual([end.code, end.err], [0, []]);
    assert.deepEqual(end.out, [
      `prompt full-v1.txt, version v1, SHA-256 ${SHA256['full-v1.txt']}`,
      'model claude-opus-5-6, effort medium, at most 32000 tokens out, search on, at most 5 times',
      ...Object.entries(PISTONS_INPUT.markets).map(([market, number]) => JSON.stringify({ ...PISTONS_INPUT, markets: { [market]: number } }, null, 2)),
    ]);
  }));

test('what is sent: the example of the form as a whole text, from a captured entry with its numbers', () =>
  Bench.use(async (bench) => {
    changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game, { block }) => {
      block.time = secondsOf('2026-12-28T16:25:00Z');
      fetchGameAt(game, Date.parse('2026-12-28T16:25:00Z'));
      game.start = secondsOf('2026-12-29T00:30:00Z');
      game.identity = { shown: true, value: { home: 'Toronto Raptors', away: 'New Orleans Pelicans' } };
      const prices = { homeOddsAmerican: -110, awayOddsAmerican: -110 };
      Object.assign(numbersOf(game)['spread'] ?? {}, { homeLine: -4, awayLine: 4, ...prices, changedAt: '2026-12-28T13:45:00+00:00' });
    });
    assert.deepEqual(await show(bench, BLAZERS_AT_PISTONS).then(({ out, err }) => [out[LINES_BEFORE], err]), [RAPTORS_INPUT, []]);
  }));

test('what is sent: an NHL game with its moneyline, which has a price and no line, and its total', () =>
  Bench.use(async (bench) => {
    assert.deepEqual(inputOf(await show(bench, STARS_AT_CANADIENS)).markets, CANADIENS_MARKETS);
  }));

/** Every path of keys to a value that is no object. */
function pathsIn(value: unknown, path = ''): string[] {
  if (value === null || typeof value !== 'object') return [path];
  return Object.entries(value).flatMap(([key, child]) => pathsIn(child, path === '' ? key : `${path}.${key}`));
}

const GAME_PATHS = ['league', 'away', 'home', 'now', 'start', 'startsIn'];
const PLACES = ['notebook.version', 'sheet.version'];
const pathsOf = (market: string, sides: string[], line: string[]): string[] =>
  [...line, ...['price', 'chance'].flatMap((what) => sides.map((side) => `${what}.${side}`)), 'lastMoved'].map((path) => `markets.${market}.${path}`);
const TOTAL_PATHS = pathsOf('total', ['over', 'under'], ['line']);
const LEAGUE_PATHS: Record<League, string[]> = {
  nba: [...GAME_PATHS, ...pathsOf('spread', ['away', 'home'], ['line.away', 'line.home']), ...TOTAL_PATHS, ...PLACES],
  nhl: [...GAME_PATHS, ...pathsOf('moneyline', ['away', 'home'], []), ...TOTAL_PATHS, ...PLACES],
};

test('never a field beyond those named, and never another input for the other way of entering: every captured game', () =>
  Bench.use(async (bench) => {
    assert.equal(CAPTURED.length, 17);
    for (const [league, game] of CAPTURED) {
      const withSearch = await show(bench, game, SEARCH);
      const plain = await show(bench, game, PLAIN);
      assert.deepEqual([withSearch.code, plain.code], [0, 0], game);
      assert.deepEqual(plain.out.slice(LINES_BEFORE), withSearch.out.slice(LINES_BEFORE), game);
      for (const line of [0, 1]) assert.notEqual(plain.out[line], withSearch.out[line], game);
      assert.deepEqual(pathsIn(inputOf(withSearch)), LEAGUE_PATHS[league], game);
    }
  }));

test("never a market that is not the league's: a spread is not asked in the NHL, nor a moneyline in the NBA", () =>
  Bench.use(async (bench) => {
    for (const [league, game] of CAPTURED) {
      assert.deepEqual(marketsIn(await show(bench, game)), [league === 'nba' ? 'spread' : 'moneyline', 'total'], game);
    }
  }));

const NOT_A_PRICE = 'it is not an American price';
const NOT_IN_TENTHS = 'it is not a whole number of tenths';
const NOT_ABOVE_ZERO = 'a total is above 0';
const NOT_MIRRORED = 'its two lines do not mirror each other';
const NO_NUMBER = 'Expected number, received null';
const NO_INSTANT = 'it is no time that can be read';

/** A time that can be read, written with so many characters by the digits of its fraction. */
const timeOf = (characters: number): string => {
  const [before, after] = ['2026-12-28T00:00:00.', '+00:00'];
  return `${before}${'0'.repeat(characters - before.length - after.length)}${after}`;
};
const TOO_LONG_A_TIME = timeOf(MOST_OF_A_TIME + 1);

type Market = 'spread' | 'moneyline' | 'total';
const GAME_OF_MARKET: Record<Market, [League, string]> = {
  spread: ['nba', BLAZERS_AT_PISTONS],
  moneyline: ['nhl', STARS_AT_CANADIENS],
  total: ['nba', BLAZERS_AT_PISTONS],
};

/** Changes to the market's number that leave it not whole, each with what is then said to be wrong with it. */
const NOT_WHOLE: [Market, Numbers, string][] = [
  ['spread', { awayOddsAmerican: null }, `awayOddsAmerican: ${NO_NUMBER}`],
  ['spread', { homeOddsAmerican: null }, `homeOddsAmerican: ${NO_NUMBER}`],
  ['spread', { homeOddsAmerican: '-110' }, 'homeOddsAmerican: Expected number, received string'],
  ['spread', { awayOddsAmerican: 99 }, `awayOddsAmerican: ${NOT_A_PRICE}`],
  ['spread', { awayOddsAmerican: -99 }, `awayOddsAmerican: ${NOT_A_PRICE}`],
  ['spread', { homeOddsAmerican: 0 }, `homeOddsAmerican: ${NOT_A_PRICE}`],
  ['spread', { homeOddsAmerican: -110.5 }, `homeOddsAmerican: ${NOT_A_PRICE}`],
  ['spread', { awayLine: null }, `awayLine: ${NO_NUMBER}`],
  ['spread', { homeLine: null }, `homeLine: ${NO_NUMBER}`],
  ['spread', { homeLine: null, awayLine: null }, `awayLine: ${NO_NUMBER}; homeLine: ${NO_NUMBER}`],
  ['spread', { awayLine: 2.5 }, NOT_MIRRORED],
  ['spread', { awayLine: -2 }, NOT_MIRRORED],
  ['spread', { awayLine: 2.25, homeLine: -2.25 }, `awayLine: ${NOT_IN_TENTHS}; homeLine: ${NOT_IN_TENTHS}`],
  ['spread', { changedAt: null }, 'changedAt: Expected string, received null'],
  ['spread', { changedAt: 'yesterday' }, 'changedAt: Invalid datetime'],
  ['spread', { changedAt: '2026-12-28T00:00:00+99:00' }, `changedAt: ${NO_INSTANT}`],
  ['moneyline', { changedAt: '2026-12-28T00:00:00-24:00' }, `changedAt: ${NO_INSTANT}`],
  ['total', { changedAt: '2026-12-28T00:00:00+05:60' }, `changedAt: ${NO_INSTANT}`],
  ['spread', { pollCapturedAt: undefined }, 'pollCapturedAt: Required'],
  ['total', { pollCapturedAt: null }, 'pollCapturedAt: Expected string, received null'],
  ['spread', { pollCapturedAt: 1766860309000 }, 'pollCapturedAt: Expected string, received number'],
  ['total', { pollCapturedAt: 'yesterday' }, 'pollCapturedAt: Invalid datetime'],
  ['moneyline', { pollCapturedAt: '2026-12-28T00:00:00+99:00' }, `pollCapturedAt: ${NO_INSTANT}`],
  ['spread', { changedAt: TOO_LONG_A_TIME }, 'changedAt: at most 40 characters'],
  ['moneyline', { changedAt: TOO_LONG_A_TIME, pollCapturedAt: TOO_LONG_A_TIME }, 'changedAt: at most 40 characters; pollCapturedAt: at most 40 characters'],
  ['total', { pollCapturedAt: TOO_LONG_A_TIME }, 'pollCapturedAt: at most 40 characters'],
  ['moneyline', { homeOddsAmerican: null }, `homeOddsAmerican: ${NO_NUMBER}`],
  ['moneyline', { awayOddsAmerican: 50 }, `awayOddsAmerican: ${NOT_A_PRICE}`],
  ['total', { overOddsAmerican: null }, `overOddsAmerican: ${NO_NUMBER}`],
  ['total', { underOddsAmerican: -5 }, `underOddsAmerican: ${NOT_A_PRICE}`],
  ['total', { line: null }, `line: ${NO_NUMBER}`],
  ['total', { line: 218.25 }, `line: ${NOT_IN_TENTHS}`],
  ['total', { line: 0 }, `line: ${NOT_ABOVE_ZERO}`],
  ['total', { line: -218 }, `line: ${NOT_ABOVE_ZERO}`],
  ['total', { line: 1e300 }, 'line: Number must be less than or equal to 9007199254740991'],
];

for (const [market, change, why] of NOT_WHOLE) {
  test(`never a market whose number is not whole, and the other one is asked as before: ${market} ${JSON.stringify(change)}`, () =>
    Bench.use(async (bench) => {
      const [league, id] = GAME_OF_MARKET[market];
      const { [market]: _, ...others } = inputOf(await show(bench, id)).markets as Record<string, unknown>;
      changeGame(bench, league, id, (game) => Object.assign(numbersOf(game)[market] ?? {}, change));
      const end = await show(bench, id);
      assert.deepEqual([end.code, end.err], [0, [`The ${market} is not asked: the market's number is not whole (${why}).`]]);
      assert.deepEqual([Object.keys(others).length, inputOf(end).markets], [1, others]);
    }));
}

/** What the board can say of a game that has no number of the market's, and what is then said of each market. */
const NO_NUMBERS: Record<string, { reference: unknown; why: string }> = {
  'none is shown': { reference: { shown: false, why: 'no-row' }, why: "the market's numbers are not shown (no-row)" },
  'none for either market': {
    reference: { shown: true, value: { moneyline: null, spread: null, total: null } },
    why: "the market's number is not whole (Expected object, received null)",
  },
  'another form': { reference: { shown: true, value: 'soon' }, why: "the market's numbers have another form (value: Expected object, received string)" },
};

for (const [name, { reference, why }] of Object.entries(NO_NUMBERS)) {
  test(`never a number made up for a market that has none, though our book holds quotes for both: ${name}`, () =>
    Bench.use(async (bench) => {
      changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => (game.reference = reference));
      assert.deepEqual(await show(bench, BLAZERS_AT_PISTONS), {
        code: 1,
        out: [],
        err: [`The spread is not asked: ${why}.`, `The total is not asked: ${why}.`, 'No market of game 769 is left to ask.'],
      });
    }));
}

/** Numbers at the edge of what is whole, and what is then shown of the line and the prices. */
const STILL_WHOLE: [Market, Numbers, unknown][] = [
  ['spread', { awayLine: 0, homeLine: 0 }, { line: { away: 0, home: 0 }, price: { away: -108, home: -111 } }],
  ['spread', { awayLine: -2.3, homeLine: 2.3 }, { line: { away: -2.3, home: 2.3 }, price: { away: -108, home: -111 } }],
  ['spread', { awayOddsAmerican: 100, homeOddsAmerican: -100 }, { line: { away: 2, home: -2 }, price: { away: 100, home: -100 } }],
  ['moneyline', { awayOddsAmerican: 2500, homeOddsAmerican: -10000 }, { price: { away: 2500, home: -10000 } }],
  ['total', { line: 218.1 }, { line: 218.1, price: { over: -110, under: -110 } }],
  ['total', { line: 0.1 }, { line: 0.1, price: { over: -110, under: -110 } }],
  ['total', { changedAt: timeOf(MOST_OF_A_TIME), pollCapturedAt: timeOf(MOST_OF_A_TIME) }, { line: 218, price: { over: -110, under: -110 } }],
];

for (const [market, change, expected] of STILL_WHOLE) {
  test(`a market at the edge of what is whole is asked at just that number: ${market} ${JSON.stringify(change)}`, () =>
    Bench.use(async (bench) => {
      const [league, id] = GAME_OF_MARKET[market];
      changeGame(bench, league, id, (game) => Object.assign(numbersOf(game)[market] ?? {}, change));
      const end = await show(bench, id);
      const { chance: _, lastMoved: __, ...number } = (inputOf(end).markets as Record<string, Numbers>)[market] ?? {};
      assert.deepEqual([end.code, end.err, number], [0, [], expected]);
    }));
}

/** What our own book can hold of a game, in the place of its lines. */
const OUR_BOOK: Record<string, (lines: BoardGame['markets']) => unknown> = {
  'other lines and prices': (markets) =>
    JSON.parse(JSON.stringify(markets).replace(/"lineTicks":-?\d+/g, '"lineTicks":777').replace(/"price(Decimal|American)":"[^"]+"/g, '"price$1":"+777"')),
  'no quote': (markets) => JSON.parse(JSON.stringify(markets).replace(/"levels":\{"shown":true,"value":\[[^\]]*\]/g, '"levels":{"shown":true,"value":[]')),
  'no line': () => ({ shown: true, value: { markets: [], marketsNotRead: 0, listComplete: true } }),
  'a list that is not whole': () => ({ shown: true, value: { markets: [], marketsNotRead: 3, listComplete: false } }),
  'nothing that is shown': () => ({ shown: false, why: 'not-read-in-time' }),
};

for (const [name, change] of Object.entries(OUR_BOOK)) {
  test(`never a number of our own book in what is sent, and a market is asked whatever our book holds: ${name}`, () =>
    Bench.use(async (bench) => {
      for (const [league, id] of [GAME_OF_MARKET.spread, GAME_OF_MARKET.moneyline]) {
        bench.board = capturedBoard();
        const before = await show(bench, id);
        changeGame(bench, league, id, (game) => {
          const book = change(game.markets);
          assert.notDeepEqual(book, game.markets);
          Object.assign(game, { markets: book });
        });
        assert.deepEqual([await show(bench, id), before.err], [before, []], id);
      }
    }));
}

/**
 * Pairs of prices, and the two chances in thousandths. Three end in a half that is rounded up, those of 150, 260 and -380,
 * and come out wrong when the two implied chances are worked as decimals.
 */
const CHANCES: [number, number, number, number][] = [
  [-120, 100, 523, 477],
  [100, -120, 477, 523],
  [-110, -110, 500, 500],
  [766, -1312, 93, 907],
  [100, 100, 500, 500],
  [150, -700, 263, 737],
  [260, -188, 313, 687],
  [-380, 140, 688, 312],
  [100000, -100000, 1, 999],
];

/**
 * The same of prices that are too far off for an entry, so that no market with one is asked. The first ends in a half
 * that is rounded up. The second is a hair below a half, and comes out wrong when it is worked in plain numbers.
 */
const FAR_CHANCES: [number, number, number, number][] = [
  [99100, 12399900, 501, 499],
  [-99897, -3333233234, 499, 501],
];

test('the chances: the implied chance of each price that is shown less half of the margin, and they add to 1', () =>
  Bench.use(async (bench) => {
    for (const [away, home, first, second] of CHANCES) {
      changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => {
        Object.assign(numbersOf(game)['spread'] ?? {}, { awayOddsAmerican: away, homeOddsAmerican: home });
        Object.assign(numbersOf(game)['total'] ?? {}, { overOddsAmerican: away, underOddsAmerican: home });
      });
      const { spread, total } = inputOf(await show(bench, BLAZERS_AT_PISTONS)).markets as Record<string, Numbers>;
      assert.deepEqual([spread?.['price'], total?.['price']], [{ away, home }, { over: away, under: home }]);
      const [chance, other] = [first / 1000, second / 1000];
      assert.deepEqual([spread?.['chance'], total?.['chance']], [{ away: chance, home: other }, { over: chance, under: other }], `${away} ${home}`);
    }
  }));

test('the chances of prices that are too far off for an entry are held to the same rule', () => {
  for (const [away, home, first, second] of FAR_CHANCES) assert.deepEqual(fairChances(away, home), [first / 1000, second / 1000], `${away} ${home}`);
});

const impliedOf = (price: number): number => (price < 0 ? -price / (100 - price) : 100 / (100 + price));

test('never two chances that do not add to 1, or that are not from the prices beside them: every captured game', () =>
  Bench.use(async (bench) => {
    for (const [, game] of CAPTURED) {
      for (const { price, chance } of Object.values(inputOf(await show(bench, game)).markets as Record<string, Record<string, Record<string, number>>>)) {
        const [first = NaN, second = NaN] = Object.values(price ?? {}).map(impliedOf);
        const [one = NaN, other = NaN] = Object.values(chance ?? {});
        assert.deepEqual([Object.keys(chance ?? {}), one + other], [Object.keys(price ?? {}), 1], game);
        assert.ok(Math.abs(one - (1 + first - second) / 2) < 0.000501, game);
      }
    }
  }));

const MINUTE = 60;
const READ = '2026-12-27T18:32:00Z';

/** Lengths of time in seconds, and how each is said. */
const DURATIONS: [number, string][] = [
  [1, 'less than a minute'],
  [MINUTE - 1, 'less than a minute'],
  [MINUTE, '1 minute'],
  [59 * MINUTE, '59 minutes'],
  [60 * MINUTE - 1, '59 minutes'],
  [60 * MINUTE, '1 hour'],
  [61 * MINUTE, '1 hour 1 minute'],
  [1440 * MINUTE, '1 day'],
  [1445 * MINUTE, '1 day 5 minutes'],
  [3 * 1440 * MINUTE + 125 * MINUTE, '3 days 2 hours 5 minutes'],
];

/** The three texts of time in what is sent, when the start is so many seconds after the board's read and the change so many before it. */
async function timesOf(bench: Bench, read: string, startsIn: number, movedAgo: number): Promise<{ now: unknown; start: unknown; startsIn: unknown; lastMoved: unknown }> {
  changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game, { block }) => {
    block.time = secondsOf(read);
    game.start = String(Number(block.time) + startsIn);
    fetchGameAt(game, Date.parse(read));
    Object.assign(numbersOf(game)['spread'] ?? {}, { changedAt: new Date(Date.parse(read) - movedAgo * 1000).toISOString() });
  });
  const input = inputOf(await show(bench, BLAZERS_AT_PISTONS, SEARCH, { clock: () => Date.parse(read) }));
  const { lastMoved } = (input['markets'] as Record<string, Numbers>)['spread'] ?? {};
  return { now: input['now'], start: input['start'], startsIn: input['startsIn'], lastMoved };
}

test('how long until the start and since the last change: whole minutes rounded down, and a part of zero is left out', () =>
  Bench.use(async (bench) => {
    for (const [seconds, said] of DURATIONS) {
      const { startsIn, lastMoved } = await timesOf(bench, READ, seconds, seconds);
      assert.deepEqual([startsIn, lastMoved], [said, `${said} ago`], String(seconds));
    }
    for (const movedAgo of [0, -1, -3600]) assert.equal((await timesOf(bench, READ, MINUTE, movedAgo)).lastMoved, 'less than a minute ago');
  }));

test('the days on which the clocks change in New York: each time by the clock of its own moment, and the time between as it passes', () =>
  Bench.use(async (bench) => {
    assert.deepEqual(await timesOf(bench, '2027-03-14T06:30:00Z', 60 * MINUTE, 120 * MINUTE), {
      now: 'Sunday, March 14, 2027, 1:30 AM Eastern',
      start: 'Sunday, March 14, 2027, 3:30 AM Eastern',
      startsIn: '1 hour',
      lastMoved: '2 hours ago',
    });
    assert.deepEqual(await timesOf(bench, '2026-11-01T04:30:00Z', 14 * 60 * MINUTE, 30 * MINUTE), {
      now: 'Sunday, November 1, 2026, 12:30 AM Eastern',
      start: 'Sunday, November 1, 2026, 1:30 PM Eastern',
      startsIn: '14 hours',
      lastMoved: '30 minutes ago',
    });
  }));

test("never a time that a model must do sums on: no time in UTC or in seconds, and no block, in any captured game's text", () =>
  Bench.use(async (bench) => {
    for (const [, game] of CAPTURED) {
      const { out } = await show(bench, game);
      assert.doesNotMatch(out.slice(LINES_BEFORE).join('\n'), /\d{4}-\d{2}|\dT\d|\d:\d{2}:\d{2}|UTC|GMT|\d{5}/, game);
      const { now, start } = inputOf({ code: 0, out, err: [] });
      for (const time of [now, start]) assert.match(String(time), /^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, 2026, \d{1,2}:\d{2} [AP]M Eastern$/, game);
    }
  }));

test("never another input from the same read: this machine's clock has no part in it", () =>
  Bench.use(async (bench) => {
    const first = await show(bench, BLAZERS_AT_PISTONS);
    for (const clock of [0, CAPTURED_AT_MS + 2 * MINUTE * 1000]) {
      assert.deepEqual(await show(bench, BLAZERS_AT_PISTONS, SEARCH, { clock: () => clock }), first);
    }
  }));

test('never a second ask for a market that has a kept answer: whatever that file holds, and only for its own entrant and game', () =>
  Bench.use(async (bench) => {
    const askedBeside = async (...names: [string, string?][]): Promise<[number, string[], string[]]> => {
      forget(bench);
      for (const [name, text] of names) keepAnswer(bench, name, text);
      const { call, sent } = provider(PISTONS_ANSWER);
      const { code, err } = await keep(bench, argvOf(BLAZERS_AT_PISTONS), { ...scored(bench), call });
      return [code, sent.flatMap(marketsAsked), err];
    };
    const left = (market: string): string => `The ${market} is not asked: it has a kept answer.`;
    const others: [string][] = [[`${PLAIN}.769.spread`], [`${SEARCH}.770.spread`], [`${SEARCH}.769.moneyline`]];
    assert.deepEqual(await askedBeside(...others), [0, ['spread', 'total'], []]);
    assert.deepEqual(await askedBeside(...others, [`${SEARCH}.769.spread`, 'cut o']), [0, ['total'], [left('spread')]]);
    assert.deepEqual(await askedBeside(...others, [`${SEARCH}.769.spread`, 'cut o'], [`${SEARCH}.769.total`]), [1, [], [left('spread'), left('total')]]);
  }));

test('an ask that a person starts asks every market whose number is whole, with a version of its prompt or a draft, and with --trial or without: it never looks at the kept answers', () =>
  Bench.use(async (bench) => {
    for (const market of ['spread', 'total']) keepAnswer(bench, `${SEARCH}.769.${market}`);
    const argv = ['--game', BLAZERS_AT_PISTONS, '--entrant', SEARCH, '--show'];
    for (const over of [scored(bench), {}, DRAFTED]) {
      for (const extra of [[], ['--trial']]) {
        let end: AskEnd | undefined;
        const used = await pathsUsed(bench.home, async () => {
          end = await ask(bench, [...argv, ...extra], over);
        });
        assert.ok(end);
        assert.deepEqual([end.code, marketsIn(end), used], [0, ['spread', 'total'], []]);
      }
    }
  }));

test("under the agents' home --show opens nothing, and it writes nothing there or elsewhere. A run that keeps its answers as picks looks for the kept answers and the entries of its own markets, and opens no folder but those of the asks and the days", () =>
  Bench.use(async (bench) => {
    for (const folder of ['secrets', 'agents-keystores', `take-ospex-${SEARCH}`]) {
      mkdirSync(join(bench.home, folder));
      writeFileSync(join(bench.home, folder, 'made-up.txt'), 'made up');
    }
    const over = scored(bench);
    const tree = (): string[] => readdirSync(bench.root, { recursive: true }).map(String).sort();
    const before = tree();
    const used = await pathsUsed(bench.home, () => show(bench, BLAZERS_AT_PISTONS, SEARCH, over));
    assert.deepEqual([used, tree(), bench.requests, bench.calls()], [[], before, ['nba'], []]);
    const stopped = { ...over, call: () => Promise.reject(new Error('stopped here')) };
    const looked = await pathsUsed(bench.home, () => keep(bench, argvOf(BLAZERS_AT_PISTONS), stopped));
    const ofPicks = ['spread.entry', 'spread.json', 'total.entry', 'total.json'].map((name) => `answers/${SEARCH}.769.${name}`);
    assert.deepEqual(looked.filter((path) => /^answers\/[^/]+\.(entry|json)$/.test(path)), ofPicks);
    assert.deepEqual(looked.filter((path) => !/^(answers|days|trials\/locks)(\/|$)/.test(path)), []);
  }));

test('--show needs no home folder, with a version of its prompt or a draft, and with --trial or without', () =>
  Bench.use(async (bench) => {
    bench.environment = { OSPEX_AGENTS_HOME: undefined };
    for (const over of [scored(bench), {}, DRAFTED]) {
      for (const extra of [[], ['--trial']]) {
        const { code, err } = await ask(bench, ['--game', BLAZERS_AT_PISTONS, '--entrant', SEARCH, '--show', ...extra], over);
        assert.deepEqual([code, err], [0, []]);
      }
    }
  }));

test('a game that has started is not asked: not at its start, and still a second before it', () =>
  Bench.use(async (bench) => {
    const start = Date.parse(PISTONS_START);
    const started = { code: 1, out: [], err: ['Game 769 has started.'] };
    bench.board = boardFetchedAt(start - 1000);
    assert.equal((await show(bench, BLAZERS_AT_PISTONS, SEARCH, { clock: () => start - 1000 })).code, 0);
    for (const now of [start, start + 1000]) assert.deepEqual(await show(bench, BLAZERS_AT_PISTONS, SEARCH, { clock: () => now }), started);
    for (const [read, code] of [[start - 1000, 0], [start, 1]] as const) {
      changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game, { block }) => {
        block.time = String(read / 1000);
        fetchGameAt(game, start - 1000);
      });
      const end = await show(bench, BLAZERS_AT_PISTONS, SEARCH, { clock: () => start - 1000 });
      if (code === 0) assert.deepEqual([end.code, inputOf(end)['startsIn']], [0, 'less than a minute']);
      else assert.deepEqual(end, started);
    }
  }));

test('a game that the board does not give is not asked: absent, of another league, or not read', () =>
  Bench.use(async (bench) => {
    const said = async (game: string): Promise<string> => {
      const { code, out, err } = await show(bench, game);
      assert.deepEqual([code, out, err.length], [1, [], 1]);
      return err.join();
    };
    assert.equal(await said('1'), 'Game 1 is not on the board, which was read to its end for nba and nhl.');
    changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => {
      game.league = 'nfl';
    });
    assert.match(await said(BLAZERS_AT_PISTONS), /^The board was not read: nba: its listing gives the game with the league "nfl"\.$/);
    bench.board = { ...capturedBoard(), nba: [{ status: 503, body: {} }] };
    assert.match(await said(BLAZERS_AT_PISTONS), /^The board was not read: nba: a page failed \(.*503.*\)\.$/);
  }));

test("never an ask from a board whose block has another form than the chain's, and one with the most digits is asked as before", () =>
  Bench.use(async (bench) => {
    const before = await show(bench, BLAZERS_AT_PISTONS);
    assert.equal(before.code, 0);
    const withBlock = (change: (block: BoardBlock) => BoardBlock): Promise<AskEnd> => {
      bench.board = capturedBoard();
      changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (_, listing) => (listing.block = change(listing.block)));
      return show(bench, BLAZERS_AT_PISTONS);
    };
    const refused = { code: 1, out: [], err: ['The board was not read: nba: a page failed (its answer has another form).'] };
    for (const [name, change] of Object.entries(OTHER_BLOCKS)) assert.deepEqual(await withBlock(change), refused, name);
    assert.deepEqual(await withBlock(withMostDigits), before);
  }));

const UNSEEN_FAULT = 'it holds a character that cannot be seen';
const withTeams = (names: { home?: string; away?: string }) => (game: BoardGame): unknown =>
  (game.identity = { shown: true, value: { home: PISTONS_INPUT.home, away: PISTONS_INPUT.away, ...names } });
/** The whole of what is said of a team's name that is not sent, which holds no part of the name. */
const nameRefused = (side: string, why: string): RegExp =>
  new RegExp(`^The board's entry of game ${BLAZERS_AT_PISTONS} has another form \\(identity\\.value\\.${side}: ${why}\\)\\.$`);
const MOST_OF_A_NAME = 60;

/** Entries that cannot be read: each stops the ask, and leaves `picks` as it was. */
const UNREADABLE: Record<string, { change: (game: BoardGame) => void; words: RegExp }> = {
  'no start': { change: (game) => delete game.start, words: /another form \(start: Required\)/ },
  'a start that is no number': { change: (game) => (game.start = 'soon'), words: /another form \(start: / },
  'no teams': { change: (game) => delete game.identity, words: /another form \(identity: / },
  'teams that are not shown': { change: (game) => (game.identity = { shown: false, why: 'chain' }), words: /does not show the teams of game 769 \(chain\)/ },
  'a team with no name': { change: withTeams({ home: '' }), words: /another form \(identity\.value\.home: a name is not empty\)\.$/ },
  'a name of 61 characters': { change: withTeams({ away: 'a'.repeat(MOST_OF_A_NAME + 1) }), words: nameRefused('away', 'at most 60 characters') },
  'a name with a line break': { change: withTeams({ home: 'Detroit\nPistons' }), words: nameRefused('home', UNSEEN_FAULT) },
  'a name with a mark that turns the reading direction': { change: withTeams({ away: 'Portland \u202eTrail Blazers' }), words: nameRefused('away', UNSEEN_FAULT) },
};

for (const [name, { change, words }] of Object.entries(UNREADABLE)) {
  test(`an entry that cannot be read is not asked, with what is wrong: ${name}; and picks places from it as before`, () =>
    Bench.use(async (bench) => {
      changeGame(bench, 'nba', BLAZERS_AT_PISTONS, change);
      const { code, out, err } = await show(bench, BLAZERS_AT_PISTONS);
      assert.deepEqual([code, out, err.length], [1, [], 1]);
      assert.match(err.join(), words);
      assert.equal((await bench.pass(['--game', BLAZERS_AT_PISTONS])).code, 0);
      assert.equal(bench.calls().length, 6);
    }));
}

test("a team's name is sent as the board writes it, at its most characters too; and never a game asked whose teams no entry can hold", () =>
  Bench.use(async (bench) => {
    const [home, away] = ['~'.repeat(MOST_OF_A_NAME), "O' b".padEnd(MOST_OF_A_NAME, 'b')];
    changeGame(bench, 'nba', BLAZERS_AT_PISTONS, withTeams({ home, away }));
    const end = await show(bench, BLAZERS_AT_PISTONS);
    assert.deepEqual([end.code, end.err, inputOf(end)], [0, [], { ...PISTONS_INPUT, home, away }]);
    changeGame(bench, 'nba', BLAZERS_AT_PISTONS, withTeams({ home: "Žalgiris O'Néill", away: '山田 Имя' }));
    const why = 'no entry can hold what the board says of it (game.away: it is not printable ASCII; game.home: it is not printable ASCII)';
    const err = [...['spread', 'total'].map((market) => `The ${market} is not asked: ${why}.`), 'No market of game 769 is left to ask.'];
    assert.deepEqual(await show(bench, BLAZERS_AT_PISTONS), { code: 1, out: [], err });
  }));

test('never a market asked whose number no entry can hold: it is left out with the reason, and the other one is asked', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => Object.assign(numbersOf(game)['spread'] ?? {}, { awayOddsAmerican: 100001 }));
    const end = await show(bench, BLAZERS_AT_PISTONS, SEARCH, over);
    assert.deepEqual([end.code, end.err], [0, ['The spread is not asked: no entry can hold what the board says of it (price.away: it is not within 100000).']]);
    assert.deepEqual(Object.keys(inputOf(end)['markets'] as object), ['total']);
  }));

test('never a prompt sent changed: its text is its bytes, its SHA-256 is of them, and a file that is not UTF-8 is refused', () =>
  Bench.use(async (bench) => {
    const file = join(bench.root, 'full-v7.txt');
    for (const text of ['  spaces around \r\n\r\n', '\uFEFFa mark first', 'a longer word: café, −110\n', '']) {
      writeFileSync(file, text);
      const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
      assert.deepEqual(readPrompt(bench.root, 'full-v7.txt'), { file: 'full-v7.txt', version: 'v7', isDraft: false, sha256, text });
    }
    writeFileSync(file, Buffer.from([0x61, 0xff, 0x62]));
    assert.throws(() => readPrompt(bench.root, 'full-v7.txt'), /The prompt full-v7\.txt is not UTF-8\./);
  }));

test('the name of a prompt ends in its version: a draft says so, and any other name is refused before a file is opened', () => {
  for (const [models, expected] of [[MODELS, ['v1', false]], [DRAFTED.models, ['draft-3', true]]] as const) {
    for (const { prompt } of models) assert.deepEqual([readPrompt(PROMPTS, prompt).version, readPrompt(PROMPTS, prompt).isDraft], expected, prompt);
  }
  for (const name of ['full.txt', 'full-draft.txt', 'full-draft-1-v1.txt', 'full-v0.txt', 'full-v1.md', '../full-v1.txt', 'Draft-v1.txt\n']) {
    assert.throws(() => readPrompt(PROMPTS, name), /does not end in a version/, name);
  }
});

test("never a prompt file with other bytes: the folder holds version 1 of the entrants' two prompts and the draft that each was made from, each by its SHA-256, and nothing else", () => {
  const files = readdirSync(PROMPTS).map((name) => [name, createHash('sha256').update(readFileSync(join(PROMPTS, name))).digest('hex')]);
  assert.deepEqual(Object.fromEntries(files), SHA256);
  assert.deepEqual(MODELS.map(({ prompt }) => prompt), ['full-v1.txt', 'plain-v1.txt']);
});

test('the two prompts: plain lines, the same words but for searching and the two places, and the limit that the entrant has', () => {
  const [full, plain] = [SEARCH, PLAIN].map((name) => {
    const model = MODELS.find(({ entrant }) => entrant === name);
    assert.ok(model);
    return { model, text: readPrompt(PROMPTS, model.prompt).text };
  });
  assert.ok(full && plain);
  for (const { text } of [full, plain]) assert.match(text, /^[\x20-\x7e\n]*[^\n]\n$/);
  assert.deepEqual([full.model.search, plain.model.search], [{ on: true, most: 5 }, { on: false, most: 0 }]);
  assert.match(full.text, /You can search the web, up to five times\./);
  assert.match(plain.text, /You can't search\./);
  assert.doesNotMatch(plain.text, /"sheet"|"notebook"/);
  const linesOnlyIn = (one: string, other: string): number => one.split('\n').filter((line) => !other.split('\n').includes(line)).length;
  assert.deepEqual([linesOnlyIn(full.text, plain.text), linesOnlyIn(plain.text, full.text)], [2, 2]);
});

test("without --show it needs the key of the model's provider: with none it calls no model, says so in one line, and reads nothing", () =>
  Bench.use(async (bench) => {
    bench.environment = { ANTHROPIC_API_KEY: undefined };
    for (const extra of [[], ['--trial']]) {
      const end = await ask(bench, ['--game', BLAZERS_AT_PISTONS, '--entrant', SEARCH, ...extra]);
      assert.deepEqual(end, { code: 1, out: [], err: ['ANTHROPIC_API_KEY is not set, and no model is asked without it. With --show ask prints what would be sent.'] });
    }
    assert.deepEqual(bench.requests, []);
  }));

test('its arguments: anything but one game and one entrant that it knows is refused before the board is read', () =>
  Bench.use(async (bench) => {
    const refused: [string[], RegExp][] = [
      [['--show'], /^usage: /],
      [['--game', '769', '--show'], /^usage: /],
      [['--game', '769', '--game', '770', '--entrant', SEARCH, '--show'], /^usage: /],
      [['--game', '769', '--entrant', SEARCH, '--entrant', PLAIN, '--show'], /^usage: /],
      [['--game', '769', '--entrant', SEARCH, '--shw'], /^usage: /],
      [['--game', '0769', '--entrant', SEARCH, '--show'], /^--game must be/],
      [['--game', '../769', '--entrant', SEARCH, '--show'], /^--game must be/],
      [['--game', '769', '--entrant', 'baseline-home', '--show'], /^--entrant must be one of: claude-opus-5-6-search, claude-opus-5-6-plain\.$/],
    ];
    for (const [argv, words] of refused) {
      const { code, out, err } = await ask(bench, argv);
      assert.deepEqual([code, out, err.length], [1, [], 1], argv.join(' '));
      assert.match(err.join(), words);
    }
    assert.deepEqual(bench.requests, []);
  }));

test('the command itself, with no setting but the board: it prints the prompt and the input, and exits with 0', () =>
  Bench.use(async (bench) => {
    changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => {
      game.start = START_OF_2100;
      fetchGameAt(game, Date.now());
    });
    bench.environment = { OSPEX_AGENTS_HOME: undefined, OSPEX_TAKE_MAIN: undefined };
    const { code, out, err } = await ended(bench.askCommand(['--game', BLAZERS_AT_PISTONS, '--entrant', PLAIN, '--show']));
    assert.deepEqual([code, err], [0, '']);
    const [first, second] = out.split('\n');
    assert.equal(first, `prompt plain-v1.txt, version v1, SHA-256 ${SHA256['plain-v1.txt']}`);
    assert.equal(second, 'model claude-opus-5-6, effort medium, at most 32000 tokens out, search off');
    const start = 'Thursday, December 31, 2099, 7:00 PM Eastern';
    assert.deepEqual(joined(inputsIn(out)), { ...PISTONS_INPUT, start, startsIn: '26667 days 5 hours 27 minutes' });
  }));

const runOf = (bench: Bench, ...flags: string[]): ReturnType<typeof ended> =>
  ended(bench.askCommand(['--game', BLAZERS_AT_PISTONS, '--entrant', PLAIN, ...flags]));

const openWithHome = (bench: Bench, home: string): void =>
  changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => {
    game.start = START_OF_2100;
    fetchGameAt(game, Date.now());
    game.identity = { shown: true, value: { home, away: PISTONS_INPUT.away } };
  });

test("never a provider's key printed or sent: with each one set, the command prints what it prints without them, and what would be sent holds no part of one", () =>
  Bench.use(async (bench) => {
    openWithHome(bench, PISTONS_INPUT.home);
    const shown = await runOf(bench, '--show');
    assert.equal(shown.code, 0, shown.err);
    bench.environment = KEYS;
    assert.deepEqual(await runOf(bench, '--show'), shown);
    const beforeScrubbing = await show(bench, BLAZERS_AT_PISTONS, PLAIN);
    assert.equal(`${beforeScrubbing.out.join('\n')}\n`, shown.out);
    const prompts = MODELS.map(({ prompt }) => readPrompt(PROMPTS, prompt).text);
    assert.doesNotMatch([...prompts, ...Object.values(shown)].join('\n'), PART_OF_A_KEY);
  }));

test("never a provider's key printed: with each one set, a board that says them back has each struck out, on both streams", () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    for (const key of Object.values(KEYS)) {
      openWithHome(bench, key);
      const shown = await runOf(bench, '--show');
      assert.deepEqual([shown.code, shown.err], [0, '']);
      assert.equal(joined(inputsIn(shown.out))['home'], STRUCK_OUT);
      assert.doesNotMatch(shown.out, PART_OF_A_KEY);
    }
    bench.board = { ...capturedBoard(), nba: [{ status: 200, body: { shown: false, why: EVERY_KEY } }] };
    const unread = await runOf(bench, '--show');
    assert.deepEqual(unread, { code: 1, out: '', err: `The board was not read: nba: an answer was not shown (${EACH_STRUCK_OUT}).\n` });
    assert.doesNotMatch(unread.err, PART_OF_A_KEY);
  }));

test("never a provider's key printed: a board that says them back under escapes has the whole text struck out, on both streams", () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    for (const key of Object.values(KEYS)) {
      openWithHome(bench, startEscaped(key));
      const shown = await runOf(bench, '--show');
      assert.deepEqual([shown.code, shown.err, shown.out.split('\n').slice(LINES_BEFORE)], [0, '', [STRUCK_OUT, STRUCK_OUT, '']]);
    }
    bench.board = { ...capturedBoard(), nba: [{ status: 200, body: { shown: false, why: startEscaped(EVERY_KEY) } }] };
    assert.deepEqual(await runOf(bench, '--show'), { code: 1, out: '', err: `${STRUCK_OUT}\n` });
  }));

/** Each file that can start a program or open a connection, and with what. */
const STARTS_AND_CONNECTIONS = ['kernelGuard.ts: child_process', 'modelCall.ts: https'];

test("never take: by the source, ask reaches no module that starts it or names its files, one starts another program for the lock alone, and one opens a connection to a model's provider", () => {
  const reached = reachedFrom('askMain.ts', (file) => readFileSync(join(SOURCE, file), 'utf8'));
  const naming = (name: string): string[] => [...reached].filter(([, read]) => namesIt(read, name)).map(([file]) => file);
  assert.deepEqual([...reached.keys()].filter((file) => /^providers\/|^take|^pick(?!Name)/.test(file)), []);
  assert.deepEqual([...reached].flatMap(([file, { modules }]) => modules.filter((name) => /child_process|worker|cluster|^https?$|^net$/.test(name)).map((name) => `${file}: ${name}`)).sort(), STARTS_AND_CONNECTIONS);
  for (const name of ['secrets', 'keystores', 'agents-keystores', 'OSPEX_TAKE_PASSWORD_FILE', 'OSPEX_TAKE_MAIN']) assert.deepEqual(naming(name), [], name);
  for (const name of PROVIDER_KEY_VARS) assert.deepEqual(naming(name).sort(), name === PROVIDER.keyName ? ['config.ts', 'modelCall.ts'] : ['config.ts'], name);
  assert.deepEqual(naming('fetch'), ['fetchers.ts']);
});
