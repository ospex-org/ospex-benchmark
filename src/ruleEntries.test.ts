import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BASELINE_RULES_PARTICIPANTS } from './baselineRules.js';
import { SEARCH } from './testFixtures/askBench.js';
import {
  Bench,
  boardFetchedAt,
  capturedBoard,
  CAPTURED_AT_MS,
  changed,
  ENDPOINTS,
  EVERY_ROW,
  gameOf,
  numbersOf,
  page,
  RULE_ADDRESSES,
  type League,
  type ListedGame,
  type Listing,
} from './testFixtures/picksBench.js';

const PISTONS = '769';
const CANADIENS = '778';
const EVERY = ['--every-open-game'];
const NBA_BLOCK = 99793890;
const NHL_BLOCK = 99793891;
const GAMES_ON_THE_BOARD = 17;

type Numbers = Record<string, Record<string, unknown>>;

/** Changes one game on a bench's board. */
function changeGame(bench: Bench, league: League, id: string, change: (game: ListedGame) => void): void {
  bench.board[league][0] = page(changed(league, (listing) => change(gameOf(listing, id))));
}

/** The side that each entry of a game is on, by its entrant and market. */
const sidesOf = (bench: Bench, game: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(bench.entries())
      .filter(([name]) => name.includes(`.${game}.`))
      .map(([name, text]) => [name.replace(`.${game}.`, ' ').replace('.entry', ''), (JSON.parse(text) as { side: string }).side]),
  );

const CANADIENS_SIDES = {
  'baseline-away moneyline': 'away',
  'baseline-favorite moneyline': 'away',
  'baseline-home moneyline': 'home',
  'baseline-over total': 'over',
  'baseline-under total': 'under',
  'baseline-underdog moneyline': 'home',
};
const PISTONS_SIDES = {
  'baseline-away spread': 'away',
  'baseline-favorite spread': 'home',
  'baseline-home spread': 'home',
  'baseline-over total': 'over',
  'baseline-under total': 'under',
  'baseline-underdog spread': 'away',
};

test("the rules' entries: six for a game of either league, each the text that the market's number and its rule give", () =>
  Bench.use(async (bench) => {
    const { code, out, err } = await bench.run(['--game', CANADIENS]);
    assert.deepEqual([code, err, out.sort()], [0, [], Object.entries(CANADIENS_SIDES).map(([what, side]) => `${what.replace(' ', `.${CANADIENS}.`)}.entry: ${side}`)]);
    assert.deepEqual(sidesOf(bench, CANADIENS), CANADIENS_SIDES);
    assert.equal((await bench.run(['--game', PISTONS])).code, 0);
    assert.deepEqual(sidesOf(bench, PISTONS), PISTONS_SIDES);
    const texts = bench.entries();
    assert.equal(
      texts[`baseline-favorite.${CANADIENS}.moneyline.entry`],
      `{"author":"0x${'3'.repeat(40)}","format":"ospex.rule-pick.v1","game":{"away":"Dallas Stars","home":"Montreal Canadiens","id":778,"league":"nhl"},"market":"moneyline","price":{"away":-122,"home":106},"read":{"block":99793891,"taken":1798396313,"time":1798396369},"rule":"baseline-favorite","rules":"baseline-rules-v1","side":"away","units":1}`,
    );
    assert.equal(
      texts[`baseline-underdog.${PISTONS}.spread.entry`],
      `{"author":"0x${'4'.repeat(40)}","format":"ospex.rule-pick.v1","game":{"away":"Portland Trail Blazers","home":"Detroit Pistons","id":769,"league":"nba"},"line":{"away":2,"home":-2},"market":"spread","price":{"away":-108,"home":-111},"read":{"block":99793890,"taken":1798396310,"time":1798396367},"rule":"baseline-underdog","rules":"baseline-rules-v1","side":"away","units":1}`,
    );
  }));

test("the rules' entries: they are decided from the market's number, whatever our own book holds", () =>
  Bench.use(async (bench) => {
    changeGame(bench, 'nba', PISTONS, (game) => {
      assert.ok(game.markets.shown);
      game.markets.value.markets = [];
      Object.assign(numbersOf(game).spread ?? {}, { awayLine: -3.5, homeLine: 3.5 });
    });
    await bench.run(['--game', PISTONS]);
    assert.deepEqual(sidesOf(bench, PISTONS), { ...PISTONS_SIDES, 'baseline-favorite spread': 'away', 'baseline-underdog spread': 'home' });
  }));

test("the rules' entries: --entrant narrows them to one rule, and a model's entrant is none", () =>
  Bench.use(async (bench) => {
    assert.equal((await bench.run(['--game', PISTONS, '--entrant', 'baseline-over'])).code, 0);
    assert.deepEqual(Object.keys(bench.entries()), [`baseline-over.${PISTONS}.total.entry`]);
    const { code, err } = await bench.run(['--game', PISTONS, '--entrant', SEARCH]);
    assert.deepEqual([code, err], [1, [`--entrant must be one of: ${BASELINE_RULES_PARTICIPANTS.join(', ')}. Nothing was run.`]]);
  }));

for (const [name, argv] of Object.entries({ 'one game': ['--game', CANADIENS], 'every open game': EVERY })) {
  test(`never a run of take without --bet, a bet that is fixed included: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = ENDPOINTS;
      bench.answers({ result: { state: 'not filled', order: { hash: `0x${'ab'.repeat(32)}`, oddsTick: 200 } } });
      await bench.pass(['--game', CANADIENS]);
      assert.equal(bench.pick(`baseline-home.${CANADIENS}.moneyline`).status, 'fixed');
      const before = bench.calls().length;
      const text = bench.pickText(`baseline-home.${CANADIENS}.moneyline`);
      const { code } = await bench.run(argv);
      assert.deepEqual([code, bench.calls().length, bench.pickText(`baseline-home.${CANADIENS}.moneyline`)], [0, before, text]);
      assert.deepEqual(sidesOf(bench, CANADIENS), CANADIENS_SIDES);
      const entries = bench.entries();
      await bench.pass(argv);
      assert.ok(bench.calls().length > before);
      assert.deepEqual(bench.entries(), entries);
    }));
}

test('never a run of take without --bet: no setting of a bet is needed, and no folder of the picks', () =>
  Bench.use(async (bench) => {
    bench.environment = { OSPEX_TAKE_MAIN: undefined, OSPEX_AGENTS_HOME: join(bench.root, 'another-home') };
    mkdirSync(join(bench.root, 'another-home'));
    assert.deepEqual(await bench.run(['--game', CANADIENS, '--entrant', 'baseline-over']), { code: 0, out: [`baseline-over.${CANADIENS}.total.entry: over`], err: [] });
    assert.equal((await bench.pass(['--game', CANADIENS])).code, 1);
  }));

test('never an entry written over: a later pass with another number leaves each one as it is, and says so', () =>
  Bench.use(async (bench) => {
    await bench.run(['--game', CANADIENS]);
    const entries = bench.entries();
    changeGame(bench, 'nhl', CANADIENS, (game) => Object.assign(numbersOf(game).moneyline ?? {}, { awayOddsAmerican: 150, homeOddsAmerican: -170 }));
    const { code, out, err } = await bench.run(['--game', CANADIENS]);
    assert.deepEqual([code, out, err.length], [0, [], 6]);
    assert.ok(err.includes(`baseline-favorite.${CANADIENS}.moneyline.entry is there already, and stays.`));
    assert.deepEqual(bench.entries(), entries);
  }));

test('never an entry for a game that has started, by the clock or by the time of the read', () =>
  Bench.use(async (bench) => {
    const start = 1798416000;
    const started = { code: 0, out: [], err: [`game "${CANADIENS}": Game ${CANADIENS} has started.`] };
    bench.board = boardFetchedAt(start * 1000);
    bench.clock = () => start * 1000;
    assert.deepEqual(await bench.run(['--game', CANADIENS]), started);
    bench.clock = () => CAPTURED_AT_MS;
    const { value: listing } = bench.board.nhl[0]?.body as { value: Listing };
    listing.block.time = String(start);
    assert.deepEqual(await bench.run(['--game', CANADIENS]), started);
    assert.deepEqual(bench.entries(), {});
    bench.board = boardFetchedAt(start * 1000 - 1);
    bench.clock = () => start * 1000 - 1;
    assert.equal((await bench.run(['--game', CANADIENS])).out.length, 6);
  }));

test('never an entry for a game that starts while the pass writes: the start is looked at when the file is whole and has no name yet', () =>
  Bench.use(async (bench) => {
    const start = 1798416000 * 1000;
    bench.board = boardFetchedAt(start - 1);
    const started = ['moneyline', 'total'].map((market) => `game "${CANADIENS}", ${market}: Game ${CANADIENS} has started.`);

    bench.clock = () => (bench.answerFiles().some((name) => name.endsWith('.new')) ? start : start - 1);
    assert.deepEqual(await bench.run(['--game', CANADIENS]), { code: 0, out: [], err: started });
    assert.deepEqual(bench.answerFiles().filter((name) => /\.(entry|new)$/.test(name)), []);

    bench.clock = () => (Object.keys(bench.entries()).length > 0 ? start : start - 1);
    const { out } = await bench.run(['--game', CANADIENS]);
    assert.deepEqual([out.length, Object.keys(bench.entries()).length], [1, 1]);
  }));

const HOME = 'baseline-home';
const address = RULE_ADDRESSES[HOME];
const OTHER_ADDRESS = `0x${'ab'.repeat(20)}`;
const ROWS_OF_HOME: [string, object[], string | null][] = [
  ['no row at all', [], null],
  ['a row that has ended', [{ entrant: HOME, address, first: 1, last: NHL_BLOCK - 1 }], null],
  ['a row that has not begun', [{ entrant: HOME, address, first: NHL_BLOCK + 1, last: null }], null],
  ['a row that ends at the block of the read', [{ entrant: HOME, address, first: 1, last: NHL_BLOCK }, { entrant: HOME, address: OTHER_ADDRESS, first: NHL_BLOCK + 1, last: null }], address ?? ''],
  ['a row that begins at the block of the read', [{ entrant: HOME, address, first: 1, last: NHL_BLOCK - 1 }, { entrant: HOME, address: OTHER_ADDRESS, first: NHL_BLOCK, last: null }], OTHER_ADDRESS],
];
for (const [name, rows, author] of ROWS_OF_HOME) {
  test(`never an entry under a row that does not count: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.lists(rows);
      const { code, err } = await bench.run(['--game', CANADIENS, '--entrant', HOME]);
      const authors = Object.values(bench.entries()).map((text) => (JSON.parse(text) as { author: string }).author);
      assert.deepEqual([code, authors], [0, author === null ? [] : [author]]);
      assert.deepEqual(err, author === null ? [`${HOME}: it is not in the list of entrants`] : []);
    }));
}

test('a list of entrants that cannot be used stops the pass before the board is read', () =>
  Bench.use(async (bench) => {
    bench.lists([...EVERY_ROW, ...EVERY_ROW]);
    for (const argv of [['--game', CANADIENS], EVERY]) {
      const { code, err } = await bench.run(argv);
      assert.deepEqual([code, err], [1, ['The list of entrants cannot be used (two rows of one entrant or of one address count at one block). Nothing was run.']]);
    }
    assert.deepEqual([bench.requests, bench.entries()], [[], {}]);
  }));

const NOT_WHOLE: [string, (numbers: Numbers) => unknown][] = [
  ['it has no number', (numbers) => delete numbers.total],
  ['one price is missing', (numbers) => Object.assign(numbers.total ?? {}, { overOddsAmerican: null })],
  ['nobody says when it was last taken', (numbers) => delete numbers.total?.pollCapturedAt],
  ['its line is beyond what the rules take', (numbers) => Object.assign(numbers.total ?? {}, { line: 100_000.1 })],
  ['its line is beyond what the format takes', (numbers) => Object.assign(numbers.total ?? {}, { line: 1000 })],
];
for (const [name, spoil] of NOT_WHOLE) {
  test(`no market is held back for the other one: the total waits because ${name}, and is written once it is whole`, () =>
    Bench.use(async (bench) => {
      const total = ['baseline-over total', 'baseline-under total'];
      changeGame(bench, 'nhl', CANADIENS, (game) => spoil(numbersOf(game)));
      const { code, out, err } = await bench.run(['--game', CANADIENS]);
      assert.deepEqual([code, out.length, err.length], [0, 4, 1]);
      assert.ok(err[0]?.startsWith(`game "${CANADIENS}", total: `), err[0]);
      assert.deepEqual(Object.keys(sidesOf(bench, CANADIENS)), Object.keys(CANADIENS_SIDES).filter((what) => !total.includes(what)));
      bench.board = capturedBoard();
      assert.equal((await bench.run(['--game', CANADIENS])).out.length, 2);
      assert.deepEqual(sidesOf(bench, CANADIENS), CANADIENS_SIDES);
    }));
}

test('no market is held back for the other one: a whole total has its entries in the pass that finds no whole spread', () =>
  Bench.use(async (bench) => {
    changeGame(bench, 'nba', PISTONS, (game) => delete numbersOf(game).spread);
    for (const argv of [['--game', PISTONS], EVERY]) {
      const { code, err } = await bench.run(argv);
      assert.deepEqual([code, err.filter((line) => line.includes(PISTONS))], [0, [`game "${PISTONS}", spread: the market's number is not whole (Required)`]]);
      assert.deepEqual(sidesOf(bench, PISTONS), { 'baseline-over total': 'over', 'baseline-under total': 'under' });
      rmSync(join(bench.home, 'answers'), { recursive: true });
    }
  }));

test('every open game: six entries each, and then a pass reads the listings alone and says nothing', () =>
  Bench.use(async (bench) => {
    const first = await bench.run(EVERY);
    assert.deepEqual([first.code, first.err, first.out.length], [0, [], 6 * GAMES_ON_THE_BOARD]);
    const entries = bench.entries();
    assert.equal(Object.keys(entries).length, 6 * GAMES_ON_THE_BOARD);
    assert.deepEqual([...new Set(Object.values(entries).map((text) => (JSON.parse(text) as { read: { block: number } }).read.block))].sort(), [NBA_BLOCK, NHL_BLOCK]);
    const listings = bench.board.nba.length + bench.board.nhl.length;
    bench.requests.length = 0;
    assert.deepEqual(await bench.run(EVERY), { code: 0, out: [], err: [] });
    assert.deepEqual([bench.requests.length, bench.entries()], [listings, entries]);
  }));

test('every open game: what has no entry is said once, until something else fails', () =>
  Bench.use(async (bench) => {
    bench.lists(EVERY_ROW.filter(({ entrant }) => entrant !== HOME));
    changeGame(bench, 'nhl', CANADIENS, (game) => delete numbersOf(game).total);
    const { code, out, err } = await bench.run(EVERY);
    assert.deepEqual([code, out.length], [0, 5 * GAMES_ON_THE_BOARD - 2]);
    assert.deepEqual(err.sort(), [`${HOME}: it is not in the list of entrants`, `game "${CANADIENS}", total: the market's number is not whole (Required)`]);
    assert.deepEqual(await bench.run(EVERY), { code: 0, out: [], err: [] });
    bench.lists(EVERY_ROW);
    bench.board = capturedBoard();
    const last = await bench.run(EVERY);
    assert.deepEqual([last.code, last.err, last.out.length], [0, [], GAMES_ON_THE_BOARD + 2]);
  }));

test('every open game: one that has started has no entry, and neither has one whose number can be no name of a file', () =>
  Bench.use(async (bench) => {
    bench.board.nba = [];
    bench.board.nhl[0] = page(
      changed('nhl', (listing) => {
        const [first, second] = [gameOf(listing, CANADIENS), gameOf(listing, '777')];
        first.gameId = '../778';
        second.start = String(CAPTURED_AT_MS / 1000);
        listing.games = [first, second, gameOf(listing, '776')];
      }),
    );
    const { code, out, err } = await bench.run(EVERY);
    assert.deepEqual([code, out.length], [0, 6]);
    assert.equal(err.filter((line) => line === 'game "../778": no pick can be named by its number').length, 1);
    assert.deepEqual([...new Set(Object.keys(bench.entries()).map((name) => name.split('.')[1]))], ['776']);
  }));

test("a file that is no entry in the place of one stays: a pass writes over nothing", () =>
  Bench.use(async (bench) => {
    mkdirSync(join(bench.home, 'answers'));
    const path = join(bench.home, 'answers', `baseline-over.${CANADIENS}.total.entry`);
    writeFileSync(path, 'something else');
    await bench.run(['--game', CANADIENS]);
    assert.equal(readFileSync(path, 'utf8'), 'something else');
  }));

test('the timer: no file of it names --bet, or a setting that take needs', () => {
  const folder = fileURLToPath(new URL('../operations/', import.meta.url));
  for (const name of ['picks.service', 'picks.timer']) {
    const lines = readFileSync(join(folder, name), 'utf8').split(/\r?\n/).filter((line) => !line.startsWith('#'));
    assert.equal(/--bet|OSPEX_TAKE|OSPEX_COURIER|POLYGON_RPC/.test(lines.join('\n')), false, name);
  }
});
