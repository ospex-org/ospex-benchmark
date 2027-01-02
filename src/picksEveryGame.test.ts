import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  Bench,
  CAPTURED_AT_MS,
  changed,
  ended,
  ENDPOINTS,
  gameOf,
  page,
  until,
  type Call,
  type League,
  type ListedGame,
  type PageAnswer,
  type StandInAnswer,
} from './testFixtures/picksBench.js';
import { startLine } from './testFixtures/unitLine.js';

const EVERY = ['--every-open-game'];
const PISTONS = '769';
const CANADIENS = '778';
const KINGS = '766';
const HOUR = 3600;
const NOW = CAPTURED_AT_MS / 1000;

const linuxOnly = { skip: process.platform === 'linux' ? false : 'this system has no flock' };

/** A case on a bench of its own, with each setting that a pass over every game needs. */
const onBench = (body: (bench: Bench) => Promise<void>): Promise<void> =>
  Bench.use((bench) => {
    bench.environment = ENDPOINTS;
    return body(bench);
  });

const FILLED: StandInAnswer = { result: { state: 'filled', order: { hash: `0x${'cd'.repeat(32)}`, oddsTick: 200 }, filled: '10000' } };
const NO_QUOTE: StandInAnswer = { result: { state: 'no quote' } };
const NO_KEYSTORE: StandInAnswer = { result: { state: 'refused', refusal: 'KEYSTORE' } };
const NOT_JSON: StandInAnswer = { text: 'something else', code: 0 };

/** Each game's six bets, read off the made-up board by hand: the entrant, the market, the side and the line. */
const SIX_BETS = {
  [PISTONS]: [
    'baseline-home spread home -20',
    'baseline-away spread away -20',
    'baseline-favorite spread home -20',
    'baseline-underdog spread away -20',
    'baseline-over total over 2180',
    'baseline-under total under 2180',
  ],
  [CANADIENS]: [
    'baseline-home moneyline home',
    'baseline-away moneyline away',
    'baseline-favorite moneyline away',
    'baseline-underdog moneyline home',
    'baseline-over total over 55',
    'baseline-under total under 55',
  ],
  [KINGS]: [
    'baseline-home spread home 25',
    'baseline-away spread away 25',
    'baseline-favorite spread away 25',
    'baseline-underdog spread home 25',
    'baseline-over total over 2345',
    'baseline-under total under 2345',
  ],
} as const;
type Game = keyof typeof SIX_BETS;

const betsOf = (...games: Game[]): string[] => games.flatMap((game) => SIX_BETS[game].map((bet) => `${game} ${bet}`));

/** What the stand-in was asked, in the words of the bets above. */
function askedOf({ argv }: Call): string {
  const flag = (name: string): string[] => (argv.includes(name) ? [argv[argv.indexOf(name) + 1] ?? ''] : []);
  const entrant = (argv[1] ?? '').replace('ospex-', '');
  return [...flag('--game'), entrant, ...flag('--market'), ...flag('--side'), ...flag('--line-ticks')].join(' ');
}
const asked = (bench: Bench): string[] => bench.calls().map(askedOf);

const LEAGUE_OF: Record<Game, League> = { [PISTONS]: 'nba', [KINGS]: 'nba', [CANADIENS]: 'nhl' };

/** The captured board with these games alone, each with the start that is given, in seconds. */
function boardOf(starts: Partial<Record<Game, number>>, change: (game: ListedGame) => void = () => undefined): Record<League, PageAnswer[]> {
  const listing = (league: League): PageAnswer =>
    page(
      changed(league, (listed) => {
        delete listed.next;
        listed.games = listed.games.filter(({ gameId }) => starts[gameId as Game] !== undefined);
        for (const game of listed.games) {
          game.start = String(starts[game.gameId as Game]);
          change(game);
        }
      }),
    );
  return { nba: [listing('nba')], nhl: [listing('nhl')] };
}

const THREE_GAMES = { [KINGS]: NOW + 3 * HOUR, [PISTONS]: NOW + HOUR, [CANADIENS]: NOW + 2 * HOUR };
const changing = (id: Game, change: (game: ListedGame) => void) => (game: ListedGame): void => {
  if (game.gameId === id) change(game);
};

/** Takes one market of a game off the board. */
function withoutMarket(name: string): (game: ListedGame) => void {
  return ({ markets }) => {
    assert.ok(markets.shown);
    markets.value.markets = markets.value.markets.filter(({ market }) => market !== name);
  };
}

/** Puts each spread of a game at another line. */
function withSpreadAt(lineTicks: number): (game: ListedGame) => void {
  return ({ markets }) => {
    assert.ok(markets.shown);
    for (const line of markets.value.markets) if (line.market === 'spread') line.lineTicks = lineTicks;
  };
}

/** A page of the NBA listing that holds one of the three games alone. */
const pageWith = (id: Game, isLast: boolean): PageAnswer =>
  page(
    changed('nba', (listed) => {
      if (isLast) delete listed.next;
      listed.games = [{ ...gameOf(listed, id), start: String(THREE_GAMES[id]) }];
    }),
  );

const statuses = (bench: Bench): string[] =>
  readdirSync(bench.picks).filter((name) => name.endsWith('.json')).map((name) => bench.pick(name.slice(0, -'.json'.length)).status);
const filesOf = (bench: Bench): string[][] => readdirSync(bench.picks).map((name) => [name, readFileSync(join(bench.picks, name), 'utf8')]);

test('every open game: one pass asks the six picks of each game that has not started, soonest start first', () =>
  onBench(async (bench) => {
    bench.board = boardOf(THREE_GAMES);
    bench.answers(FILLED);
    const { code, out, err } = await bench.pass(EVERY);
    assert.deepEqual([code, err], [0, []]);
    assert.deepEqual(asked(bench), betsOf(PISTONS, CANADIENS, KINGS));
    assert.deepEqual(out.map(({ done, status }) => [done, status]), Array(18).fill(['ran take', 'final']));
    assert.deepEqual(bench.requests, ['nba', 'nhl', 'nba', 'nhl', 'nba']);
  }));

test('every open game: a game on a later page of its listing is one of them', () =>
  onBench(async (bench) => {
    bench.board = { nba: [pageWith(KINGS, false), pageWith(PISTONS, true)], nhl: boardOf(THREE_GAMES).nhl };
    assert.equal((await bench.pass(EVERY)).code, 0);
    assert.deepEqual(asked(bench), betsOf(PISTONS, CANADIENS, KINGS));
  }));

test('each game from its own read: a line that moves while the first game is placed is the one that the second is asked at', () =>
  onBench(async (bench) => {
    const starts = { [PISTONS]: NOW + HOUR, [KINGS]: NOW + 2 * HOUR };
    bench.board = boardOf(starts);
    bench.answers({ ...FILLED, holds: true });
    const pass = bench.pass(EVERY);
    await until('the first run', () => bench.calls().length === 1);
    bench.board = boardOf(starts, withSpreadAt(-35));
    bench.answers(FILLED);
    bench.release();
    assert.equal((await pass).code, 0);
    const kingsAtTheNewLine = [
      'baseline-home spread home -35',
      'baseline-away spread away -35',
      'baseline-favorite spread home -35',
      'baseline-underdog spread away -35',
      'baseline-over total over 2345',
      'baseline-under total under 2345',
    ];
    assert.deepEqual(asked(bench), [...betsOf(PISTONS), ...kingsAtTheNewLine.map((bet) => `${KINGS} ${bet}`)]);
  }));

const AT_ITS_TURN: Record<string, { board: Record<League, PageAnswer[]>; err: string[] }> = {
  'the board no longer lists it': {
    board: boardOf({ [PISTONS]: NOW + HOUR, [CANADIENS]: NOW + 3 * HOUR }),
    err: ['game "766": The board was not read: the nba listing gives it no more. No free pick was decided.'],
  },
  'its start has been put before now': {
    board: boardOf({ [PISTONS]: NOW + HOUR, [KINGS]: NOW, [CANADIENS]: NOW + 3 * HOUR }),
    err: [],
  },
  'its listing is not shown': {
    board: { ...boardOf({ [CANADIENS]: NOW + 3 * HOUR }), nba: [{ status: 200, body: { shown: false, why: 'node-failed' } }] },
    err: ['game "766": The board was not read: an answer was not shown (node-failed). No free pick was decided.'],
  },
};

for (const [name, { board, err }] of Object.entries(AT_ITS_TURN)) {
  test(`each game from its own read: when at its turn ${name}, it is not asked, and the next one is`, () =>
    onBench(async (bench) => {
      bench.board = boardOf({ [PISTONS]: NOW + HOUR, [KINGS]: NOW + 2 * HOUR, [CANADIENS]: NOW + 3 * HOUR });
      bench.answers({ ...FILLED, holds: true });
      const pass = bench.pass(EVERY);
      await until('the first run', () => bench.calls().length === 1);
      bench.board = board;
      bench.answers(FILLED);
      bench.release();
      const end = await pass;
      assert.deepEqual([end.code, end.err, asked(bench)], [0, err, betsOf(PISTONS, CANADIENS)]);
    }));
}

test('every open game: each game is asked what the pass for that game alone asks, and its files are the same', () =>
  onBench((every) =>
    onBench(async (alone) => {
      for (const bench of [every, alone]) bench.board = boardOf(THREE_GAMES, changing(CANADIENS, withoutMarket('total')));
      await every.pass(EVERY);
      for (const game of [PISTONS, CANADIENS, KINGS]) await alone.pass(['--game', game]);
      const argvOf = (bench: Bench): string[][] => bench.calls().map(({ argv }) => argv.map((part) => part.replace(bench.home, 'home')));
      assert.deepEqual(argvOf(every), argvOf(alone));
      const kept = (bench: Bench): unknown => JSON.parse(JSON.stringify(filesOf(bench)).replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'a time'));
      assert.deepEqual(kept(every), kept(alone));
    }),
  ));

test('a final pick is not asked again: the same pass a second time runs nothing', () =>
  onBench(async (bench) => {
    bench.board = boardOf(THREE_GAMES);
    bench.answers(FILLED);
    await bench.pass(EVERY);
    assert.equal(bench.calls().length, 18);
    assert.equal((await bench.pass(EVERY)).code, 0);
    assert.equal(bench.calls().length, 18);
  }));

test('a final pick is not asked again: beside one, the five that are free are asked', () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: NOW + HOUR });
    bench.answers(FILLED, NO_QUOTE);
    await bench.pass(EVERY);
    await bench.pass(EVERY);
    assert.deepEqual(asked(bench), [...betsOf(PISTONS), ...betsOf(PISTONS).slice(1)]);
  }));

test('a started game is not asked: not at the second of its start, and not after it', () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: NOW - HOUR, [CANADIENS]: NOW, [KINGS]: NOW + 1 });
    const { code, err } = await bench.pass(EVERY);
    assert.deepEqual([code, err, asked(bench)], [0, [], betsOf(KINGS)]);
  }));

test('a started game is not asked: nothing holds a bet back in the second before the start', () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: NOW });
    bench.clock = () => CAPTURED_AT_MS - 1;
    await bench.pass(EVERY);
    assert.deepEqual(asked(bench), betsOf(PISTONS));
  }));

test('a started game is not asked: a start that passes between two picks ends the runs for that game', () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: NOW + HOUR, [CANADIENS]: NOW + 2 * HOUR });
    bench.clock = () => CAPTURED_AT_MS + (bench.calls().length < 2 ? 0 : HOUR * 1000);
    const { code, err } = await bench.pass(EVERY);
    assert.deepEqual([code, err, asked(bench)], [0, [], [...betsOf(PISTONS).slice(0, 2), ...betsOf(CANADIENS)]]);
  }));

test('a started game is not asked: not for a pick that is fixed, and lines that the rules refuse are not said', () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: NOW + HOUR });
    bench.answers(NOT_JSON);
    await bench.pass(EVERY);
    assert.deepEqual([...new Set(statuses(bench))], ['fixed']);
    bench.board = boardOf({ [PISTONS]: NOW + HOUR }, ({ markets }) => {
      assert.ok(markets.shown);
      for (const line of markets.value.markets) line.lineTicks = 0;
    });
    bench.clock = () => CAPTURED_AT_MS + HOUR * 1000;
    assert.deepEqual(await bench.pass(EVERY), { code: 0, out: [], err: [] });
    assert.equal(bench.calls().length, 6);
  }));

const BAD_ENTRIES: Record<string, { change: (game: ListedGame) => void; line: RegExp }> = {
  'its markets are missing': {
    change: (game) => Reflect.deleteProperty(game, 'markets'),
    line: /^game "769": The board was not read: its entry has another form \(markets: .*No free pick was decided\.$/,
  },
  'its start is no number': {
    change: (game) => (game.start = 'soon'),
    line: /^game "769" on the nba listing: its entry has another form \(start: /,
  },
  'its start is missing': {
    change: (game) => delete game.start,
    line: /^game "769" on the nba listing: its entry has another form \(start: /,
  },
  'its number is missing': {
    change: (game) => Reflect.deleteProperty(game, 'gameId'),
    line: /^a game with no number on the nba listing: its entry has another form \(gameId: /,
  },
  'its number is a path': {
    change: (game) => (game.gameId = '../../769'),
    line: /^game "\.\.\/\.\.\/769": no pick can be named by its number$/,
  },
  'its number is an option': {
    change: (game) => (game.gameId = '--init\n7'),
    line: /^game "--init\\n7": no pick can be named by its number$/,
  },
  'its league is another than the one that was asked': {
    change: (game) => (game.league = 'nhl'),
    line: /^game "769" on the nba listing: its listing gives the game with the league "nhl"$/,
  },
  "a line of it was read at a block of another form than the chain's": {
    change: ({ markets }) => {
      assert.ok(markets.shown);
      const [line] = markets.value.markets;
      assert.ok(line?.page.shown);
      line.page.value.block.hash = '0x1';
    },
    line: /^game "769": The board was not read: its entry has another form \(markets.*\)\. No free pick was decided\.$/,
  },
  'its lines are ones that the rules refuse': {
    change: ({ markets }) => {
      assert.ok(markets.shown);
      for (const line of markets.value.markets) if (line.market === 'total') line.lineTicks = 0;
    },
    line: /^game "769": The board was not read: the rules refused its lines \(total_not_positive.*No free pick was decided\.$/,
  },
};

for (const [name, { change, line }] of Object.entries(BAD_ENTRIES)) {
  test(`one game does not stop the next: the first game cannot be read, ${name}`, () =>
    onBench(async (bench) => {
      bench.board = boardOf(THREE_GAMES, changing(PISTONS, change));
      bench.answers(FILLED);
      const { code, out, err } = await bench.pass(EVERY);
      assert.deepEqual([code, asked(bench), out.length, err.length], [0, betsOf(CANADIENS, KINGS), 12, 1]);
      assert.match(err[0] ?? '', line);
      assert.equal(statuses(bench).length, 12);
    }));
}

const BAD_RUNS: Record<string, { answer: StandInAnswer; status: string; reason: string | null; refusal?: string }> = {
  'a line that cannot be read': { answer: NOT_JSON, status: 'fixed', reason: 'its line cannot be read' },
  'an exit code of its own': { answer: { ...FILLED, code: 7 }, status: 'fixed', reason: 'its exit code does not fit its state' },
  'a refusal': { answer: NO_KEYSTORE, status: 'free', reason: null, refusal: 'KEYSTORE' },
};

for (const [name, { answer, status, reason, refusal }] of Object.entries(BAD_RUNS)) {
  test(`one game does not stop the next: take ends for one entrant of the first game with ${name}`, () =>
    onBench(async (bench) => {
      bench.board = boardOf(THREE_GAMES);
      bench.answers(answer, FILLED);
      const { code, out, err } = await bench.pass(EVERY);
      assert.deepEqual([code, err, asked(bench)], [0, [], betsOf(PISTONS, CANADIENS, KINGS)]);
      const [failed, ...placed] = out;
      const result = failed?.result as { refusal?: string } | null | undefined;
      assert.deepEqual(
        [failed?.pick, failed?.status, failed?.reason, refusal === undefined ? undefined : result?.refusal],
        ['baseline-home.769.spread', status, reason, refusal],
      );
      assert.deepEqual(placed.map((line) => line.status), Array(17).fill('final'));
    }));
}

test("one game does not stop the next: a pick's file that cannot be written ends that pick alone", () =>
  onBench(async (bench) => {
    bench.board = boardOf(THREE_GAMES);
    bench.answers(FILLED);
    mkdirSync(join(bench.picks, 'baseline-home.769.spread.json.new'));
    const { code, out, err } = await bench.pass(EVERY);
    assert.deepEqual([code, out.length, asked(bench)], [0, 17, betsOf(PISTONS, CANADIENS, KINGS).slice(1)]);
    assert.deepEqual(err, ['baseline-home.769.spread: its file could not be written, so take was not started']);
  }));

test("one game does not stop the next: a pick's file that cannot be read is said, and never run or changed", () =>
  onBench(async (bench) => {
    bench.board = boardOf(THREE_GAMES);
    bench.answers(FILLED);
    const path = join(bench.picks, 'baseline-home.769.spread.json');
    writeFileSync(path, 'half a fi');
    const { code, out, err } = await bench.pass(EVERY);
    assert.deepEqual([code, err, asked(bench)], [0, [], betsOf(PISTONS, CANADIENS, KINGS).slice(1)]);
    assert.deepEqual([out[0]?.pick, out[0]?.done, out[0]?.reason], ['baseline-home.769.spread', 'for a person', 'its file cannot be read']);
    assert.equal(readFileSync(path, 'utf8'), 'half a fi');
  }));

test('one game does not stop the next: a listing that is not read holds up no game of the other', () =>
  onBench(async (bench) => {
    bench.board = { ...boardOf(THREE_GAMES), nba: [{ status: 500, body: {} }] };
    const { code, err } = await bench.pass(EVERY);
    assert.deepEqual([code, err.length, asked(bench)], [0, 1, betsOf(CANADIENS)]);
    assert.match(err[0] ?? '', /^the nba listing: a page failed \(/);
  }));

test('one game does not stop the next: a listing that is cut off half-way gives the games that it has', () =>
  onBench(async (bench) => {
    const board = boardOf(THREE_GAMES);
    bench.board = { ...board, nba: [pageWith(KINGS, false), { status: 200, body: '{"shown":true,"val' }] };
    const { code, err } = await bench.pass(EVERY);
    assert.deepEqual([code, err, asked(bench)], [0, ['the nba listing: a page failed (its answer has another form)'], betsOf(CANADIENS, KINGS)]);
  }));

test('a pass that could not run at all ends with 1: there is no board', () =>
  onBench(async (bench) => {
    bench.board = { nba: [{ status: 500, body: {} }], nhl: [{ status: 200, body: { shown: false, why: 'node-failed' } }] };
    const { code, out, err } = await bench.pass(EVERY);
    assert.deepEqual([code, out, err.length, bench.calls(), readdirSync(bench.picks)], [1, [], 1, [], []]);
    assert.match(err[0] ?? '', /^The board was not read: the nba listing: .*; the nhl listing: .*node-failed.*\. Nothing was run\.$/);
  }));

for (const name of ['OSPEX_AGENTS_HOME', 'OSPEX_TAKE_MAIN', 'POLYGON_RPC_URL', 'OSPEX_COURIER_URL']) {
  test(`a pass that could not run at all ends with 1: ${name} is not set`, () =>
    onBench(async (bench) => {
      bench.environment = { ...ENDPOINTS, [name]: undefined };
      const { code, out, err } = await bench.pass(EVERY);
      assert.deepEqual([code, out, err.length, bench.requests, bench.calls()], [1, [], 1, [], []]);
      assert.match(err[0] ?? '', new RegExp(`\\b${name}\\b.* Nothing was run\\.$`));
    }));
}

test('it tells nobody: a pass asks the board for its listings and nothing else, whatever fails', (t) =>
  onBench(async (bench) => {
    const fetched: string[] = [];
    const { fetch } = globalThis;
    t.mock.method(globalThis, 'fetch', (...given: Parameters<typeof fetch>) => {
      fetched.push(String(given[0]));
      return fetch(...given);
    });
    bench.board = boardOf(THREE_GAMES, changing(KINGS, (game) => (game.start = 'soon')));
    bench.answers(NO_KEYSTORE, NOT_JSON, FILLED);
    assert.equal((await bench.pass(EVERY)).err.length, 1);
    const board = `${bench.settings().OSPEX_API_URL}/v1/markets?sport=`;
    assert.deepEqual(new Set(fetched), new Set([`${board}nba`, `${board}nhl`]));
    assert.deepEqual(new Set(bench.calls().map(({ argv }) => argv[0])), new Set(['take']));
  }));

test('its arguments: every open game goes with no game, no entrant and no value', () =>
  onBench(async (bench) => {
    for (const more of [['--game', PISTONS], ['--entrant', 'baseline-home'], ['nba']]) {
      const { code, err } = await bench.pass([...EVERY, ...more]);
      assert.equal(code, 1);
      assert.match(err.join('\n'), /^usage: [^]*Nothing was run\.$/);
    }
    assert.equal((await bench.pass(['--every-open-game=yes'])).code, 1);
    assert.deepEqual([bench.requests, bench.calls()], [[], []]);
  }));

test('market by market: with the spread quoted and the total not, four are placed, and the next pass places the two', () =>
  onBench(async (bench) => {
    const starts = { [PISTONS]: NOW + HOUR };
    bench.answers(FILLED);
    bench.board = boardOf(starts, withoutMarket('total'));
    const first = await bench.pass(EVERY);
    assert.deepEqual([first.code, first.err, asked(bench)], [0, [], betsOf(PISTONS).slice(0, 4)]);
    const noBet = ['no bet', 'no line is priced whole on both sides'];
    assert.deepEqual(first.out.map(({ done, reason }) => [done, reason]), [...Array(4).fill(['ran take', null]), noBet, noBet]);
    assert.deepEqual([bench.pick('baseline-over.769.total').status, bench.pick('baseline-under.769.total').status], ['free', 'free']);
    assert.deepEqual(await bench.pass(EVERY), { code: 0, out: [], err: [] });

    bench.board = boardOf(starts);
    const second = await bench.pass(EVERY);
    assert.deepEqual([second.code, second.out.length, second.err], [0, 2, []]);
    assert.deepEqual(asked(bench), betsOf(PISTONS));
  }));

test('market by market: a market for which take finds no quote stays free, is said once, and is asked at each next pass', () =>
  onBench(async (bench) => {
    const totals = (status: string): string[][] => [['baseline-over.769.total', status], ['baseline-under.769.total', status]];
    bench.board = boardOf({ [PISTONS]: NOW + HOUR });
    bench.answers(FILLED, FILLED, FILLED, FILLED, NO_QUOTE);
    const first = await bench.pass(EVERY);
    assert.deepEqual([first.out.length, first.err], [6, []]);
    assert.deepEqual(first.out.slice(4).map(({ pick, status }) => [pick, status]), totals('free'));
    bench.answers(NO_QUOTE);
    assert.deepEqual(await bench.pass(EVERY), { code: 0, out: [], err: [] });
    bench.answers(FILLED);
    const third = await bench.pass(EVERY);
    assert.deepEqual(third.out.map(({ pick, status }) => [pick, status]), totals('final'));
    assert.deepEqual(asked(bench), [...betsOf(PISTONS), ...betsOf(PISTONS).slice(4), ...betsOf(PISTONS).slice(4)]);
  }));

const BUSY = 'Another pass is running under this OSPEX_AGENTS_HOME. Nothing was run.';

test('not two at once: a pass that finds another running ends at once with its one line and runs nothing', () =>
  onBench(async (bench) => {
    bench.board = boardOf(THREE_GAMES);
    bench.answers({ ...FILLED, holds: true });
    const first = bench.pass(EVERY);
    await until('the first run', () => bench.calls().length === 1);
    bench.answers(FILLED);
    const requests = bench.requests.length;
    for (const argv of [EVERY, ['--game', KINGS]]) assert.deepEqual(await bench.pass(argv), { code: 1, out: [], err: [BUSY] });
    assert.deepEqual([bench.calls().length, bench.requests.length], [1, requests]);
    bench.release();
    assert.equal((await first).code, 0);
    assert.equal(bench.calls().length, 18);
  }));

test('not two at once: nor beside a pass for one game', () =>
  onBench(async (bench) => {
    bench.board = boardOf(THREE_GAMES);
    bench.answers({ ...FILLED, holds: true });
    const first = bench.pass(['--game', PISTONS]);
    await until('the first run', () => bench.calls().length === 1);
    bench.answers(FILLED);
    assert.deepEqual(await bench.pass(EVERY), { code: 1, out: [], err: [BUSY] });
    assert.equal(bench.calls().length, 1);
    bench.release();
    await first;
  }));

test("not two at once: the system's own lock holds between two commands", linuxOnly, () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: Math.floor(Date.now() / 1000) + HOUR });
    bench.answers({ ...FILLED, holds: true });
    const first = ended(bench.command(EVERY));
    await until('the first run', () => bench.calls().length === 1);
    bench.answers(FILLED);
    assert.deepEqual(await ended(bench.command(EVERY)), { code: 1, out: '', err: `${BUSY}\n` });
    assert.equal(bench.calls().length, 1);
    bench.release();
    const { code, out, err } = await first;
    assert.deepEqual([code, out.trimEnd().split('\n').length, err], [0, 6, '']);
  }));

test("a started game is not asked: the command goes by the system's own clock", linuxOnly, () =>
  onBench(async (bench) => {
    const now = Math.floor(Date.now() / 1000);
    bench.board = boardOf({ [PISTONS]: now, [KINGS]: now + HOUR });
    const { code } = await ended(bench.command(EVERY));
    assert.deepEqual([code, asked(bench)], [0, betsOf(KINGS)]);
  }));

test('a pass that was cut off: killed between two runs of take, the next one asks what is not final, and nothing twice', () =>
  onBench(async (bench) => {
    bench.board = boardOf(THREE_GAMES);
    bench.answers(FILLED);
    bench.environment = { ...ENDPOINTS, PICKS_KILLED_AFTER: '8' };
    assert.notEqual((await ended(bench.passInItsOwnProcess(EVERY))).code, 0);
    unlinkSync(join(bench.picks, 'pass.lock.held'));
    assert.deepEqual(asked(bench), betsOf(PISTONS, CANADIENS, KINGS).slice(0, 8));

    bench.environment = ENDPOINTS;
    const { code, out } = await bench.pass(EVERY);
    assert.deepEqual([code, out.length, asked(bench)], [0, 10, betsOf(PISTONS, CANADIENS, KINGS)]);
  }));

test("a pass that was cut off: the system's own lock goes with it, and the next command asks no final pick", linuxOnly, () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: Math.floor(Date.now() / 1000) + HOUR });
    bench.answers(FILLED, FILLED, { ...FILLED, holds: true });
    const killed = bench.command(EVERY);
    const end = ended(killed);
    await until('the third run', () => bench.calls().length === 3);
    killed.kill('SIGKILL');
    bench.release();
    await end;
    bench.answers(FILLED);
    const { code, err } = await ended(bench.command(EVERY));
    assert.deepEqual([code, err], [0, '']);
    assert.deepEqual(asked(bench), [...betsOf(PISTONS).slice(0, 3), ...betsOf(PISTONS).slice(2)]);
  }));

test('a pass that was cut off: killed while take runs, the next one asks that pick the same again, and no final one', () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: NOW + HOUR });
    bench.answers(FILLED, { ...FILLED, holds: true });
    const killed = bench.passInItsOwnProcess(EVERY);
    const end = ended(killed);
    await until('the second run', () => bench.calls().length === 2);
    killed.kill('SIGKILL');
    bench.release();
    await end;
    unlinkSync(join(bench.picks, 'pass.lock.held'));
    assert.deepEqual(statuses(bench).sort(), ['final', 'fixed']);

    bench.board = boardOf({ [PISTONS]: NOW + HOUR }, withSpreadAt(35));
    bench.answers(FILLED);
    await bench.pass(EVERY);
    assert.deepEqual(asked(bench).slice(0, 3), [...betsOf(PISTONS).slice(0, 2), ...betsOf(PISTONS).slice(1, 2)]);
    assert.deepEqual([bench.calls().length, new Set(statuses(bench))], [7, new Set(['final'])]);
  }));

test('nothing to do, nothing printed: a pass in which every pick is final writes nothing at all', () =>
  onBench(async (bench) => {
    bench.board = boardOf(THREE_GAMES);
    bench.answers(FILLED);
    assert.equal((await bench.pass(EVERY)).out.length, 18);
    const before = filesOf(bench);
    assert.deepEqual(await bench.pass(EVERY), { code: 0, out: [], err: [] });
    assert.deepEqual(filesOf(bench), before);
  }));

test('nothing to do, nothing printed: nor does a pass on a board with no open game', () =>
  onBench(async (bench) => {
    bench.board = boardOf({});
    assert.deepEqual(await bench.pass(EVERY), { code: 0, out: [], err: [] });
    assert.deepEqual(readdirSync(bench.picks).filter((name) => !name.startsWith('pass.lock')), []);
  }));

test('a pass that was cut off: the pick that it left fixed is said, though take then ends as it did before', () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: NOW + HOUR });
    bench.answers(NO_QUOTE);
    assert.equal((await bench.pass(EVERY)).out.length, 6);
    bench.answers({ ...NO_QUOTE, holds: true });
    const killed = bench.passInItsOwnProcess(EVERY);
    const end = ended(killed);
    await until('the seventh run', () => bench.calls().length === 7);
    killed.kill('SIGKILL');
    bench.release();
    await end;
    unlinkSync(join(bench.picks, 'pass.lock.held'));

    bench.answers(NO_QUOTE);
    const { out } = await bench.pass(EVERY);
    assert.deepEqual(out.map(({ pick, status }) => [pick, status]), [['baseline-home.769.spread', 'fixed']]);
    assert.deepEqual(await bench.pass(EVERY), { code: 0, out: [], err: [] });
  }));

const NOT_KNOWN: StandInAnswer = { result: { state: 'not known' } };
const NOT_FILLED: StandInAnswer = { result: { state: 'not filled' } };

for (const [name, first, firstSaid] of [
  ['not known', NOT_KNOWN, { done: 'ran take', reason: null, status: 'fixed', state: 'not known' }],
  ['an answer that cannot be used', NOT_JSON, { done: 'ran take', reason: 'its line cannot be read', status: 'fixed', state: undefined }],
] as const) {
  test(`nothing new, nothing printed: a fixed pick that goes from ${name} to not filled is said once more, and not again`, () =>
    onBench(async (bench) => {
      const saidAfter = async (answer: StandInAnswer): Promise<unknown[]> => {
        bench.answers(answer);
        const { code, out, err } = await bench.pass(EVERY);
        assert.deepEqual([code, err], [0, []]);
        return out.map(({ done, reason, status, result }) => ({ done, reason, status, state: (result as { state: string } | null)?.state }));
      };
      bench.board = boardOf({ [PISTONS]: NOW + HOUR });
      const notFilled = { done: 'ran take', reason: null, status: 'fixed', state: 'not filled' };
      assert.deepEqual(await saidAfter(first), Array(6).fill(firstSaid));
      assert.deepEqual(await saidAfter(first), []);
      assert.deepEqual(await saidAfter(NOT_FILLED), Array(6).fill(notFilled));
      assert.deepEqual(await saidAfter(NOT_FILLED), []);
      assert.equal(bench.calls().length, 24);
    }));
}

test('nothing new, nothing printed: a failure that lasts is said once, and so are its end and its return', () =>
  onBench(async (bench) => {
    const whole = boardOf(THREE_GAMES);
    const spoilt = boardOf(THREE_GAMES, changing(KINGS, (game) => (game.start = 'soon')));
    const saidBy = async (board: Record<League, PageAnswer[]>, answer: StandInAnswer): Promise<number[]> => {
      bench.board = board;
      bench.answers(answer);
      const { code, out, err } = await bench.pass(EVERY);
      assert.equal(code, 0);
      return [out.length, err.length];
    };
    assert.deepEqual(await saidBy(spoilt, NO_KEYSTORE), [12, 1]);
    assert.deepEqual(await saidBy(spoilt, NO_KEYSTORE), [0, 0]);
    assert.deepEqual(await saidBy(whole, NO_QUOTE), [18, 0]);
    assert.deepEqual(await saidBy(whole, NO_QUOTE), [0, 0]);
    assert.deepEqual(await saidBy(spoilt, NO_KEYSTORE), [12, 1]);
    assert.deepEqual(await saidBy(spoilt, FILLED), [12, 0]);
  }));

test('nothing new, nothing printed: when what failed cannot be kept, the pass says so and still ends with 0', () =>
  onBench(async (bench) => {
    bench.board = boardOf({ [PISTONS]: NOW + HOUR }, (game) => (game.start = 'soon'));
    const inTheWay = join(bench.picks, 'pass.failures.new');
    mkdirSync(inTheWay);
    const { code, err } = await bench.pass(EVERY);
    assert.deepEqual([code, err.length], [0, 2]);
    assert.match(err[1] ?? '', /^What failed could not be kept, so the next pass says it again: /);
    assert.equal(err.join('\n').includes(bench.home), false);
    rmdirSync(inTheWay);
    assert.equal((await bench.pass(EVERY)).err.length, 1);
    assert.equal((await bench.pass(EVERY)).err.length, 0);
  }));

test('no value printed: a line that would hold a setting has its name in the place of its value', () =>
  onBench(async (bench) => {
    const values = Object.values(bench.settings()).filter((value) => value !== undefined);
    assert.equal(values.length, 5);
    const naming = { result: { state: 'refused', refusal: 'KEYSTORE', note: values }, words: values.join(' ') };
    bench.board = {
      nba: boardOf(THREE_GAMES, changing(KINGS, (game) => (game.league = values.join(' ')))).nba,
      nhl: [{ status: 500, body: {} }],
    };
    bench.answers(naming);
    mkdirSync(join(bench.picks, 'pass.failures.new'));
    const placing = await bench.pass(EVERY);
    assert.deepEqual([placing.code, placing.out.length, placing.err.length], [0, 6, 3]);
    bench.clock = () => assert.fail(values.join(' '));
    const broken = await bench.pass(EVERY);
    assert.deepEqual([broken.code, broken.out.length, broken.err.length], [1, 0, 3]);
    bench.board = { nba: [{ status: 500, body: {} }], nhl: [{ status: 500, body: {} }] };
    const without = await bench.pass(EVERY);
    assert.deepEqual([without.code, without.out.length, without.err.length], [1, 0, 1]);

    const said = [placing, broken, without].flatMap(({ out, err }) => [...out.map((line) => JSON.stringify(line)), ...err]).join('\n');
    for (const value of values) {
      for (const text of [value, JSON.stringify(value).slice(1, -1)]) assert.equal(said.includes(text), false, text);
    }
    for (const name of ['OSPEX_AGENTS_HOME', 'OSPEX_TAKE_MAIN', 'OSPEX_API_URL']) assert.ok(said.includes(`[${name}]`), name);
  }));

const OPERATIONS = fileURLToPath(new URL('../operations/', import.meta.url));
const UNITS = ['picks.service', 'picks.timer'].map((name) => join(OPERATIONS, name));
const settingsOf = (path: string): string[] =>
  readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => /^[^#]*=/.test(line) && !line.startsWith('Description='));

test('the timer: its two files start one pass every minute, and name each setting by its name alone', () => {
  const [service = '', timer = ''] = UNITS;
  assert.deepEqual(settingsOf(service), [
    'Type=oneshot',
    'PassEnvironment=OSPEX_NODEJS_HOME OSPEX_AGENTS_HOME OSPEX_API_URL',
    startLine('src/picksMain.ts --every-open-game'),
  ]);
  assert.deepEqual(settingsOf(timer), ['OnCalendar=minutely', 'AccuracySec=1s', 'WantedBy=timers.target']);
});

const hasVerifier = spawnSync('systemd-analyze', ['--version']).status === 0;

test('the timer: systemd reads its two files with no complaint', { skip: hasVerifier ? false : 'this system has no systemd-analyze' }, () =>
  onBench(async (bench) => {
    const complaints = (units: string[]): string[] => {
      const { stdout, stderr } = spawnSync('systemd-analyze', ['verify', ...units], { encoding: 'utf8' });
      return `${stdout}${stderr}`.split('\n').filter((line) => line.includes('picks.'));
    };
    const written = (change: (text: string) => string): string[] =>
      UNITS.map((path) => {
        const copy = join(bench.root, basename(path));
        writeFileSync(copy, change(readFileSync(path, 'utf8')));
        return copy;
      });
    assert.deepEqual(complaints(written((text) => text)), []);
    assert.notDeepEqual(complaints(written((text) => text.replace('Type=oneshot', 'Type=once').replace('=minutely', '=sometimes'))), []);
  }));
