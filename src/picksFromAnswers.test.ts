import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BASELINE_RULES_PARTICIPANTS } from './baselineRules.js';
import { PROVIDER_KEY_VARS } from './config.js';
import type { PassLock } from './picksMain.js';
import { ARMS } from './providers/index.js';
import type { BoardGame } from './publicBoard.js';
import {
  Bench,
  capturedBoard,
  changed,
  ended,
  ENDPOINTS,
  fileLock,
  gameOf,
  page,
  type Call,
  type League,
  type PassEnd,
  type StandInAnswer,
} from './testFixtures/picksBench.js';
import { isFileModule, namesIt, reachedFrom } from './testFixtures/sourceReader.js';

const SEARCH = 'claude-opus-5-6-search';
const PLAIN = 'claude-opus-5-6-plain';

/** Two captured games, one of each league, with the lines that the capture offers. */
const BLAZERS_AT_PISTONS = '769';
const PISTONS_SPREAD = -20;
const PISTONS_TOTAL = 2180;
const PISTONS_PAGE_BLOCK = '99793891';
const STARS_AT_CANADIENS = '778';
const STARS_SPREAD = 15;
const STARS_TOTAL = 55;

/** The block that the made-up answers say the model was shown. It is not the block of the captured board. */
const SHOWN = { number: '99793000', hash: `0x${'cd'.repeat(32)}`, time: '1798390000' };

const ORDER = { hash: `0x${'ab'.repeat(32)}`, oddsTick: 200 };
const FILLED: StandInAnswer = { result: { state: 'filled', order: ORDER, filled: '10000' } };
const NOT_KNOWN: StandInAnswer = { result: { state: 'not known', refusal: 'DEADLINE', order: ORDER } };
const NO_QUOTE: StandInAnswer = { result: { state: 'no quote' } };

const NO_ANSWER = 'there is no kept answer for this market';
const NOT_USABLE = 'its kept answer cannot be read, or does not fit its name or its market';

interface Answer {
  version: string;
  entrant: string;
  game: string;
  market: string;
  side: string | null;
  lineTicks: number;
  block: typeof SHOWN;
}

const answerOf = (entrant: string, game: string, market: string, side: string | null, lineTicks: number): Answer => ({
  version: 'kept-answer-v1',
  entrant,
  game,
  market,
  side,
  lineTicks,
  block: SHOWN,
});

const nameOf = ({ entrant, game, market }: Pick<Answer, 'entrant' | 'game' | 'market'>): string => `${entrant}.${game}.${market}`;

/** Puts a text under the home folder of a bench, as the file of one answer. */
function keepText(bench: Bench, name: string, text: string, folder = 'answers'): void {
  mkdirSync(join(bench.home, folder), { recursive: true });
  writeFileSync(join(bench.home, folder, `${name}.json`), text);
}

function keep(bench: Bench, ...answers: Answer[]): void {
  for (const answer of answers) keepText(bench, nameOf(answer), JSON.stringify(answer));
}

const passOf = (bench: Bench, entrant: string, game: string): Promise<PassEnd> => bench.pass(['--game', game, '--entrant', entrant]);
const namesAsked = (bench: Bench): (string | undefined)[] => bench.calls().map(({ argv }) => argv[argv.indexOf('--decision') + 1]);

function expectedArgv(bench: Bench, { entrant, game, market }: Answer, side: string, line: string | null): string[] {
  const account = ['take', `ospex-${entrant}`, '--game', game, '--market', market, '--side', side];
  const bet = [...(line === null ? [] : ['--line-ticks', line]), '--stake', '0.01', '--decision', `${entrant}.${game}.${market}`];
  return [...account, ...bet, '--keystores', join(bench.home, 'agents-keystores')];
}

/** What a pass said of each pick that it did not bet: its name, what was done and the reason. */
const noBets = ({ out }: PassEnd): unknown[][] => out.filter(({ done }) => done === 'no bet').map(({ pick, reason }) => [pick, reason]);

/** The captured board, with one market of one game moved to another line. */
function moveLine(bench: Bench, league: League, id: string, market: string, lineTicks: number): void {
  changeMarket(bench, league, id, market, (line) => {
    line.lineTicks = lineTicks;
  });
}

type MarketLine = Extract<BoardGame['markets'], { shown: true }>['value']['markets'][number];

function changeMarket(bench: Bench, league: League, id: string, market: string, change: (line: MarketLine) => void): void {
  const board = capturedBoard();
  board[league][0] = page(
    changed(league, (listing) => {
      const { markets } = gameOf(listing, id);
      assert.ok(markets.shown);
      const line = markets.value.markets.find((each) => each.market === market);
      assert.ok(line);
      change(line);
    }),
  );
  bench.board = board;
}

const pistonsAnswers = (entrant: string): [Answer, Answer] => [
  answerOf(entrant, BLAZERS_AT_PISTONS, 'spread', 'away', PISTONS_SPREAD),
  answerOf(entrant, BLAZERS_AT_PISTONS, 'total', 'under', PISTONS_TOTAL),
];
const starsAnswers = (entrant: string): [Answer, Answer] => [
  answerOf(entrant, STARS_AT_CANADIENS, 'moneyline', 'home', 0),
  answerOf(entrant, STARS_AT_CANADIENS, 'total', 'over', STARS_TOTAL),
];

const EVERY_OPEN_GAME = ['--every-open-game'];

/** The captured board with the two games alone, and the settings that a pass over every open game needs. */
function openTwoGames(bench: Bench): void {
  const listing = (league: League, id: string) => [
    page(
      changed(league, (listed) => {
        delete listed.next;
        listed.games = [gameOf(listed, id)];
      }),
    ),
  ];
  bench.board = { nba: listing('nba', BLAZERS_AT_PISTONS), nhl: listing('nhl', STARS_AT_CANADIENS) };
  bench.environment = ENDPOINTS;
}

for (const entrant of [SEARCH, PLAIN]) {
  test(`from a kept answer: both markets of an NBA game are placed as ${entrant} answered them`, () =>
    Bench.use(async (bench) => {
      const [spread, total] = pistonsAnswers(entrant);
      keep(bench, spread, total);
      const { code, out } = await passOf(bench, entrant, BLAZERS_AT_PISTONS);
      assert.equal(code, 0);
      assert.deepEqual(bench.calls().map(({ argv }) => argv), [
        expectedArgv(bench, spread, 'away', '-20'),
        expectedArgv(bench, total, 'under', '2180'),
      ]);
      assert.deepEqual(out.map(({ pick, done, status }) => [pick, done, status]), [
        [`${entrant}.769.spread`, 'ran take', 'free'],
        [`${entrant}.769.total`, 'ran take', 'free'],
      ]);
      for (const { env } of bench.calls()) {
        assert.equal(env.OSPEX_TAKE_PASSWORD_FILE, join(bench.home, 'secrets', `ospex-${entrant}.password`));
        assert.equal(env.OSPEX_TAKE_STATE, join(bench.home, `take-ospex-${entrant}`));
      }
    }));

  test(`from a kept answer: both markets of an NHL game are placed as ${entrant} answered them`, () =>
    Bench.use(async (bench) => {
      const [moneyline, total] = starsAnswers(entrant);
      keep(bench, moneyline, total);
      await passOf(bench, entrant, STARS_AT_CANADIENS);
      assert.deepEqual(bench.calls().map(({ argv }) => argv), [
        expectedArgv(bench, moneyline, 'home', null),
        expectedArgv(bench, total, 'over', '55'),
      ]);
    }));
}

test('from a kept answer: the pick is on the disk before its run, with the block that the model was shown and the line as offered', () =>
  Bench.use(async (bench) => {
    keep(bench, ...pistonsAnswers(SEARCH));
    await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    const kept = bench.calls()[0]?.kept;
    const asked = kept?.asked[0];
    assert.deepEqual([kept?.decision, kept?.status, asked?.answered], ['claude-opus-5-6-search.769.spread', 'fixed', false]);
    assert.deepEqual([asked?.side, asked?.lineTicks, asked?.rules, asked?.board.block], ['away', PISTONS_SPREAD, 'kept-answer-v1', SHOWN]);
    const offered = asked?.board.line.page;
    assert.ok(offered?.shown);
    assert.equal(offered.value.block.number, PISTONS_PAGE_BLOCK);
  }));

test('from a kept answer: any other field of its file is ignored, and none of it is printed or kept', () =>
  Bench.use(async (bench) => {
    const mark = 'a-made-up-mark';
    const [spread] = pistonsAnswers(SEARCH);
    keepText(bench, nameOf(spread), JSON.stringify({ ...spread, why: mark, tries: [{ body: mark }], lineTicksShown: 5 }));
    const { out, err } = await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    assert.deepEqual(namesAsked(bench), [nameOf(spread)]);
    assert.equal([JSON.stringify(out), ...err, bench.pickText(nameOf(spread))].join('\n').includes(mark), false);
  }));

test('market by market: one answered market is placed, and the other one at the pass that finds its answer', () =>
  Bench.use(async (bench) => {
    const [spread, total] = pistonsAnswers(PLAIN);
    bench.answers(FILLED);
    keep(bench, total);
    const first = await passOf(bench, PLAIN, BLAZERS_AT_PISTONS);
    assert.deepEqual([first.code, noBets(first)], [0, [[nameOf(spread), NO_ANSWER]]]);
    assert.deepEqual(namesAsked(bench), [nameOf(total)]);
    keep(bench, spread);
    await passOf(bench, PLAIN, BLAZERS_AT_PISTONS);
    assert.deepEqual(namesAsked(bench), [nameOf(total), nameOf(spread)]);
  }));

const NO_ANSWERS_KEPT: Record<string, (bench: Bench) => void> = {
  'no folder of answers': () => undefined,
  'an empty folder of answers': (bench) => mkdirSync(join(bench.home, 'answers')),
  "the other entrant's answers alone": (bench) => keep(bench, ...pistonsAnswers(PLAIN)),
  "another game's answers alone": (bench) => keep(bench, ...starsAnswers(SEARCH)),
  "answers in the picks' own folder": (bench) => {
    for (const answer of pistonsAnswers(PLAIN)) keepText(bench, nameOf(answer), JSON.stringify(answer), 'picks');
  },
};

for (const [name, arrange] of Object.entries(NO_ANSWERS_KEPT)) {
  test(`never a bet with no kept answer: ${name}`, () =>
    Bench.use(async (bench) => {
      arrange(bench);
      const end = await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      assert.deepEqual([end.code, bench.calls()], [0, []]);
      assert.deepEqual(noBets(end), [
        [`${SEARCH}.769.spread`, NO_ANSWER],
        [`${SEARCH}.769.total`, NO_ANSWER],
      ]);
      assert.deepEqual([bench.pick(`${SEARCH}.769.spread`).status, bench.pick(`${SEARCH}.769.total`).asked], ['free', []]);
    }));
}

test("never a bet with no kept answer: an answer that gives no pick is that model's answer, and says so", () =>
  Bench.use(async (bench) => {
    const [spread, total] = pistonsAnswers(SEARCH);
    keep(bench, { ...spread, side: null }, total);
    const end = await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    assert.deepEqual(noBets(end), [[nameOf(spread), 'the model gave no pick']]);
    assert.deepEqual(namesAsked(bench), [nameOf(total)]);
  }));

const MOVED = [
  { market: 'spread', to: -25, other: 'total' },
  { market: 'spread', to: 20, other: 'total' },
  { market: 'total', to: 2185, other: 'spread' },
  { market: 'total', to: 2175, other: 'spread' },
];

for (const { market, to, other } of MOVED) {
  test(`never at another line: the ${market} at ${to} is not bet, and is once the line that the model was shown is back`, () =>
    Bench.use(async (bench) => {
      bench.answers(FILLED);
      keep(bench, ...pistonsAnswers(SEARCH));
      moveLine(bench, 'nba', BLAZERS_AT_PISTONS, market, to);
      const shown = market === 'spread' ? PISTONS_SPREAD : PISTONS_TOTAL;
      const end = await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      const reason = `the model was shown the line ${shown}, and the line is now ${to}, in tenths of a point`;
      assert.deepEqual([end.code, noBets(end)], [0, [[`${SEARCH}.769.${market}`, reason]]]);
      assert.deepEqual(namesAsked(bench), [`${SEARCH}.769.${other}`]);
      bench.board = capturedBoard();
      await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      assert.deepEqual(namesAsked(bench), [`${SEARCH}.769.${other}`, `${SEARCH}.769.${market}`]);
      assert.deepEqual(bench.calls()[1]?.argv.slice(8, 10), ['--line-ticks', String(shown)]);
    }));
}

test('never at another line: nor where the board does not show the market whole', () =>
  Bench.use(async (bench) => {
    keep(bench, ...pistonsAnswers(SEARCH));
    changeMarket(bench, 'nba', BLAZERS_AT_PISTONS, 'spread', ({ sides }) => {
      delete sides.home;
    });
    const end = await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    assert.deepEqual(noBets(end), [[`${SEARCH}.769.spread`, 'no line is priced whole on both sides']]);
    assert.deepEqual(namesAsked(bench), [`${SEARCH}.769.total`]);
  }));

const WRONG_SIDES = [
  answerOf(SEARCH, BLAZERS_AT_PISTONS, 'spread', 'over', PISTONS_SPREAD),
  answerOf(SEARCH, BLAZERS_AT_PISTONS, 'spread', 'under', PISTONS_SPREAD),
  answerOf(SEARCH, BLAZERS_AT_PISTONS, 'total', 'home', PISTONS_TOTAL),
  answerOf(SEARCH, BLAZERS_AT_PISTONS, 'total', 'away', PISTONS_TOTAL),
  answerOf(SEARCH, STARS_AT_CANADIENS, 'moneyline', 'over', 0),
  answerOf(SEARCH, STARS_AT_CANADIENS, 'moneyline', 'under', 0),
  answerOf(SEARCH, BLAZERS_AT_PISTONS, 'spread', 'Detroit Pistons', PISTONS_SPREAD),
];

test('never a side that does not fit its market: each wrong pair is no bet', () =>
  Bench.use(async (bench) => {
    for (const answer of WRONG_SIDES) {
      keep(bench, answer);
      const end = await passOf(bench, SEARCH, answer.game);
      const said = noBets(end).filter(([pick]) => pick === nameOf(answer));
      assert.deepEqual([end.code, said], [0, [[nameOf(answer), NOT_USABLE]]], `${answer.market} ${answer.side}`);
    }
    assert.deepEqual(bench.calls(), []);
  }));

const NOT_THE_LEAGUES = [
  answerOf(SEARCH, STARS_AT_CANADIENS, 'spread', 'home', STARS_SPREAD),
  answerOf(SEARCH, BLAZERS_AT_PISTONS, 'moneyline', 'home', 0),
];

for (const answer of NOT_THE_LEAGUES) {
  test(`never a market that is not the league's: a kept ${answer.market} of game ${answer.game}, at the line that the board offers`, () =>
    Bench.use(async (bench) => {
      keep(bench, answer);
      const { code, out } = await passOf(bench, SEARCH, answer.game);
      assert.deepEqual([code, bench.calls()], [0, []]);
      assert.deepEqual(out.filter(({ market }) => market === answer.market), []);
      assert.equal(existsSync(join(bench.picks, `${nameOf(answer)}.json`)), false);
    }));
}

const [GOOD] = pistonsAnswers(SEARCH);
const without = (field: keyof Answer): string => JSON.stringify({ ...GOOD, [field]: undefined });
const NOT_USABLE_TEXTS: Record<string, string> = {
  'cut off half-way': JSON.stringify(GOOD).slice(0, 90),
  'cut off by its last brace': JSON.stringify(GOOD).slice(0, -1),
  empty: '',
  'not an object': 'null',
  'a list': JSON.stringify([GOOD]),
  'of another version': JSON.stringify({ ...GOOD, version: 'kept-answer-v2' }),
  'of no version': without('version'),
  "another entrant's": JSON.stringify({ ...GOOD, entrant: PLAIN }),
  "another game's": JSON.stringify({ ...GOOD, game: STARS_AT_CANADIENS }),
  "another market's": JSON.stringify({ ...GOOD, market: 'moneyline' }),
  'with no side': without('side'),
  'with no line': without('lineTicks'),
  'with its line as a text': JSON.stringify({ ...GOOD, lineTicks: '-20' }),
  'with its line in points': JSON.stringify({ ...GOOD, lineTicks: -2.5 }),
  'with no block': without('block'),
};

for (const [name, text] of Object.entries(NOT_USABLE_TEXTS)) {
  test(`never from an answer that cannot be used (${name}), and the control: the same file whole is placed`, () =>
    Bench.use(async (bench) => {
      keepText(bench, nameOf(GOOD), text);
      const end = await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      assert.deepEqual([end.code, bench.calls()], [0, []]);
      assert.deepEqual(noBets(end)[0], [nameOf(GOOD), NOT_USABLE]);
      assert.equal(bench.pick(nameOf(GOOD)).status, 'free');
      keep(bench, GOOD);
      await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      assert.deepEqual(namesAsked(bench), [nameOf(GOOD)]);
    }));
}

/**
 * The paths under a bench's home folder, those of its picks aside, that this process hands to a synchronous call on
 * files while something runs.
 */
async function pathsUsed(bench: Bench, run: () => Promise<unknown>): Promise<string[]> {
  const used = new Set<string>();
  const real = Object.entries(fs).flatMap(([name, value]): [string, Function][] =>
    name.endsWith('Sync') && typeof value === 'function' ? [[name, value]] : [],
  );
  for (const [name, call] of real) {
    Object.assign(fs, {
      [name]: (...args: unknown[]): unknown => {
        if (String(args[0]).startsWith(bench.home)) used.add(String(args[0]).slice(bench.home.length + 1).split(sep).join('/'));
        return Reflect.apply(call, fs, args);
      },
    });
  }
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    Object.assign(fs, Object.fromEntries(real));
    syncBuiltinESMExports();
  }
  return [...used].filter((path) => path !== '' && !path.startsWith('picks')).sort();
}

const BASELINE_HOME_AWAY = answerOf('baseline-home', BLAZERS_AT_PISTONS, 'spread', 'away', PISTONS_SPREAD);

for (const named of [[], ['--entrant', 'baseline-home']]) {
  const how = named.length === 0 ? 'a plain run' : 'a run for one of the six';
  test(`never without a model's entrant named: ${how} reads no kept answer and places no model's pick`, () =>
    Bench.use(async (bench) => {
      const argv = ['--game', BLAZERS_AT_PISTONS, ...named];
      await bench.pass(argv);
      const asked = bench.calls().map((call) => call.argv);
      const files = readdirSync(bench.picks).sort();
      assert.equal(asked.length, named.length === 0 ? 6 : 1);
      keep(bench, ...pistonsAnswers(SEARCH), ...pistonsAnswers(PLAIN), BASELINE_HOME_AWAY);
      const used = await pathsUsed(bench, () => bench.pass(argv));
      assert.deepEqual(bench.calls().slice(asked.length).map((call) => call.argv), asked);
      assert.deepEqual(readdirSync(bench.picks).sort(), files);
      assert.deepEqual(used, []);
    }));
}

test("never in a pass over every open game: with both models' answers there for each game, it opens none and places the picks of the six alone", () =>
  Bench.use(async (bench) => {
    openTwoGames(bench);
    for (const entrant of [SEARCH, PLAIN]) keep(bench, ...pistonsAnswers(entrant), ...starsAnswers(entrant));
    const used = await pathsUsed(bench, () => bench.pass(EVERY_OPEN_GAME));
    const placed = [BLAZERS_AT_PISTONS, STARS_AT_CANADIENS].flatMap((game) => BASELINE_RULES_PARTICIPANTS.map((entrant) => `${entrant}.${game}`));
    assert.deepEqual(namesAsked(bench).map((name) => name?.split('.').slice(0, 2).join('.')).sort(), placed.sort());
    assert.deepEqual(used, []);
    assert.equal(readdirSync(bench.picks).filter((name) => name.endsWith('.json')).length, placed.length);
    for (const entrant of [SEARCH, PLAIN]) await passOf(bench, entrant, BLAZERS_AT_PISTONS);
    assert.equal(bench.calls().length, placed.length + 4);
  }));

test("never another entrant's: a run for a model's entrant decides and runs nothing for the other one or for the six", () =>
  Bench.use(async (bench) => {
    keep(bench, ...pistonsAnswers(SEARCH), ...pistonsAnswers(PLAIN));
    const { out } = await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    const names = [`${SEARCH}.769.spread`, `${SEARCH}.769.total`];
    assert.deepEqual([out.map(({ pick }) => pick), namesAsked(bench)], [names, names]);
    assert.deepEqual(readdirSync(bench.picks).sort(), names.map((name) => `${name}.json`));
  }));

test('never from trials: an answer there is not found, and of the answers a pass looks for its own two and nothing else', () =>
  Bench.use(async (bench) => {
    const [spread, total] = pistonsAnswers(SEARCH);
    for (const folder of ['trials', 'answers/trials']) keepText(bench, nameOf(spread), JSON.stringify(spread), folder);
    keep(bench, total);
    const used = await pathsUsed(bench, () => passOf(bench, SEARCH, BLAZERS_AT_PISTONS));
    assert.deepEqual(namesAsked(bench), [nameOf(total)]);
    assert.deepEqual(used, [
      `answers/${nameOf(spread)}.json`,
      `answers/${nameOf(total)}.json`,
    ]);
  }));

test('never written: the kept answers are the same files with the same bytes after every kind of pass', () =>
  Bench.use(async (bench) => {
    const [spread, total] = pistonsAnswers(SEARCH);
    keep(bench, spread, total);
    const folder = join(bench.home, 'answers');
    const state = (): unknown[] =>
      readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), 'utf8'), statSync(join(folder, name)).mtimeMs]);
    const before = state();
    for (const ending of [NO_QUOTE, NOT_KNOWN, FILLED, FILLED]) {
      bench.answers(ending);
      await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    }
    assert.deepEqual(state(), before);
    assert.deepEqual(readdirSync(bench.home).sort(), ['answers', 'picks']);
  }));

const PROVIDER_KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'XAI_API_KEY'];

const KEY_MARK = 'a-made-up-key';
const madeUpKeys = (names: string[]): Record<string, string> => Object.fromEntries(names.map((name) => [name, `${KEY_MARK}-${name}`]));
const keyRefusal = (names: string[]): string =>
  `picks does not run with a provider's key in its environment. Run it from one without ${names.join(', ')}. Nothing was run.`;
const notToBeLocked = (): PassLock => {
  throw new Error('the lock was asked for');
};

const EACH_RUN = [
  { how: 'a plain run', argv: ['--game', BLAZERS_AT_PISTONS], bets: 6 },
  { how: 'a run for one of the six', argv: ['--game', BLAZERS_AT_PISTONS, '--entrant', 'baseline-home'], bets: 1 },
  { how: "a run for a model's entrant", argv: ['--game', BLAZERS_AT_PISTONS, '--entrant', SEARCH], bets: 2 },
  { how: 'a pass over every open game', argv: EVERY_OPEN_GAME, bets: 12 },
];

for (const { how, argv, bets } of EACH_RUN) {
  test(`never with a provider's key: ${how} ends with the key's name and touches nothing, and the control: without one it asks`, () =>
    Bench.use(async (bench) => {
      openTwoGames(bench);
      const state = (): unknown[] => [
        [...bench.requests],
        namesAsked(bench),
        readdirSync(bench.picks).map((name) => [name, readFileSync(join(bench.picks, name), 'utf8')]),
      ];
      bench.answers(NOT_KNOWN);
      keep(bench, ...pistonsAnswers(SEARCH));
      await bench.pass(argv);
      const asked = namesAsked(bench);
      assert.equal(asked.length, bets);
      const before = state();
      for (const name of PROVIDER_KEYS) {
        bench.environment = { ...ENDPOINTS, ...madeUpKeys([name]) };
        assert.deepEqual(await bench.pass(argv, { lock: notToBeLocked }), { code: 1, out: [], err: [keyRefusal([name])] });
        assert.deepEqual(state(), before);
      }
      bench.environment = { ...ENDPOINTS, ...Object.fromEntries(PROVIDER_KEYS.map((name) => [name, ' '])) };
      assert.equal((await bench.pass(argv)).code, 0);
      assert.deepEqual(namesAsked(bench), [...asked, ...asked]);
    }));
}

test("never with a provider's key: a process of its own ends the same way and names each key, and the control: without them it asks", () =>
  Bench.use(async (bench) => {
    const argv = ['--game', BLAZERS_AT_PISTONS, '--entrant', SEARCH];
    keep(bench, ...pistonsAnswers(SEARCH));
    const names = ['ANTHROPIC_API_KEY', 'XAI_API_KEY'];
    bench.environment = madeUpKeys(names);
    assert.deepEqual(await ended(bench.realRun(argv)), { code: 1, out: '', err: `${keyRefusal(names)}\n` });
    assert.deepEqual([bench.requests, bench.calls(), readdirSync(bench.picks)], [[], [], []]);
    bench.environment = {};
    const { code, err } = await ended(bench.realRun(argv));
    assert.equal(code, 0, err);
    assert.equal(bench.calls().length, 2);
  }));

test("never with a provider's key: each key that a model of this repo is called with is one that stops picks", () => {
  assert.deepEqual([...PROVIDER_KEY_VARS].sort(), [...PROVIDER_KEYS].sort());
  assert.deepEqual(ARMS.map(({ credentialEnvVar }) => credentialEnvVar).filter((name) => !PROVIDER_KEYS.includes(name)), []);
});

test("never a provider's key: with each one set once a pass has begun, none reaches take, an output or a file, and take is all that runs", () =>
  Bench.use(async (bench) => {
    const lock = (path: string): PassLock => {
      Object.assign(process.env, madeUpKeys(PROVIDER_KEYS));
      return fileLock(path);
    };
    keep(bench, ...pistonsAnswers(SEARCH));
    const { out, err } = await bench.pass(['--game', BLAZERS_AT_PISTONS, '--entrant', SEARCH], { lock });
    const calls: Call[] = bench.calls();
    assert.deepEqual(calls.map(({ argv }) => argv[0]), ['take', 'take']);
    assert.deepEqual(calls.flatMap(({ env }) => PROVIDER_KEYS.filter((name) => name in env)), []);
    const texts = readdirSync(bench.picks).map((name) => readFileSync(join(bench.picks, name), 'utf8'));
    assert.equal([JSON.stringify(out), JSON.stringify(calls), ...err, ...texts].join('\n').includes(KEY_MARK), false);
  }));

test("never a provider: by the source, picks brings in nothing that calls one, and names its keys in one list alone", () => {
  const source = dirname(fileURLToPath(import.meta.url));
  const reached = reachedFrom('picksMain.ts', (file) => readFileSync(join(source, file), 'utf8'));
  assert.deepEqual([...reached.keys()].filter((file) => file.startsWith('providers/')), []);
  for (const name of PROVIDER_KEYS) {
    assert.deepEqual([...reached].filter(([, read]) => namesIt(read, name)).map(([file]) => file), ['config.ts'], name);
  }
  assert.deepEqual(reached.get('keptAnswer.ts')?.modules.filter(isFileModule), []);
});

const TURNED: Record<string, (bench: Bench) => void> = {
  'the answer is turned to the other side': (bench) => keep(bench, { ...GOOD, side: 'home' }),
  'the answer is gone': (bench) => rmSync(join(bench.home, 'answers'), { recursive: true }),
  'the answer is cut off': (bench) => keepText(bench, nameOf(GOOD), '{'),
  'the line has moved, and the answer with it': (bench) => {
    keep(bench, { ...GOOD, side: 'home', lineTicks: 35 });
    moveLine(bench, 'nba', BLAZERS_AT_PISTONS, 'spread', 35);
  },
};

for (const [name, turn] of Object.entries(TURNED)) {
  test(`never a second bet: a filled pick is not run again when ${name}`, () =>
    Bench.use(async (bench) => {
      bench.answers(FILLED);
      keep(bench, GOOD);
      await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      turn(bench);
      const { out } = await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      assert.deepEqual([out[0]?.pick, out[0]?.done], [nameOf(GOOD), 'final already']);
      assert.deepEqual(namesAsked(bench), [nameOf(GOOD)]);
    }));

  test(`never a second bet: a fixed pick is asked with what was asked before when ${name}`, () =>
    Bench.use(async (bench) => {
      bench.answers(NOT_KNOWN);
      keep(bench, GOOD);
      await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      turn(bench);
      await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
      const asked = expectedArgv(bench, GOOD, 'away', '-20');
      assert.deepEqual(bench.calls().map(({ argv }) => argv), [asked, asked]);
    }));
}

test("asked again as a rule's pick is: after no quote the pick is free, and the next pass places it from the same answer", () =>
  Bench.use(async (bench) => {
    bench.answers(NO_QUOTE, FILLED);
    keep(bench, GOOD);
    await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    assert.equal(bench.pick(nameOf(GOOD)).status, 'free');
    await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    const asked = expectedArgv(bench, GOOD, 'away', '-20');
    assert.deepEqual(bench.calls().map(({ argv }) => argv), [asked, asked]);
    assert.equal(bench.pick(nameOf(GOOD)).status, 'final');
  }));

test('asked again from another answer with the same side and line: its one entry keeps the block of the first one', () =>
  Bench.use(async (bench) => {
    bench.answers(NO_QUOTE, FILLED);
    keep(bench, GOOD);
    await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    const first = bench.pick(nameOf(GOOD)).asked[0];
    keep(bench, { ...GOOD, block: { ...SHOWN, number: '99793500' } });
    await passOf(bench, SEARCH, BLAZERS_AT_PISTONS);
    const { status, asked } = bench.pick(nameOf(GOOD));
    assert.deepEqual([status, asked.length, asked[0]?.endings.length], ['final', 1, 2]);
    assert.deepEqual([asked[0]?.board, asked[0]?.firstSeen], [first?.board, first?.firstSeen]);
    assert.deepEqual(asked[0]?.board.block, SHOWN);
  }));

test('its arguments: an entrant that is not known is refused, with the names that are', () =>
  Bench.use(async (bench) => {
    keep(bench, ...pistonsAnswers('claude-opus-5-6'));
    for (const entrant of ['claude-opus-5-6', `${SEARCH} `, SEARCH.toUpperCase(), `../${SEARCH}`]) {
      const { code, out, err } = await bench.pass([`--game=${BLAZERS_AT_PISTONS}`, `--entrant=${entrant}`]);
      assert.deepEqual([code, out], [1, []], entrant);
      assert.match(err.join('\n'), /^--entrant must be one of: baseline-home, .*, claude-opus-5-6-search, claude-opus-5-6-plain\. Nothing was run\.$/);
    }
    const { code, err } = await bench.pass([...EVERY_OPEN_GAME, '--entrant', SEARCH]);
    assert.deepEqual([code, err.length], [1, 1]);
    assert.match(err.join(), /^usage: .*\nNothing was run\.$/);
    assert.deepEqual([bench.calls(), bench.requests], [[], []]);
  }));
