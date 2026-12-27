import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BASELINE_RULES_PARTICIPANTS } from './baselineRules.js';
import { kernelLock, type PassLock } from './picksMain.js';
import type { BoardGame } from './publicBoard.js';
import {
  Bench,
  capturedBoard,
  changed,
  ended,
  gameOf,
  lastPage,
  page,
  until,
  type Call,
  type League,
  type Listing,
  type PageAnswer,
  type StandInAnswer,
} from './testFixtures/picksBench.js';

const STARS_AT_CANADIENS = '778';
const BLAZERS_AT_PISTONS = '769';
const JAZZ_AT_KINGS = '766';
const NO_SUCH_GAME = '999999';
const ENTRANTS = [...BASELINE_RULES_PARTICIPANTS];
const OTHER_ORDER = { hash: `0x${'ab'.repeat(32)}`, oddsTick: 200 };

const linuxOnly = { skip: process.platform === 'linux' ? false : 'this system has no flock' };
const notOnLinux = { skip: process.platform === 'linux' ? 'this system has flock' : false };

const refused = (refusal: string): StandInAnswer => ({ result: { state: 'refused', refusal } });
const NO_QUOTE: StandInAnswer = { result: { state: 'no quote' } };
const FILLED: StandInAnswer = { result: { state: 'filled', order: OTHER_ORDER, filled: '10000' } };
const STARTED: StandInAnswer = { result: { state: 'started' } };

const FREEING: Record<string, StandInAnswer> = {
  'no quote': NO_QUOTE,
  'refused with SETTINGS': refused('SETTINGS'),
  'refused with KEYSTORE': refused('KEYSTORE'),
};

const NOT_AN_ENDING: Record<string, StandInAnswer> = {
  'a line that is not JSON': { text: 'something else', code: 0 },
  'no line at all': { text: '', code: 1 },
  'filled, with no word of an order': { result: { state: 'filled' }, without: 'order' },
  'filled, by the name of another decision': { result: { state: 'filled', decision: 'baseline-home.1.total' } },
  'filled, with the exit code of a refusal': { result: { state: 'filled' }, code: 1 },
  'no quote, with the exit code of a fill': { result: { state: 'no quote' }, code: 0 },
  'refused with WITHHELD': { result: { state: 'refused', refusal: 'WITHHELD', decision: null } },
  'refused with RECORD_NOT_SAVED': refused('RECORD_NOT_SAVED'),
};

const FIXING: Record<string, StandInAnswer> = {
  ...NOT_AN_ENDING,
  'no quote, with an order': { result: { state: 'no quote', order: OTHER_ORDER } },
  'refused, with an order': { result: { state: 'refused', refusal: 'KEYSTORE', order: OTHER_ORDER } },
  'refused with no name': { result: { state: 'refused', refusal: null } },
  'not known, with an order': { result: { state: 'not known', refusal: 'DEADLINE', order: OTHER_ORDER } },
  'not known, with no order': { result: { state: 'not known', refusal: 'STATE_FOLDER' } },
  'not filled': { result: { state: 'not filled', order: OTHER_ORDER } },
};

const flagOf = ({ argv }: Call, name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const askedOf = (call: Call): (string | undefined)[] => ['--side', '--line-ticks', '--decision'].map((name) => flagOf(call, name));

function marketsOf(game: BoardGame): Extract<BoardGame['markets'], { shown: true }>['value'] {
  assert.ok(game.markets.shown);
  return game.markets.value;
}

function lineOf(game: BoardGame, market: string): ReturnType<typeof marketsOf>['markets'][number] {
  const line = marketsOf(game).markets.find((each) => each.market === market);
  assert.ok(line);
  return line;
}

/** The captured board with one game changed. */
function boardWith(league: League, id: string, change: (game: BoardGame) => void): Record<League, PageAnswer[]> {
  const board = capturedBoard();
  board[league][0] = page(changed(league, (listing) => change(gameOf(listing, id))));
  return board;
}

const movedPistonsBoard = (): Record<League, PageAnswer[]> =>
  boardWith('nba', BLAZERS_AT_PISTONS, (game) => {
    lineOf(game, 'spread').lineTicks = 35;
  });

const FAVORITE = ['--game', BLAZERS_AT_PISTONS, '--entrant', 'baseline-favorite'];
const FAVORITE_PICK = `baseline-favorite.${BLAZERS_AT_PISTONS}.spread`;
const FIRST_ASKED = ['home', '-20', FAVORITE_PICK];
const ASKED_ONCE_MOVED = ['away', '35', FAVORITE_PICK];

function expectedArgv(home: string, entrant: string, game: string, market: string, side: string, line: string | null): string[] {
  const account = ['take', `ospex-${entrant}`, '--game', game, '--market', market, '--side', side];
  const bet = [...(line === null ? [] : ['--line-ticks', line]), '--stake', '0.01', '--decision', `${entrant}.${game}.${market}`];
  return [...account, ...bet, '--keystores', join(home, 'agents-keystores')];
}

const SIX_PICKS = [
  {
    name: 'an NHL game, whose side market is the moneyline',
    game: STARS_AT_CANADIENS,
    market: 'moneyline',
    sides: ['home', 'away', 'away', 'home'],
    line: null,
    total: '55',
    leagues: ['nba', 'nba', 'nhl'],
  },
  {
    name: 'an NBA game whose home team gives points',
    game: BLAZERS_AT_PISTONS,
    market: 'spread',
    sides: ['home', 'away', 'home', 'away'],
    line: '-20',
    total: '2180',
    leagues: ['nba'],
  },
  {
    name: 'an NBA game whose away team gives points',
    game: JAZZ_AT_KINGS,
    market: 'spread',
    sides: ['home', 'away', 'away', 'home'],
    line: '25',
    total: '2345',
    leagues: ['nba'],
  },
];

for (const { name, game, market, sides, line, total, leagues } of SIX_PICKS) {
  test(`one read, six answers: ${name}`, () =>
    Bench.use(async (bench) => {
      const { code, out } = await bench.pass(['--game', game]);
      assert.equal(code, 0);
      const expected = ENTRANTS.map((entrant, i) => {
        const side = sides[i];
        return side === undefined
          ? expectedArgv(bench.home, entrant, game, 'total', entrant === 'baseline-over' ? 'over' : 'under', total)
          : expectedArgv(bench.home, entrant, game, market, side, line);
      });
      const calls = bench.calls();
      assert.deepEqual(calls.map(({ argv }) => argv), expected);
      calls.forEach(({ env }, i) => {
        assert.equal(env.OSPEX_TAKE_PASSWORD_FILE, join(bench.home, 'secrets', `ospex-${ENTRANTS[i]}.password`));
        assert.equal(env.OSPEX_TAKE_STATE, join(bench.home, `take-ospex-${ENTRANTS[i]}`));
      });
      assert.deepEqual(bench.requests.map((request) => request.split(' ')[0]), leagues);
      assert.deepEqual(out.map((report) => [report.entrant, report.done, report.exitCode]), ENTRANTS.map((entrant) => [entrant, 'ran take', 1]));
      assert.deepEqual(out.map((report) => (report.result as { decision: string }).decision), calls.map((call) => flagOf(call, '--decision')));
    }));
}

test('one read, six answers: two teams at one price make the home team the favorite, and the first price is the one that counts', () =>
  Bench.use(async (bench) => {
    bench.board = boardWith('nhl', STARS_AT_CANADIENS, (game) => {
      const { sides } = lineOf(game, 'moneyline');
      assert.ok(sides.home?.levels.shown && sides.away?.levels.shown);
      const best = { priceDecimal: '1.95', priceAmerican: '-106' };
      sides.home.levels.value = [best, { priceDecimal: '1.90', priceAmerican: '-112' }];
      sides.away.levels.value = [best, { priceDecimal: '1.10', priceAmerican: '-1000' }];
    });
    await bench.pass(['--game', STARS_AT_CANADIENS]);
    const sides = bench.calls().slice(0, 4).map((call) => flagOf(call, '--side'));
    assert.deepEqual(sides, ['home', 'away', 'home', 'away']);
  }));

test('never a second name: one pick keeps one name over every ending in turn', () =>
  Bench.use(async (bench) => {
    const endings = [...Object.values(FREEING), ...Object.values(FIXING), ...Object.values(FREEING), FILLED];
    for (const [i, ending] of endings.entries()) {
      bench.answers(ending);
      bench.board = i % 2 === 0 ? capturedBoard() : movedPistonsBoard();
      await bench.pass(FAVORITE);
    }
    const names = bench.calls().map((call) => flagOf(call, '--decision'));
    assert.equal(names.length, endings.length);
    assert.deepEqual([...new Set(names)], [FAVORITE_PICK]);
    assert.deepEqual(readdirSync(bench.picks), [`${FAVORITE_PICK}.json`]);
  }));

const LONGEST_FOR_ALL = 72;
const LONGEST_FOR_HOME = 76;

test("never a second name: a game's id has one spelling, and one that fits a decision's name", () =>
  Bench.use(async (bench) => {
    const digits = (count: number): string => '1'.repeat(count);
    const wrong = ['0778', '0', '', '-778', '+778', ' 778', '778 ', '7.0', '0x30a', '7e2', '٧٧٨', '778\n', digits(LONGEST_FOR_ALL + 1)];
    for (const game of wrong) {
      const { code, err, out } = await bench.pass([`--game=${game}`]);
      assert.deepEqual([code, out.length], [1, 0], JSON.stringify(game));
      assert.match(err.join('\n'), /--game must be a game's number.*Nothing was run\./, JSON.stringify(game));
    }
    assert.deepEqual([bench.requests, bench.calls()], [[], []]);
    assert.equal((await bench.pass(['--game', digits(LONGEST_FOR_ALL)])).code, 0);
    assert.equal((await bench.pass(['--game', digits(LONGEST_FOR_HOME), '--entrant', 'baseline-home'])).code, 0);
    assert.equal((await bench.pass(['--game', digits(LONGEST_FOR_HOME + 1), '--entrant', 'baseline-home'])).code, 1);
  }));

for (const [name, ending] of Object.entries(FIXING)) {
  test(`never other arguments once fixed: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.answers(ending, refused('SETTINGS'), NO_QUOTE, NO_QUOTE);
      const { out } = await bench.pass(FAVORITE);
      assert.equal(out[0]?.status, 'fixed');
      bench.board = movedPistonsBoard();
      for (const _ of ['a second pass', 'a third', 'a fourth']) {
        const { out: later } = await bench.pass(FAVORITE);
        assert.deepEqual(later.map(({ done, status }) => [done, status]), [['ran take', 'fixed']]);
      }
      assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, FIRST_ASKED, FIRST_ASKED, FIRST_ASKED]);
    }));
}

for (const [name, ending] of Object.entries(FREEING)) {
  test(`never other arguments once fixed, the control: after ${name} a free pick is asked at the new line`, () =>
    Bench.use(async (bench) => {
      bench.answers(ending);
      const { out, err } = await bench.pass(FAVORITE);
      assert.equal(out[0]?.status, 'free');
      assert.match(err.join('\n'), /The next pass decides it again\./);
      bench.board = movedPistonsBoard();
      await bench.pass(FAVORITE);
      assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, ASKED_ONCE_MOVED]);
    }));
}

test('on the disk before the run: take finds what it is asked, marked as not yet answered', () =>
  Bench.use(async (bench) => {
    bench.answers(NO_QUOTE);
    await bench.pass(FAVORITE);
    bench.board = movedPistonsBoard();
    await bench.pass(FAVORITE);
    const kept = bench.calls().map((call) => call.kept);
    assert.deepEqual(
      kept.map((file) => [file?.status, file?.asked.map(({ side, lineTicks, answered }) => [side, lineTicks, answered])]),
      [
        ['fixed', [['home', -20, false]]],
        ['fixed', [['home', -20, true], ['away', 35, false]]],
      ],
    );
    assert.deepEqual([bench.pick(FAVORITE_PICK).status, bench.pick(FAVORITE_PICK).asked.at(-1)?.answered], ['free', true]);
  }));

test('on the disk before the run: a pass that is killed while take runs leaves the pick fixed', () =>
  Bench.use(async (bench) => {
    bench.answers({ ...NO_QUOTE, holds: true });
    const killed = bench.passInItsOwnProcess(FAVORITE);
    const end = ended(killed);
    await until('the first run', () => bench.calls().length === 1);
    killed.kill('SIGKILL');
    bench.release();
    await end;
    unlinkSync(join(bench.picks, 'pass.lock.held'));
    assert.deepEqual([bench.pick(FAVORITE_PICK).status, bench.pick(FAVORITE_PICK).asked[0]?.answered], ['fixed', false]);

    bench.board = movedPistonsBoard();
    bench.answers(NO_QUOTE);
    await bench.pass(FAVORITE);
    assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, FIRST_ASKED]);
    assert.equal(bench.pick(FAVORITE_PICK).status, 'fixed');
  }));

const EVERYONE_MAY_NOT_ADD = '*S-1-1-0:(WD,AD)';
const EVERYONE = '*S-1-1-0';

function setReadOnly(folder: string, readOnly: boolean): void {
  if (process.platform !== 'win32') return chmodSync(folder, readOnly ? 0o500 : 0o700);
  const change = readOnly ? ['/deny', EVERYONE_MAY_NOT_ADD] : ['/remove:d', EVERYONE];
  assert.equal(spawnSync('icacls', [folder, ...change]).status, 0);
}

const lockWithNoFile = (): PassLock => ({ release: () => undefined });

test('on the disk before the run: when the pick cannot be written, take is not started', () =>
  Bench.use(async (bench) => {
    setReadOnly(bench.picks, true);
    const { code, out, err } = await bench.pass(FAVORITE, { lock: lockWithNoFile });
    setReadOnly(bench.picks, false);
    assert.deepEqual([code, out, bench.calls()], [1, [], []]);
    assert.match(err.join('\n'), /its file could not be written, so take was not started/);
    assert.equal((await bench.pass(FAVORITE)).code, 0);
    assert.equal(bench.calls().length, 1);
  }));

/** Each lesser case is the captured answer with one thing changed. Its name ends with the type of the public API's answer that it rests on. */
interface NotWhole {
  name: string;
  change: (game: BoardGame) => void;
  reason: RegExp;
  whole: boolean;
}

const homeSide = (game: BoardGame) => {
  const { home } = lineOf(game, 'spread').sides;
  assert.ok(home);
  return home;
};

const NOT_SHOWN_WHOLE: NotWhole[] = [
  {
    name: 'two lines, each priced on both sides (GameMarkets.markets)',
    change: (game) => {
      marketsOf(game).markets.push({ ...structuredClone(lineOf(game, 'spread')), lineTicks: -25 });
    },
    reason: /more than one line/,
    whole: false,
  },
  {
    name: 'one line, priced on one side (MarketSide.levels)',
    change: (game) => {
      homeSide(game).levels = { shown: true, value: [] };
    },
    reason: /no line is priced whole on both sides/,
    whole: false,
  },
  {
    name: 'a side with levels that is not complete (MarketSide.complete)',
    change: (game) => {
      homeSide(game).complete = false;
    },
    reason: /no line is priced whole on both sides/,
    whole: false,
  },
  {
    name: "a side's levels that are not shown (Shown of MarketSide.levels)",
    change: (game) => {
      homeSide(game).levels = { shown: false, why: 'courier-malformed' };
    },
    reason: /no line is priced whole on both sides/,
    whole: false,
  },
  {
    name: 'a side that is missing (Market.sides)',
    change: (game) => {
      delete lineOf(game, 'spread').sides.away;
    },
    reason: /no line is priced whole on both sides/,
    whole: false,
  },
  {
    name: 'markets that were not read (GameMarkets.marketsNotRead)',
    change: (game) => {
      marketsOf(game).marketsNotRead = 1;
    },
    reason: /some of the game's markets were not read/,
    whole: true,
  },
  {
    name: 'a list of markets that is not complete (GameMarkets.listComplete)',
    change: (game) => {
      marketsOf(game).listComplete = false;
    },
    reason: /the list of the game's markets is not complete/,
    whole: true,
  },
  {
    name: "a game's markets that are not shown (Shown of Game.markets)",
    change: (game) => {
      game.markets = { shown: false, why: 'courier-busy' };
    },
    reason: /the game's markets are not shown \(courier-busy\)/,
    whole: true,
  },
];

const TOTAL_ENTRANTS = ['baseline-over', 'baseline-under'];

for (const { name, change, reason, whole } of NOT_SHOWN_WHOLE) {
  test(`never a bet on a market that the board did not show whole: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.board = boardWith('nba', BLAZERS_AT_PISTONS, change);
      const { code, out, err } = await bench.pass(['--game', BLAZERS_AT_PISTONS]);
      const ran = whole ? [] : TOTAL_ENTRANTS;
      const without = ENTRANTS.filter((entrant) => !ran.includes(entrant));
      assert.equal(code, 0);
      assert.deepEqual(bench.calls().map(({ argv }) => argv[1]), ran.map((entrant) => `ospex-${entrant}`));
      assert.deepEqual(out.filter(({ done }) => done === 'no bet').map(({ entrant }) => entrant), without);
      for (const entrant of without) {
        const market = TOTAL_ENTRANTS.includes(entrant) ? 'total' : 'spread';
        const pick = bench.pick(`${entrant}.${BLAZERS_AT_PISTONS}.${market}`);
        assert.deepEqual([pick.status, pick.asked.length, pick.noBet.length], ['free', 0, 1]);
        assert.match(pick.noBet[0]?.reason ?? '', reason);
        assert.ok(err.some((line) => line.startsWith(pick.decision) && reason.test(line)));
      }
      bench.board = capturedBoard();
      await bench.pass(['--game', BLAZERS_AT_PISTONS]);
      assert.equal(bench.calls().length, ran.length + ENTRANTS.length);
    }));
}

test('never a bet on a market that the board did not show whole, the control: a second line priced on one side only does not count', () =>
  Bench.use(async (bench) => {
    bench.board = boardWith('nba', BLAZERS_AT_PISTONS, (game) => {
      const second = { ...structuredClone(lineOf(game, 'spread')), lineTicks: -25 };
      second.sides.home = { levels: { shown: true, value: [] }, complete: true };
      marketsOf(game).markets.unshift(second);
    });
    await bench.pass(FAVORITE);
    assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED]);
  }));

const chain = (count: number): PageAnswer[] =>
  Array.from({ length: count }, (_, i) => page({ ...lastPage('nba'), ...(i + 1 < count ? { next: `cursor-${i + 1}` } : {}) }));

const NOT_READ: { name: string; nba: PageAnswer[]; why: RegExp; requests: number }[] = [
  { name: 'a second page that fails', nba: [page(changed('nba', () => undefined)), { status: 500, body: {} }], why: /nba: a page failed .*HTTP 500/, requests: 3 },
  { name: 'a page refused with status 429', nba: [{ status: 429, body: {} }], why: /nba: a page failed .*HTTP 429/, requests: 2 },
  { name: 'a page of another form', nba: [{ status: 200, body: { shown: true, value: { games: 'none' } } }], why: /nba: a page failed \(its answer/, requests: 2 },
  { name: 'a listing that stopped short (MarketsListing.stopped)', nba: [page({ ...lastPage('nba'), stopped: 'node-failed' })], why: /nba: a page stopped short \(node-failed\)/, requests: 2 },
  { name: 'an answer that is not shown (Shown of MarketsListing)', nba: [{ status: 200, body: { shown: false, why: 'not-read-in-time' } }], why: /nba: an answer was not shown \(not-read-in-time\)/, requests: 2 },
  {
    name: 'a cursor that comes twice (MarketsListing.next)',
    nba: [page({ ...lastPage('nba'), next: 'a' }), page({ ...lastPage('nba'), next: 'b' }), page({ ...lastPage('nba'), next: 'a' })],
    why: /nba: a cursor came twice/,
    requests: 4,
  },
  { name: 'thirty pages of one league (MarketsListing.next)', nba: chain(31), why: /nba: 30 pages were read/, requests: 31 },
];

for (const { name, nba, why, requests } of NOT_READ) {
  test(`not read is not unlisted: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.board.nba = nba;
      const { code, out, err } = await bench.pass(['--game', NO_SUCH_GAME]);
      assert.deepEqual([code, out, bench.calls(), readdirSync(bench.picks)], [1, [], [], []]);
      assert.equal(err.length, 1);
      assert.match(err[0] ?? '', /^The board was not read: .* No free pick was decided\.$/);
      assert.match(err[0] ?? '', why);
      assert.equal(bench.requests.length, requests);
    }));
}

test('not read is not unlisted: a board read to its end without the game says that it is not on the board', () =>
  Bench.use(async (bench) => {
    bench.board.nba = chain(29);
    const { code, out, err } = await bench.pass(['--game', NO_SUCH_GAME]);
    assert.deepEqual([code, out, bench.calls(), readdirSync(bench.picks)], [0, [], [], []]);
    assert.deepEqual(err, [`Game ${NO_SUCH_GAME} is not on the board, which was read to its end. No free pick was decided.`]);
  }));

test('not read is not unlisted: a game that was found is used, whatever failed before it or on its page', () =>
  Bench.use(async (bench) => {
    bench.board.nba = [{ status: 500, body: {} }];
    bench.board.nhl = [page(changed('nhl', (listing) => (listing.stopped = 'node-failed')))];
    const { code } = await bench.pass(['--game', STARS_AT_CANADIENS]);
    assert.deepEqual([code, bench.calls().length], [0, ENTRANTS.length]);
  }));

test('not read is not unlisted: lines that the rules refuse are a page that failed', () =>
  Bench.use(async (bench) => {
    bench.board = boardWith('nba', BLAZERS_AT_PISTONS, (game) => {
      lineOf(game, 'total').lineTicks = 0;
    });
    const { code, err } = await bench.pass(['--game', BLAZERS_AT_PISTONS]);
    assert.deepEqual([code, bench.calls()], [1, []]);
    assert.match(err.join('\n'), /The board was not read: the rules refused its lines \(total_not_positive/);
  }));

for (const [name, ending] of Object.entries({ filled: FILLED, started: STARTED })) {
  test(`final is final: after ${name} there is no run`, () =>
    Bench.use(async (bench) => {
      bench.answers(ending);
      assert.equal((await bench.pass(FAVORITE)).out[0]?.status, 'final');
      const kept = bench.pickText(FAVORITE_PICK);
      const { out, err } = await bench.pass(FAVORITE);
      assert.deepEqual(out.map(({ done }) => done), ['final already']);
      assert.deepEqual(err, [`${FAVORITE_PICK}: final already. Not run.`]);
      bench.board.nba = [page(lastPage('nba'))];
      assert.deepEqual((await bench.pass(FAVORITE)).out, []);
      assert.deepEqual([bench.calls().length, bench.pickText(FAVORITE_PICK)], [1, kept]);
    }));
}

test('final is final: a fixed pick becomes final when a later run ends filled', () =>
  Bench.use(async (bench) => {
    bench.answers({ result: { state: 'not known', refusal: 'DEADLINE' } }, FILLED);
    await bench.pass(FAVORITE);
    const { out } = await bench.pass(FAVORITE);
    assert.deepEqual(out.map(({ status }) => status), ['final']);
    await bench.pass(FAVORITE);
    assert.equal(bench.calls().length, 2);
  }));

const UNDER_PICK = `baseline-under.${BLAZERS_AT_PISTONS}.total`;
const NOT_KNOWN: StandInAnswer = { result: { state: 'not known', refusal: 'DEADLINE' } };

test('fixed first: a fixed pick is run again when its game is gone, and when the board is not read', () =>
  Bench.use(async (bench) => {
    bench.answers(NOT_KNOWN);
    await bench.pass(FAVORITE);
    bench.board.nba = [page(lastPage('nba'))];
    const gone = await bench.pass(['--game', BLAZERS_AT_PISTONS]);
    assert.deepEqual([gone.code, gone.out.map(({ pick }) => pick)], [0, [FAVORITE_PICK]]);
    assert.match(gone.err.at(-1) ?? '', /is not on the board/);
    bench.board.nba = [{ status: 500, body: {} }];
    const notRead = await bench.pass(['--game', BLAZERS_AT_PISTONS]);
    assert.deepEqual([notRead.code, notRead.out.map(({ pick }) => pick)], [1, [FAVORITE_PICK]]);
    assert.match(notRead.err.at(-1) ?? '', /The board was not read/);
    assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, FIRST_ASKED, FIRST_ASKED]);
  }));

test('fixed first: a fixed pick runs before the free ones, and once', () =>
  Bench.use(async (bench) => {
    bench.answers(NOT_KNOWN);
    await bench.pass(['--game', BLAZERS_AT_PISTONS, '--entrant', 'baseline-under']);
    bench.answers(NO_QUOTE);
    await bench.pass(['--game', BLAZERS_AT_PISTONS]);
    const names = bench.calls().slice(1).map((call) => call.argv[1]);
    assert.deepEqual(names, ['baseline-under', ...ENTRANTS.filter((entrant) => entrant !== 'baseline-under')].map((entrant) => `ospex-${entrant}`));
  }));

for (const refusal of ['ANOTHER_PICK', 'ARGUMENTS']) {
  test(`for a person: after ${refusal} the pick is marked, said, and not run again`, () =>
    Bench.use(async (bench) => {
      bench.answers({ result: { state: 'refused', refusal, ...(refusal === 'ARGUMENTS' ? { decision: null } : {}) } });
      const first = await bench.pass(FAVORITE);
      assert.equal(first.out[0]?.status, 'for a person');
      bench.board = movedPistonsBoard();
      const second = await bench.pass(FAVORITE);
      assert.deepEqual(second.out.map(({ done, reason }) => [done, reason]), [['for a person', refusal]]);
      for (const { err } of [first, second]) assert.match(err.join('\n'), new RegExp(`^${FAVORITE_PICK}: for a person: .*Not run again\\.$`));
      assert.equal(bench.calls().length, 1);
    }));
}

test('for a person: a fixed pick that take then holds with other arguments is marked too', () =>
  Bench.use(async (bench) => {
    bench.answers(NOT_KNOWN, refused('ANOTHER_PICK'));
    await bench.pass(FAVORITE);
    assert.equal((await bench.pass(FAVORITE)).out[0]?.status, 'for a person');
    await bench.pass(FAVORITE);
    assert.equal(bench.calls().length, 2);
  }));

const UNREADABLE: Record<string, (kept: string) => string> = {
  'a text cut short': (kept) => kept.slice(0, kept.length / 2),
  'an empty file': () => '',
  "another pick's file": (kept) => kept.replaceAll('baseline-favorite', 'baseline-home'),
  'a fixed pick with nothing asked': (kept) => JSON.stringify({ ...(JSON.parse(kept) as object), status: 'fixed', asked: [] }),
};

for (const [name, spoil] of Object.entries(UNREADABLE)) {
  test(`for a person: a pick's file that cannot be read, ${name}, is left as it is and never decided anew`, () =>
    Bench.use(async (bench) => {
      await bench.pass(FAVORITE);
      const spoilt = spoil(bench.pickText(FAVORITE_PICK));
      writeFileSync(join(bench.picks, `${FAVORITE_PICK}.json`), spoilt);
      const { code, out, err } = await bench.pass(['--game', BLAZERS_AT_PISTONS]);
      assert.equal(code, 0);
      assert.deepEqual(out.filter(({ done }) => done !== 'ran take').map(({ pick, done }) => [pick, done]), [[FAVORITE_PICK, 'for a person']]);
      assert.ok(err.some((line) => line.startsWith(`${FAVORITE_PICK}: for a person: `) && line.includes('cannot be read')));
      assert.deepEqual(bench.calls().slice(1).map(({ argv }) => argv[1]), ENTRANTS.filter((id) => id !== 'baseline-favorite').map((id) => `ospex-${id}`));
      bench.board.nba = [page(lastPage('nba'))];
      assert.deepEqual((await bench.pass(FAVORITE)).out.map(({ done }) => done), ['for a person']);
      assert.equal(bench.pickText(FAVORITE_PICK), spoilt);
    }));
}

for (const [name, answer] of Object.entries(NOT_AN_ENDING)) {
  test(`what does not fit is not an ending: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.answers(answer);
      const { code, out, err } = await bench.pass(FAVORITE);
      assert.deepEqual([code, out[0]?.done, out[0]?.status], [0, 'ran take', 'fixed']);
      assert.match(err.at(-1) ?? '', /It stays at home -2\.0, and the next pass asks the same\.$/);
      await bench.pass(FAVORITE);
      assert.equal(bench.calls().length, 2);
    }));
}

const SHORT_LIMIT_MS = 1_500;

test('what does not fit is not an ending: a run that is stopped at its time limit', () =>
  Bench.use(async (bench) => {
    bench.answers({ ...FILLED, holds: true });
    const { out, err } = await bench.pass(FAVORITE, { runLimitMs: SHORT_LIMIT_MS });
    assert.deepEqual([out[0]?.status, out[0]?.exitCode, out[0]?.result], ['fixed', null, null]);
    assert.match(err.join('\n'), /the answer of take cannot be used: it was stopped at the time limit/);
    bench.board = movedPistonsBoard();
    bench.answers(FILLED);
    assert.equal((await bench.pass(FAVORITE)).out[0]?.status, 'final');
    assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, FIRST_ASKED]);
  }));

test('never once a pass: a reason for no bet is written when it first holds and when it changes', () =>
  Bench.use(async (bench) => {
    const oneSided = boardWith('nba', BLAZERS_AT_PISTONS, (game) => {
      homeSide(game).complete = false;
    });
    bench.board = oneSided;
    await bench.pass(FAVORITE);
    const first = bench.pickText(FAVORITE_PICK);
    await bench.pass(FAVORITE);
    assert.equal(bench.pickText(FAVORITE_PICK), first);
    bench.board = boardWith('nba', BLAZERS_AT_PISTONS, (game) => {
      marketsOf(game).listComplete = false;
    });
    await bench.pass(FAVORITE);
    const reasons = bench.pick(FAVORITE_PICK).noBet.map(({ reason }) => reason);
    assert.deepEqual(reasons, ['no line is priced whole on both sides', "the list of the game's markets is not complete"]);
  }));

const REPEATS = 10;

for (const [name, ending] of Object.entries({ 'no quote': NO_QUOTE, 'not known': NOT_KNOWN, 'not an ending': { text: 'something else' } })) {
  test(`never once a pass: ten runs that end the same leave a file no longer than two did: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.answers(ending);
      const lengths: number[] = [];
      for (let i = 0; i < REPEATS; i += 1) {
        await bench.pass(FAVORITE);
        lengths.push(bench.pickText(FAVORITE_PICK).length);
      }
      assert.equal(lengths.at(-1), lengths[1]);
      const [asked, ...more] = bench.pick(FAVORITE_PICK).asked;
      assert.deepEqual([more.length, asked?.endings.length], [0, 1]);
      assert.ok(asked !== undefined && asked.firstSeen < asked.lastSeen);
      const [end] = asked.endings;
      assert.ok(end !== undefined && end.firstSeen < end.lastSeen && end.firstSeen < asked.lastSeen);
    }));
}

test("what it keeps: the board as each decision was made from it, and take's line as it first came", () =>
  Bench.use(async (bench) => {
    bench.answers(NOT_KNOWN, FILLED);
    const { out: [first] } = await bench.pass(FAVORITE);
    await bench.pass(FAVORITE);
    const listing = changed('nba', () => undefined);
    const spread = lineOf(gameOf(listing, BLAZERS_AT_PISTONS), 'spread');
    const { asked } = bench.pick(FAVORITE_PICK);
    assert.equal(asked.length, 1);
    assert.equal(asked[0]?.rules, 'baseline-rules-v1');
    assert.deepEqual(asked[0]?.board, {
      block: listing.block,
      line: {
        lineTicks: -20,
        page: spread.page,
        prices: {
          home: { priceDecimal: '1.95', priceAmerican: '-105' },
          away: { priceDecimal: '1.98', priceAmerican: '-102' },
        },
      },
    });
    assert.deepEqual(asked[0]?.endings.map(({ state, refusal, orderHash, exitCode }) => [state, refusal, orderHash, exitCode]), [
      ['not known', 'DEADLINE', null, 2],
      ['filled', null, OTHER_ORDER.hash, 0],
    ]);
    assert.deepEqual(JSON.parse(asked[0]?.endings[0]?.line ?? ''), first?.result);
  }));

const NODE_MARK = 'https://node.example/a-made-up-node-key';
const COURIER_MARK = 'https://courier.example/a-made-up-courier-key';
const OTHER_MARK = 'a-made-up-value-of-the-program';
const NAMES_WINDOWS_ADDS = [
  'HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PATH', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
];
const TAKE_SETTINGS = ['OSPEX_COURIER_URL', 'OSPEX_TAKE_PASSWORD_FILE', 'OSPEX_TAKE_STATE', 'POLYGON_RPC_URL'];

test('never a secret: neither address is printed, kept or an argument, and take gets its four settings only', () =>
  Bench.use(async (bench) => {
    bench.environment = { POLYGON_RPC_URL: NODE_MARK, OSPEX_COURIER_URL: COURIER_MARK, A_MARKED_VARIABLE: OTHER_MARK, NODE_OPTIONS: '--no-warnings' };
    bench.answers({ ...NOT_KNOWN, words: `take says ${NODE_MARK}` }, { text: `not a result: ${COURIER_MARK}` });
    const passes = [await bench.pass(['--game', BLAZERS_AT_PISTONS]), await bench.pass(['--game', BLAZERS_AT_PISTONS])];
    const files = readdirSync(bench.picks).map((name) => readFileSync(join(bench.picks, name), 'utf8'));
    const calls = bench.calls();
    const written = JSON.stringify([passes.map(({ out }) => out), files, calls.map(({ argv }) => argv)]);
    for (const mark of [NODE_MARK, COURIER_MARK, OTHER_MARK]) assert.equal(written.includes(mark), false, mark);
    assert.equal(calls.length, 2 * ENTRANTS.length);
    for (const { env } of calls) {
      assert.deepEqual([env.POLYGON_RPC_URL, env.OSPEX_COURIER_URL], [NODE_MARK, COURIER_MARK]);
      const added = process.platform === 'win32' ? NAMES_WINDOWS_ADDS : [];
      assert.deepEqual(Object.keys(env).filter((name) => !added.includes(name.toUpperCase())).sort(), TAKE_SETTINGS);
    }
  }));

test("never a secret: an address that take itself prints is taken out of the command's output", () =>
  Bench.use(async (bench) => {
    bench.environment = { POLYGON_RPC_URL: NODE_MARK, OSPEX_COURIER_URL: COURIER_MARK };
    bench.answers({ ...NO_QUOTE, words: `take says ${NODE_MARK} and ${COURIER_MARK}` });
    const { code, out, err } = await ended(bench.passInItsOwnProcess(FAVORITE));
    assert.equal(code, 0, err);
    assert.match(err, /take says \[REDACTED\] and \[REDACTED\]/);
    for (const mark of [NODE_MARK, COURIER_MARK]) assert.equal((out + err).includes(mark), false);
  }));

test('never a secret: an address that is not set is not handed on, and take is left to say so', () =>
  Bench.use(async (bench) => {
    bench.environment = { POLYGON_RPC_URL: undefined, OSPEX_COURIER_URL: undefined };
    await bench.pass(FAVORITE);
    const names = Object.keys(bench.calls()[0]?.env ?? {});
    assert.deepEqual(TAKE_SETTINGS.filter((name) => names.includes(name)), ['OSPEX_TAKE_PASSWORD_FILE', 'OSPEX_TAKE_STATE']);
  }));

const SOURCE = dirname(fileURLToPath(import.meta.url));
const IMPORTED = /(?:^|\n)(?:import|export)\s(?!type\s)[^;]*?from\s+'([^']+)'|\bimport\(\s*'([^']+)'\s*\)|(?:^|\n)import\s+'([^']+)'/g;

const importsOf = (text: string): string[] => [...text.matchAll(IMPORTED)].map(([, from, called, bare]) => from ?? called ?? bare ?? '');

/** Every file of this repo that runs with a module, by its imports, with its text. */
function reachedFrom(entry: string): Map<string, string> {
  const reached = new Map<string, string>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (reached.has(file)) continue;
    const text = readFileSync(join(SOURCE, file), 'utf8');
    reached.set(file, text);
    queue.push(...importsOf(text).flatMap((name) => (name.startsWith('.') ? [posix.join(posix.dirname(file), name.replace(/\.js$/, '.ts'))] : [])));
  }
  return reached;
}

test('by the source: one place names the password files and the keystores, and it reads no file', () => {
  const reached = reachedFrom('picksMain.ts');
  assert.ok(['takeRun.ts', 'kernelGuard.ts', 'fetchers.ts', 'pickFile.ts'].every((file) => reached.has(file)), [...reached.keys()].join(' '));
  const naming = [...reached].filter(([, text]) => /'secrets|agents-keystores|\.password|PASSWORDS_FOLDER|KEYSTORES_FOLDER/.test(text));
  assert.deepEqual(naming.map(([file]) => file), ['takeRun.ts']);
  assert.deepEqual(importsOf(reached.get('takeRun.ts') ?? '').filter((name) => name.startsWith('node:')).sort(), ['node:child_process', 'node:path', 'node:readline']);
  assert.doesNotMatch(reached.get('takeRun.ts') ?? '', /export [^\n]*(?:_FOLDER|takeEnvironment|takeArguments)/);
});

test('by the source: one place starts another program, besides the lock', () => {
  const reached = reachedFrom('picksMain.ts');
  const starting = [...reached].filter(([, text]) => /child_process|worker_threads|node:cluster|process\.binding/.test(text));
  assert.deepEqual(starting.map(([file]) => file).sort(), ['kernelGuard.ts', 'takeRun.ts']);
  assert.equal(reached.get('takeRun.ts')?.match(/\bspawn\(/g)?.length, 1);
  assert.equal(reached.get('kernelGuard.ts')?.match(/\bspawnSync\(/g)?.length, 1);
  for (const [file, text] of reached) assert.doesNotMatch(text, /\bimport\(\s*(?!')|\brequire\(|createRequire/, file);
});

test('never another command, never another stake: over every kind of ending', () =>
  Bench.use(async (bench) => {
    const endings = [...Object.values(FREEING), ...Object.values(FIXING)];
    for (const ending of endings) {
      bench.answers(ending);
      await bench.pass(['--game', JAZZ_AT_KINGS, '--entrant', 'baseline-over']);
    }
    const calls = bench.calls();
    assert.equal(calls.length, endings.length);
    for (const call of calls) assert.deepEqual([call.argv[0], flagOf(call, '--stake')], ['take', '0.01']);
  }));

test("only that entrant: no other entrant's pick is run or decided, a fixed one included", () =>
  Bench.use(async (bench) => {
    bench.answers(NOT_KNOWN);
    await bench.pass(FAVORITE);
    const kept = bench.pickText(FAVORITE_PICK);
    const { out } = await bench.pass(['--game', BLAZERS_AT_PISTONS, '--entrant', 'baseline-under']);
    assert.deepEqual(out.map(({ pick }) => pick), [UNDER_PICK]);
    assert.deepEqual(bench.calls().map(({ argv }) => argv[1]), ['ospex-baseline-favorite', 'ospex-baseline-under']);
    assert.deepEqual(readdirSync(bench.picks).sort(), [`${FAVORITE_PICK}.json`, `${UNDER_PICK}.json`]);
    assert.equal(bench.pickText(FAVORITE_PICK), kept);
  }));

test('one pass at a time: a second pass, for the same game or another, ends at once and runs nothing', () =>
  Bench.use(async (bench) => {
    bench.answers({ ...NO_QUOTE, holds: true });
    const first = bench.pass(FAVORITE);
    await until('the first run', () => bench.calls().length === 1);
    const requests = bench.requests.length;
    for (const game of [BLAZERS_AT_PISTONS, STARS_AT_CANADIENS]) {
      const { code, out, err } = await bench.pass(['--game', game]);
      assert.deepEqual([code, out, err], [1, [], ['Another pass is running under this OSPEX_AGENTS_HOME. Nothing was run.']]);
    }
    assert.deepEqual([bench.calls().length, bench.requests.length], [1, requests]);
    bench.release();
    assert.equal((await first).code, 0);
    assert.equal((await bench.pass(FAVORITE)).code, 0);
  }));

test("one pass at a time: the system's own lock holds between two commands, and is let go when one is killed", linuxOnly, () =>
  Bench.use(async (bench) => {
    bench.answers({ ...NO_QUOTE, holds: true });
    const killed = bench.command(FAVORITE);
    const end = ended(killed);
    await until('the first run', () => bench.calls().length === 1);
    const second = await ended(bench.command(['--game', STARS_AT_CANADIENS]));
    assert.deepEqual([second.code, second.out], [1, '']);
    assert.match(second.err, /Another pass is running/);
    assert.equal(bench.calls().length, 1);
    killed.kill('SIGKILL');
    const third = await ended(bench.command(['--game', STARS_AT_CANADIENS, '--entrant', 'baseline-home']).on('spawn', () => bench.release()));
    assert.equal(third.code, 0, third.err);
    assert.equal(bench.calls().length, 2);
    await end;
  }));

test("one pass at a time: the system's own lock, taken twice by one process, is held once", linuxOnly, () =>
  Bench.use(async (bench) => {
    const path = join(bench.picks, 'pass.lock');
    const first = kernelLock(path);
    assert.ok(typeof first === 'object');
    assert.equal(kernelLock(path), 'busy');
    first.release();
    const again = kernelLock(path);
    assert.ok(typeof again === 'object');
    again.release();
  }));

test('one pass at a time: where the system has no such lock, the command says so and runs nothing', notOnLinux, () =>
  Bench.use(async (bench) => {
    const { code, out, err } = await ended(bench.command(FAVORITE));
    assert.deepEqual([code, out, bench.calls(), bench.requests], [1, '', [], []]);
    assert.match(err, /This system gives no kernel lock through \/usr\/bin\/flock\. Nothing was run\./);
  }));

test('it makes no folder: not picks, and not one of an account', () =>
  Bench.use(async (bench) => {
    const before = readdirSync(bench.home);
    await bench.pass(['--game', BLAZERS_AT_PISTONS]);
    assert.equal(bench.calls().length, ENTRANTS.length);
    assert.deepEqual(readdirSync(bench.home), before);

    bench.environment = { OSPEX_AGENTS_HOME: bench.root };
    const there = readdirSync(bench.root);
    const { code, out, err } = await bench.pass(FAVORITE);
    assert.deepEqual([code, out], [1, []]);
    assert.deepEqual(err, ['The folder picks is missing under OSPEX_AGENTS_HOME. This program does not make it. Nothing was run.']);
    assert.deepEqual([readdirSync(bench.root), existsSync(join(bench.root, 'picks'))], [there, false]);
    assert.equal(bench.calls().length, ENTRANTS.length);
  }));

const WRONG_SETTINGS: { name: string; environment: Record<string, string | undefined>; words: RegExp }[] = [
  { name: 'no home folder set', environment: { OSPEX_AGENTS_HOME: undefined }, words: /^OSPEX_AGENTS_HOME must be/ },
  { name: 'a home folder that is not a full path', environment: { OSPEX_AGENTS_HOME: 'home' }, words: /^OSPEX_AGENTS_HOME must be/ },
  { name: 'a home folder that is not there', environment: { OSPEX_AGENTS_HOME: join(SOURCE, 'no-such-folder') }, words: /^OSPEX_AGENTS_HOME must be/ },
  { name: 'no main.js set', environment: { OSPEX_TAKE_MAIN: undefined }, words: /^OSPEX_TAKE_MAIN must be/ },
  { name: 'a main.js that is not there', environment: { OSPEX_TAKE_MAIN: join(SOURCE, 'no-such-file.js') }, words: /^OSPEX_TAKE_MAIN must be/ },
];

for (const { name, environment, words } of WRONG_SETTINGS) {
  test(`its settings: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = environment;
      const { code, out, err } = await bench.pass(FAVORITE);
      assert.deepEqual([code, out, bench.calls(), readdirSync(bench.picks)], [1, [], [], []]);
      assert.match(err.join('\n'), words);
      assert.match(err.join('\n'), /Nothing was run\.$/);
    }));
}

const WRONG_ARGUMENTS: string[][] = [
  [],
  ['--entrant', 'baseline-home'],
  ['--game'],
  ['--game', STARS_AT_CANADIENS, '--game', BLAZERS_AT_PISTONS],
  ['--game', STARS_AT_CANADIENS, '--stake', '1'],
  ['--game', STARS_AT_CANADIENS, '--entrant', 'baseline-homes'],
  ['--game', STARS_AT_CANADIENS, 'baseline-home'],
];

test('its arguments: anything but one game and at most one of the six entrants is refused', () =>
  Bench.use(async (bench) => {
    for (const argv of WRONG_ARGUMENTS) {
      const { code, out, err } = await bench.pass(argv);
      assert.deepEqual([code, out], [1, []], argv.join(' '));
      assert.match(err.join('\n'), /^(?:usage: |--entrant must be one of: )[^]*Nothing was run\.$/, argv.join(' '));
    }
    assert.deepEqual([bench.calls(), bench.requests], [[], []]);
  }));

test('what it says: an account that is short is named, with what it needs', () =>
  Bench.use(async (bench) => {
    bench.answers({ result: { state: 'refused', refusal: 'CANNOT_PAY', short: ['balance', 'allowance'] }, words: "take's own words" });
    const { out, err } = await bench.pass(FAVORITE);
    assert.deepEqual(err, [
      "take's own words",
      `${FAVORITE_PICK}: refused (CANNOT_PAY). The next pass decides it again.`,
      `${FAVORITE_PICK}: the account ospex-baseline-favorite (0x${'11'.repeat(20)}) is short of USDC for the stake, and of the approval of USDC to the positions contract.`,
    ]);
    assert.deepEqual(Object.keys(out[0] ?? {}), ['pick', 'entrant', 'game', 'market', 'done', 'reason', 'status', 'asked', 'exitCode', 'result']);
    assert.deepEqual(out[0]?.asked, { side: 'home', lineTicks: -20, stake: '0.01' });
  }));
