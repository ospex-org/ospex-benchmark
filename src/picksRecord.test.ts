import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { BoardGame } from './publicBoard.js';
import { Bench, changed, gameOf, page, type Listing, type PageAnswer, type StandInAnswer } from './testFixtures/picksBench.js';

const SPREAD_GAME = '769';
const MONEYLINE_GAME = '778';
const FAVORITE = ['--game', SPREAD_GAME, '--entrant', 'baseline-favorite'];
const FAVORITE_PICK = `baseline-favorite.${SPREAD_GAME}.spread`;

const orderOf = (pair: string): { hash: string; oddsTick: number } => ({ hash: `0x${pair.repeat(32)}`, oddsTick: 200 });
const NOT_KNOWN = { state: 'not known', refusal: 'DEADLINE' };

const COMPARED = ['problem', 'state', 'refusal', 'orderHash'] as const;

/** Two endings of runs that ask the same, which differ in one of the four things compared. */
interface Apart {
  name: string;
  differs: (typeof COMPARED)[number];
  answers: [StandInAnswer, StandInAnswer];
  kept: [string, string];
}

const ONE_THING_APART: Apart[] = [
  {
    name: "the order's hash",
    differs: 'orderHash',
    answers: [{ result: { ...NOT_KNOWN, order: orderOf('ab') } }, { result: { ...NOT_KNOWN, order: orderOf('cd') } }],
    kept: [orderOf('ab').hash, orderOf('cd').hash],
  },
  {
    name: 'the refusal',
    differs: 'refusal',
    answers: [{ result: NOT_KNOWN }, { result: { ...NOT_KNOWN, refusal: 'STATE_FOLDER' } }],
    kept: ['DEADLINE', 'STATE_FOLDER'],
  },
  {
    name: 'the reason that an answer cannot be used',
    differs: 'problem',
    answers: [{ result: { state: 'filled', decision: 'baseline-home.1.total' }, code: 1 }, { result: { state: 'filled' }, code: 1 }],
    kept: ['its line names another decision', 'its exit code does not fit its state'],
  },
  {
    name: 'the state',
    differs: 'state',
    answers: [{ result: { state: 'not known' } }, { result: { state: 'not filled' } }],
    kept: ['not known', 'not filled'],
  },
];

for (const { name, differs, answers, kept } of ONE_THING_APART) {
  test(`never once a pass, and never one ending for two: endings that differ in ${name} alone are two`, () =>
    Bench.use(async (bench) => {
      bench.answers(...answers);
      for (const _ of ['the first', 'the other', 'the other again']) await bench.pass(FAVORITE);
      const [asked, ...more] = bench.pick(FAVORITE_PICK).asked;
      const endings = asked?.endings ?? [];
      assert.deepEqual(endings.map((ending) => ending[differs]), kept);
      for (const same of COMPARED.filter((key) => key !== differs)) assert.equal(endings[0]?.[same], endings[1]?.[same], same);
      assert.deepEqual([more, bench.calls().length], [[], 3]);
    }));
}

test('never once a pass: endings that differ in the times inside the line alone are one', () =>
  Bench.use(async (bench) => {
    const times = [{ asked: '2027-01-01T00:00:00.000Z' }, { asked: '2027-01-02T00:00:00.000Z' }];
    bench.answers(...times.map((time) => ({ result: { ...NOT_KNOWN, times: time } })));
    const reports = [...(await bench.pass(FAVORITE)).out, ...(await bench.pass(FAVORITE)).out];
    assert.deepEqual(reports.map(({ result }) => (result as { times: unknown }).times), times);
    assert.equal(bench.pick(FAVORITE_PICK).asked[0]?.endings.length, 1);
  }));

function lineOf(game: BoardGame, market: string): { lineTicks: number; sides: Record<string, unknown> } {
  const line = game.markets.shown ? game.markets.value.markets.find((each) => each.market === market) : undefined;
  assert.ok(line);
  return line;
}

const LATER_BLOCK = { number: '1', hash: `0x${'ef'.repeat(32)}`, time: '1' };

/** Two boards on which the rules answer one entrant with bets that differ in one thing, and what each board shows of it. */
interface Moved {
  name: string;
  entrant: string;
  league: 'nba' | 'nhl';
  game: string;
  market: string;
  move: (game: BoardGame) => void;
  asked: [string, number][];
  prices: { home: string; away: string }[];
}

const MOVED: Moved[] = [
  {
    name: 'its side',
    entrant: 'baseline-favorite',
    league: 'nhl',
    game: MONEYLINE_GAME,
    market: 'moneyline',
    move: (game) => {
      const { sides } = lineOf(game, 'moneyline');
      [sides.home, sides.away] = [sides.away, sides.home];
    },
    asked: [['away', 0], ['home', 0]],
    prices: [{ home: '2.09', away: '1.84' }, { home: '1.84', away: '2.09' }],
  },
  {
    name: 'its line',
    entrant: 'baseline-home',
    league: 'nba',
    game: SPREAD_GAME,
    market: 'spread',
    move: (game) => {
      lineOf(game, 'spread').lineTicks = -35;
    },
    asked: [['home', -20], ['home', -35]],
    prices: [{ home: '1.95', away: '1.98' }, { home: '1.95', away: '1.98' }],
  },
];

for (const { name, entrant, league, game, market, move, asked, prices } of MOVED) {
  test(`never once a pass, and never one ask for two: an ask that differs from the last in ${name} alone is kept with its own board`, () =>
    Bench.use(async (bench) => {
      const argv = ['--game', game, '--entrant', entrant];
      const captured: Listing = changed(league, () => undefined);
      await bench.pass(argv);
      bench.board[league][0] = page(
        changed(league, (listing) => {
          listing.block = LATER_BLOCK;
          move(gameOf(listing, game));
        }),
      );
      for (const _ of ['the board moved', 'the same board again']) await bench.pass(argv);
      const kept = bench.pick(`${entrant}.${game}.${market}`).asked;
      assert.deepEqual(kept.map(({ side, lineTicks }) => [side, lineTicks]), asked);
      assert.deepEqual(kept.map(({ board }) => board.block), [captured.block, LATER_BLOCK]);
      assert.deepEqual(kept.map(({ board }) => board.line.lineTicks), asked.map(([, lineTicks]) => lineTicks));
      assert.deepEqual(
        kept.map(({ board: { line } }) => ({ home: line.prices.home?.priceDecimal, away: line.prices.away?.priceDecimal })),
        prices,
      );
      assert.equal(bench.calls().length, 3);
    }));
}

const REPEATS = 10;
const NOT_KNOWN_EXIT = 2;

const lineAt = (day: number): string =>
  `{ "state": "not known", "refusal": "DEADLINE", "short": [], "decision": "${FAVORITE_PICK}", "account": null, "order": null, "times": { "day": ${day} } }`;

test("never once a pass: over ten runs that end the same, the first run's line stays as it came, and the last sight is the tenth's", () =>
  Bench.use(async (bench) => {
    const lines = Array.from({ length: REPEATS }, (_, day) => lineAt(day));
    bench.answers(...lines.map((text) => ({ text, code: NOT_KNOWN_EXIT })));
    const seen: { from: string; to: string }[] = [];
    const days: unknown[] = [];
    for (const _ of lines) {
      const from = new Date().toISOString();
      const { out } = await bench.pass(FAVORITE);
      seen.push({ from, to: new Date().toISOString() });
      days.push((out[0]?.result as { times: { day: number } }).times.day);
    }
    assert.deepEqual(days, lines.map((_, day) => day));
    const [ending, ...more] = bench.pick(FAVORITE_PICK).asked[0]?.endings ?? [];
    assert.ok(ending !== undefined && more.length === 0);
    assert.equal(ending.line, lines[0]);
    const [first, tenth] = [seen[0], seen.at(-1)];
    assert.ok(first !== undefined && first.from <= ending.firstSeen && ending.firstSeen <= first.to, ending.firstSeen);
    assert.ok(tenth !== undefined && tenth.from <= ending.lastSeen && ending.lastSeen <= tenth.to, ending.lastSeen);
  }));

const unshownBoard = (why: string): PageAnswer[] => [
  page(
    changed('nba', (listing) => {
      gameOf(listing, SPREAD_GAME).markets = { shown: false, why };
    }),
  ),
];

test("never once a pass: a second pass with the same reason for no bet does not write the pick's file, and a new reason does", () =>
  Bench.use(async (bench) => {
    const written = (): { ino: bigint; mtimeNs: bigint } => {
      const { ino, mtimeNs } = statSync(join(bench.picks, `${FAVORITE_PICK}.json`), { bigint: true });
      return { ino, mtimeNs };
    };
    bench.board.nba = unshownBoard('courier-busy');
    await bench.pass(FAVORITE);
    const first = written();
    const { out } = await bench.pass(FAVORITE);
    assert.deepEqual(written(), first);
    assert.deepEqual(out.map(({ done }) => done), ['no bet']);
    bench.board.nba = unshownBoard('courier-malformed');
    await bench.pass(FAVORITE);
    assert.notDeepEqual(written(), first);
    assert.equal(bench.pick(FAVORITE_PICK).noBet.length, 2);
  }));
