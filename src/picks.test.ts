import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BASELINE_RULES_PARTICIPANTS } from './baselineRules.js';
import { kernelLock, type FileLock } from './kernelGuard.js';
import { placePick, type Placed } from './pickPlacement.js';
import { offerOf, type BoardGame, type SideName } from './publicBoard.js';
import {
  Bench,
  capturedBoard,
  changed,
  ended,
  gameOf,
  lastPage,
  OTHER_BLOCKS,
  page,
  until,
  withMostDigits,
  type Call,
  type League,
  type Listing,
  type PageAnswer,
  type PassEnd,
  type StandInAnswer,
} from './testFixtures/picksBench.js';
import { RUN_LIMIT_MS } from './takeRun.js';
import type { MarketKey } from './types.js';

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

const lockWithNoFile = (): FileLock => ({ release: () => undefined });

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

for (const [name, change] of Object.entries(OTHER_BLOCKS)) {
  test(`never a bet from a board whose block has another form than the chain's, on its page or on a line of the game: ${name}`, () =>
    Bench.use(async (bench) => {
      const refused = async (): Promise<void> => {
        const { code, out, err } = await bench.pass(FAVORITE);
        assert.deepEqual([code, out, bench.calls(), readdirSync(bench.picks)], [1, [], [], []]);
        assert.deepEqual(err, ['The board was not read: nba: a page failed (its answer has another form). No free pick was decided.']);
      };
      bench.board.nba[0] = page(changed('nba', (listing) => (listing.block = change(listing.block))));
      await refused();
      for (const anchor of ['block', 'final'] as const) {
        bench.board = boardWith('nba', BLAZERS_AT_PISTONS, (game) => {
          const { page: linePage } = lineOf(game, 'spread');
          assert.ok(linePage.shown);
          linePage.value[anchor] = change(linePage.value[anchor]);
        });
        await refused();
      }
    }));
}

test('the control: a block whose number and time have the most digits is read, and the bet is asked as before', () =>
  Bench.use(async (bench) => {
    bench.board.nba[0] = page(changed('nba', (listing) => (listing.block = withMostDigits(listing.block))));
    await bench.pass(FAVORITE);
    assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED]);
  }));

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
  assert.ok(['byHandRun.ts', 'takeRun.ts', 'kernelGuard.ts', 'fetchers.ts', 'pickFile.ts'].every((file) => reached.has(file)), [...reached.keys()].join(' '));
  const naming = [...reached].filter(([, text]) => /'secrets|agents-keystores|\.password|PASSWORDS_FOLDER|KEYSTORES_FOLDER/.test(text));
  assert.deepEqual(naming.map(([file]) => file), ['byHandRun.ts']);
  assert.deepEqual(importsOf(reached.get('byHandRun.ts') ?? '').filter((name) => name.startsWith('node:')).sort(), ['node:child_process', 'node:path', 'node:readline']);
  assert.doesNotMatch(reached.get('byHandRun.ts') ?? '', /export [^\n]*(?:_FOLDER|environmentOf)/);
});

test('by the source: one place starts another program, besides the lock', () => {
  const reached = reachedFrom('picksMain.ts');
  const starting = [...reached].filter(([, text]) => /child_process|worker_threads|node:cluster|process\.binding/.test(text));
  assert.deepEqual(starting.map(([file]) => file).sort(), ['byHandRun.ts', 'kernelGuard.ts']);
  assert.equal(reached.get('byHandRun.ts')?.match(/\bspawn\(/g)?.length, 1);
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

test('its arguments: anything but one game and at most one entrant that it knows is refused', () =>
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

const STARS = ['--game', STARS_AT_CANADIENS];
const STARS_SPREAD = '15';
const STARS_TOTAL = '55';
const SIDE_ENTRANTS = ENTRANTS.filter((entrant) => !TOTAL_ENTRANTS.includes(entrant));
const starsPick = (entrant: string, market: MarketKey): string => `${entrant}.${STARS_AT_CANADIENS}.${market}`;
const starsGame = (): BoardGame => gameOf(changed('nhl', () => undefined), STARS_AT_CANADIENS);

/** The captured board with the Stars at the Canadiens on the listings named alone, each time with the league given. */
function starsListed(leagueOn: Partial<Record<League, League>>, change: (game: BoardGame) => void = () => undefined): Record<League, PageAnswer[]> {
  const board = capturedBoard();
  for (const listing of ['nba', 'nhl'] as const) {
    const league = leagueOn[listing];
    const stars = starsGame();
    change(stars);
    board[listing][0] = page(
      changed(listing, (captured) => {
        captured.games = captured.games.filter(({ gameId }) => gameId !== STARS_AT_CANADIENS);
        if (league !== undefined) captured.games.push({ ...stars, league });
      }),
    );
  }
  return board;
}

/** What take is asked for the six entrants of the Stars at the Canadiens, at the captured lines. */
const starsAsked = (home: string, market: MarketKey, line: string | null): string[][] => [
  expectedArgv(home, 'baseline-home', STARS_AT_CANADIENS, market, 'home', line),
  expectedArgv(home, 'baseline-away', STARS_AT_CANADIENS, market, 'away', line),
  expectedArgv(home, 'baseline-favorite', STARS_AT_CANADIENS, market, 'away', line),
  expectedArgv(home, 'baseline-underdog', STARS_AT_CANADIENS, market, 'home', line),
  expectedArgv(home, 'baseline-over', STARS_AT_CANADIENS, 'total', 'over', STARS_TOTAL),
  expectedArgv(home, 'baseline-under', STARS_AT_CANADIENS, 'total', 'under', STARS_TOTAL),
];

const WRONG_LEAGUE: { listing: League; leagueOn: Partial<Record<League, League>>; league: League }[] = [
  { listing: 'nba', leagueOn: { nba: 'nhl' }, league: 'nhl' },
  { listing: 'nhl', leagueOn: { nhl: 'nba' }, league: 'nba' },
];

for (const { listing, leagueOn, league } of WRONG_LEAGUE) {
  test(`the league that was asked: a game that the ${listing} listing alone gives, with the league ${league}, is not read`, () =>
    Bench.use(async (bench) => {
      bench.board = starsListed(leagueOn);
      const { code, out, err } = await bench.pass(STARS);
      assert.deepEqual([code, out, bench.calls(), readdirSync(bench.picks)], [1, [], [], []]);
      assert.equal(err.length, 1);
      assert.match(err[0] ?? '', new RegExp(`^The board was not read: ${listing}: .*league "${league}"\\. No free pick was decided\\.$`));
      assert.deepEqual([...new Set(bench.requests.map((request) => request.split(' ')[0]))], ['nba', 'nhl']);
    }));
}

test('the league that was asked, the control: beside the same wrong row, the game on the listing of its own league is used', () =>
  Bench.use(async (bench) => {
    bench.board = starsListed({ nba: 'nhl', nhl: 'nhl' });
    const { code } = await bench.pass(STARS);
    const calls = bench.calls();
    assert.equal(code, 0);
    assert.deepEqual(calls.filter((call) => flagOf(call, '--market') === 'spread'), []);
    assert.deepEqual(calls.map(({ argv }) => argv), starsAsked(bench.home, 'moneyline', null));
    assert.deepEqual(bench.requests, ['nba', 'nhl']);
  }));

const WITH_THE_NBA = { nba: 'nba' } as const;
const WITH_THE_NHL = { nhl: 'nhl' } as const;

interface FirstFile {
  name: string;
  ending: StandInAnswer;
  status: string;
  change?: (game: BoardGame) => void;
  spoilt?: boolean;
}

const FIRST_FILES: FirstFile[] = [
  { name: 'final, with its bet filled', ending: FILLED, status: 'final' },
  {
    name: 'free, with a reason for no bet alone',
    ending: FILLED,
    status: 'free',
    change: (game) => {
      delete lineOf(game, 'moneyline').sides.away;
    },
  },
  { name: 'fixed', ending: NOT_KNOWN, status: 'fixed' },
  { name: 'for a person', ending: refused('ANOTHER_PICK'), status: 'for a person' },
  { name: 'one that cannot be read', ending: FILLED, status: 'final', spoilt: true },
];

/** A first pass on the NHL listing: it leaves the side entrants' files as the case has them, and both totals final. */
async function firstPass(bench: Bench, { ending, status, change, spoilt }: FirstFile): Promise<void> {
  bench.board = starsListed(WITH_THE_NHL, change);
  bench.answers(...SIDE_ENTRANTS.map(() => ending), FILLED);
  assert.equal((await bench.pass(STARS)).code, 0);
  for (const entrant of SIDE_ENTRANTS) assert.equal(bench.pick(starsPick(entrant, 'moneyline')).status, status);
  for (const entrant of TOTAL_ENTRANTS) assert.equal(bench.pick(starsPick(entrant, 'total')).status, 'final');
  if (spoilt === true) for (const entrant of SIDE_ENTRANTS) writeFileSync(join(bench.picks, `${starsPick(entrant, 'moneyline')}.json`), '');
  bench.answers(ending);
}

/** One entrant's market was never asked and never written, and both outputs give it to a person with the file that stands. */
function assertStopped(bench: Bench, { code, out, err }: PassEnd, entrant: string, stopped: MarketKey, standing: MarketKey): void {
  const name = starsPick(entrant, stopped);
  const stands = starsPick(entrant, standing);
  assert.equal(code, 0);
  assert.deepEqual(bench.calls().filter((call) => flagOf(call, '--decision') === name), []);
  assert.equal(existsSync(join(bench.picks, `${name}.json`)), false);
  assert.deepEqual(out.filter(({ pick }) => pick === name).map(({ done, status, asked }) => [done, status, asked]), [['for a person', null, null]]);
  assert.ok(out.some(({ pick, reason }) => pick === name && String(reason).includes(stands)), stands);
  assert.ok(err.some((line) => line.startsWith(`${name}: for a person: `) && line.includes(join(bench.picks, `${stands}.json`))), err.join('\n'));
}

for (const first of FIRST_FILES) {
  test(`one side market, for good: beside a file of the moneyline that is ${first.name}, the spread is never asked or written`, () =>
    Bench.use(async (bench) => {
      await firstPass(bench, first);
      const files = readdirSync(bench.picks).sort();
      const totals = TOTAL_ENTRANTS.map((entrant) => bench.pickText(starsPick(entrant, 'total')));
      const before = bench.calls().length;
      bench.board = starsListed(WITH_THE_NBA);
      const end = await bench.pass(STARS);
      for (const entrant of SIDE_ENTRANTS) assertStopped(bench, end, entrant, 'spread', 'moneyline');
      const again = first.status === 'fixed' ? SIDE_ENTRANTS.map((entrant) => starsPick(entrant, 'moneyline')) : [];
      assert.deepEqual(bench.calls().slice(before).map((call) => flagOf(call, '--decision')), again);
      assert.deepEqual(readdirSync(bench.picks).sort(), files);
      assert.deepEqual(TOTAL_ENTRANTS.map((entrant) => bench.pickText(starsPick(entrant, 'total'))), totals);
    }));

  test(`one side market, for good: and never with --entrant either, beside a file that is ${first.name}`, () =>
    Bench.use(async (bench) => {
      await firstPass(bench, first);
      bench.board = starsListed(WITH_THE_NBA);
      for (const entrant of SIDE_ENTRANTS) {
        assertStopped(bench, await bench.pass([...STARS, '--entrant', entrant]), entrant, 'spread', 'moneyline');
      }
    }));
}

test('one side market, for good, the control: on the same board a game with no files gets its six runs', () =>
  Bench.use(async (bench) => {
    bench.board = starsListed(WITH_THE_NBA);
    assert.equal((await bench.pass(STARS)).code, 0);
    assert.deepEqual(bench.calls().map(({ argv }) => argv), starsAsked(bench.home, 'spread', STARS_SPREAD));
  }));

test('one side market, for good: beside a file of the spread, the moneyline is never asked or written', () =>
  Bench.use(async (bench) => {
    bench.answers(FILLED);
    bench.board = starsListed(WITH_THE_NBA);
    await bench.pass(STARS);
    bench.board = capturedBoard();
    const end = await bench.pass(STARS);
    for (const entrant of SIDE_ENTRANTS) assertStopped(bench, end, entrant, 'moneyline', 'spread');
    assert.equal(bench.calls().length, ENTRANTS.length);
  }));

test('one side market, for good: a reason for no bet is never written under the other name', () =>
  Bench.use(async (bench) => {
    bench.answers(FILLED);
    await bench.pass(STARS);
    bench.board = starsListed(WITH_THE_NBA, (game) => {
      homeSide(game).complete = false;
    });
    const end = await bench.pass(STARS);
    for (const entrant of SIDE_ENTRANTS) assertStopped(bench, end, entrant, 'spread', 'moneyline');
  }));

const HOME_ON_STARS = [...STARS, '--entrant', 'baseline-home'];
const HOME_MONEYLINE = starsPick('baseline-home', 'moneyline');
const HOME_SPREAD = starsPick('baseline-home', 'spread');

test('one side market, for good: where files of both are there already, neither is asked again, a fixed one included', () =>
  Bench.use(async (bench) => {
    bench.answers(NOT_KNOWN);
    await bench.pass(HOME_ON_STARS);
    writeFileSync(join(bench.picks, `${HOME_SPREAD}.json`), bench.pickText(HOME_MONEYLINE).replaceAll('moneyline', 'spread'));
    const { code, out } = await bench.pass(HOME_ON_STARS);
    assert.equal(code, 0);
    assert.deepEqual(out.map(({ pick, done, status }) => [pick, done, status]), [
      [HOME_MONEYLINE, 'for a person', 'fixed'],
      [HOME_SPREAD, 'for a person', 'fixed'],
    ]);
    assert.equal(bench.calls().length, 1);
  }));

test('one side market, for good: the part that places a pick holds to it, whoever decided the pick', () =>
  Bench.use(async (bench) => {
    const entrant = 'another-entrant';
    const { block } = changed('nhl', () => undefined);
    const place = (market: MarketKey, side: SideName): Promise<Placed> => {
      const offer = offerOf(starsGame(), market);
      assert.ok(offer.offered);
      const ask = { side, lineTicks: offer.line.lineTicks, rules: 'other-rules', board: { block, line: offer.line } };
      const take = { main: bench.main, home: bench.home, limitMs: RUN_LIMIT_MS };
      return placePick({ picks: bench.picks, take, say: () => undefined }, { entrant, game: STARS_AT_CANADIENS, market }, null, ask);
    };
    assert.equal((await place('moneyline', 'home')).ran, true);
    assert.deepEqual(await place('spread', 'home'), { ran: false, standing: { entrant, game: STARS_AT_CANADIENS, market: 'moneyline' } });
    assert.equal((await place('total', 'over')).ran, true);
    const names = (['moneyline', 'total'] as const).map((market) => starsPick(entrant, market));
    assert.deepEqual(bench.calls().map((call) => flagOf(call, '--decision')), names);
    assert.deepEqual(readdirSync(bench.picks).sort(), names.map((name) => `${name}.json`));
  }));

const OVER_TOTAL = starsPick('baseline-over', 'total');

test('a total stops no side market: with a file of the total alone, the moneyline is asked as before', () =>
  Bench.use(async (bench) => {
    bench.answers(FILLED);
    await bench.pass([...STARS, '--entrant', 'baseline-over']);
    assert.deepEqual(readdirSync(bench.picks), [`${OVER_TOTAL}.json`]);
    await bench.pass(HOME_ON_STARS);
    assert.deepEqual(bench.calls().at(-1)?.argv, starsAsked(bench.home, 'moneyline', null)[0]);
  }));

test("a total stops no side market: nor does the same entrant's own, and the other way round", () =>
  Bench.use(async (bench) => {
    bench.answers(FILLED);
    await bench.pass([...STARS, '--entrant', 'baseline-over']);
    writeFileSync(join(bench.picks, `${starsPick('baseline-home', 'total')}.json`), bench.pickText(OVER_TOTAL).replaceAll('baseline-over', 'baseline-home'));
    await bench.pass(HOME_ON_STARS);
    const underMoneyline = bench.pickText(HOME_MONEYLINE).replaceAll('baseline-home', 'baseline-under');
    writeFileSync(join(bench.picks, `${starsPick('baseline-under', 'moneyline')}.json`), underMoneyline);
    await bench.pass([...STARS, '--entrant', 'baseline-under']);
    const [home, , , , over, under] = starsAsked(bench.home, 'moneyline', null);
    assert.deepEqual(bench.calls().map(({ argv }) => argv), [over, home, under]);
  }));

const endsAs = (state: string, refusal: string | null): StandInAnswer => ({ result: { state, refusal, decision: null } });
const HIDING_AN_ORDER = [
  ['no quote', 'WITHHELD'],
  ['not filled', 'WITHHELD'],
  ['not known', 'WITHHELD'],
  ['no quote', 'RECORD_NOT_SAVED'],
] as const;

for (const [state, refusal] of HIDING_AN_ORDER) {
  test(`a withheld line never frees: after ${state} with ${refusal} the next pass asks what the first asked`, () =>
    Bench.use(async (bench) => {
      bench.answers(endsAs(state, refusal), NO_QUOTE);
      const { out } = await bench.pass(FAVORITE);
      assert.deepEqual([out[0]?.done, out[0]?.reason, out[0]?.status], ['ran take', null, 'fixed']);
      bench.board = movedPistonsBoard();
      await bench.pass(FAVORITE);
      assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, FIRST_ASKED]);
    }));
}

test('a withheld line never frees, the control: no quote with no refusal is free, and is asked at the new line', () =>
  Bench.use(async (bench) => {
    bench.answers(endsAs('no quote', null));
    assert.equal((await bench.pass(FAVORITE)).out[0]?.status, 'free');
    bench.board = movedPistonsBoard();
    await bench.pass(FAVORITE);
    assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, ASKED_ONCE_MOVED]);
  }));

for (const state of ['filled', 'started']) {
  test(`a withheld line never frees, the control: ${state} with WITHHELD is final`, () =>
    Bench.use(async (bench) => {
      bench.answers(endsAs(state, 'WITHHELD'));
      assert.equal((await bench.pass(FAVORITE)).out[0]?.status, 'final');
      assert.deepEqual((await bench.pass(FAVORITE)).out.map(({ done }) => done), ['final already']);
      assert.equal(bench.calls().length, 1);
    }));
}

const NO_PERMISSION = 0o000;
const ownerCanBeRefused = {
  skip: process.platform !== 'linux' ? 'this system has no such file' : process.getuid?.() === 0 ? 'root reads every file' : false,
};

const CANNOT_BE_READ: { name: string; options: { skip: string | boolean }; change: (path: string) => void }[] = [
  {
    name: 'a folder at its path',
    options: { skip: false },
    change: (path) => {
      unlinkSync(path);
      mkdirSync(path);
    },
  },
  { name: 'a file that its owner cannot read', options: ownerCanBeRefused, change: (path) => chmodSync(path, NO_PERMISSION) },
];

for (const { name, options, change } of CANNOT_BE_READ) {
  test(`a file that cannot be read, by any error: ${name} is for a person, and the pick is never decided or run`, options, () =>
    Bench.use(async (bench) => {
      await bench.pass(FAVORITE);
      assert.equal(bench.pick(FAVORITE_PICK).status, 'free');
      change(join(bench.picks, `${FAVORITE_PICK}.json`));
      const { code, out, err } = await bench.pass(['--game', BLAZERS_AT_PISTONS]);
      assert.equal(code, 0);
      assert.deepEqual(out.filter(({ pick }) => pick === FAVORITE_PICK).map(({ done, status }) => [done, status]), [['for a person', null]]);
      assert.ok(err.some((line) => line.startsWith(`${FAVORITE_PICK}: for a person: `) && line.includes('cannot be read')));
      assert.deepEqual((await bench.pass(FAVORITE)).out.map(({ done }) => done), ['for a person']);
      const later = bench.calls().slice(1).map(({ argv }) => argv[1]);
      assert.deepEqual(later, ENTRANTS.filter((id) => id !== 'baseline-favorite').map((id) => `ospex-${id}`));
    }));
}

test('a repeated ask is on the disk before its run: take finds it marked as not yet answered, and the pick fixed', () =>
  Bench.use(async (bench) => {
    bench.answers(NO_QUOTE);
    assert.equal((await bench.pass(FAVORITE)).out[0]?.status, 'free');
    await bench.pass(FAVORITE);
    assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, FIRST_ASKED]);
    const kept = bench.calls()[1]?.kept;
    assert.equal(kept?.status, 'fixed');
    assert.deepEqual(kept?.asked.map(({ side, lineTicks, answered }) => [side, lineTicks, answered]), [['home', -20, false]]);
  }));

test('a repeated ask is on the disk before its run: a pass that is killed in that run leaves the pick fixed', () =>
  Bench.use(async (bench) => {
    bench.answers(NO_QUOTE);
    assert.equal((await bench.pass(FAVORITE)).out[0]?.status, 'free');
    bench.answers({ ...NO_QUOTE, holds: true });
    const killed = bench.passInItsOwnProcess(FAVORITE);
    const end = ended(killed);
    await until('the second run', () => bench.calls().length === 2);
    killed.kill('SIGKILL');
    bench.release();
    await end;
    unlinkSync(join(bench.picks, 'pass.lock.held'));
    const { status, asked } = bench.pick(FAVORITE_PICK);
    assert.deepEqual([status, asked.map(({ answered }) => answered)], ['fixed', [false]]);

    bench.board = movedPistonsBoard();
    await bench.pass(FAVORITE);
    assert.deepEqual(bench.calls().map(askedOf), [FIRST_ASKED, FIRST_ASKED, FIRST_ASKED]);
  }));

test("what take is started with: none of the options that node gave the pass, and never --init, over a first run and a fixed pick's", () =>
  Bench.use(async (bench) => {
    bench.answers(NOT_KNOWN);
    for (const run of ['a first run', "a fixed pick's"]) {
      const pass = bench.realRun(FAVORITE);
      assert.ok(pass.spawnargs.includes('--import'));
      const { code, err } = await ended(pass);
      assert.equal(code, 0, err);
      assert.equal(bench.pick(FAVORITE_PICK).status, 'fixed', run);
    }
    const calls = bench.calls();
    assert.deepEqual(calls.map(askedOf), [FIRST_ASKED, FIRST_ASKED]);
    assert.deepEqual(calls.map(({ execArgv }) => execArgv), [[], []]);
    assert.deepEqual(calls.flatMap(({ argv }) => argv.filter((argument) => argument.startsWith('--init'))), []);
  }));

const TWENTY_MINUTES_IN_MS = 1_200_000;

test('what take is started with: the limit of a real run is twenty minutes', () =>
  Bench.use(async (bench) => {
    bench.recordLimits();
    const { code, err } = await ended(bench.realRun(FAVORITE));
    assert.equal(code, 0, err);
    assert.equal(bench.calls().length, 1);
    assert.deepEqual(bench.limits(), [String(TWENTY_MINUTES_IN_MS)]);
  }));

test("pick'em: a spread of 0 is asked with its line by all four, and the home team is the favorite", () =>
  Bench.use(async (bench) => {
    bench.board = boardWith('nba', BLAZERS_AT_PISTONS, (game) => {
      lineOf(game, 'spread').lineTicks = 0;
    });
    const { code, out } = await bench.pass(['--game', BLAZERS_AT_PISTONS]);
    assert.equal(code, 0);
    assert.deepEqual(bench.calls().slice(0, SIDE_ENTRANTS.length).map(({ argv }) => argv), [
      expectedArgv(bench.home, 'baseline-home', BLAZERS_AT_PISTONS, 'spread', 'home', '0'),
      expectedArgv(bench.home, 'baseline-away', BLAZERS_AT_PISTONS, 'spread', 'away', '0'),
      expectedArgv(bench.home, 'baseline-favorite', BLAZERS_AT_PISTONS, 'spread', 'home', '0'),
      expectedArgv(bench.home, 'baseline-underdog', BLAZERS_AT_PISTONS, 'spread', 'away', '0'),
    ]);
    assert.deepEqual(out.map(({ entrant, done }) => [entrant, done]), ENTRANTS.map((entrant) => [entrant, 'ran take']));
  }));
