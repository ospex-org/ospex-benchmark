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
import { readPrompt } from './promptFile.js';
import type { BoardGame } from './publicBoard.js';
import { ask, EACH_STRUCK_OUT, escaped, EVERY_KEY, KEYS, PART_OF_A_KEY, PLAIN, PROMPTS, scored, SEARCH, STRUCK_OUT, type AskEnd } from './testFixtures/askBench.js';
import { pathsUsed } from './testFixtures/pathsUsed.js';
import { Bench, capturedBoard, changed, ended, gameOf, page, type League, type Listing } from './testFixtures/picksBench.js';
import { namesIt, reachedFrom } from './testFixtures/sourceReader.js';

const SOURCE = dirname(fileURLToPath(import.meta.url));

const BLAZERS_AT_PISTONS = '769';
const STARS_AT_CANADIENS = '778';
const START_OF_2100 = '4102444800';
const CAPTURED: [League, string][] = (['nba', 'nhl'] as const).flatMap((league) =>
  (capturedBoard()[league][0]?.body as { value: Listing }).value.games.map(({ gameId }): [League, string] => [league, gameId]),
);

const PISTONS_INPUT = {
  league: 'nba',
  home: 'Detroit Pistons',
  away: 'Portland Trail Blazers',
  start: '2026-12-28T00:00:00Z',
  read: { time: '2026-12-27T18:32:47Z', block: '99793890' },
  markets: {
    spread: {
      ours: { line: { home: -2, away: 2 }, price: { home: -105, away: -102 } },
      outside: { line: { home: -2, away: 2 }, price: { home: -111, away: -108 }, changed: '2026-12-27T18:29:50Z' },
    },
    total: {
      ours: { line: 218, price: { over: -104, under: -104 } },
      outside: { line: 218, price: { over: -110, under: -110 }, changed: '2026-12-27T15:29:45Z' },
    },
  },
  notebook: { version: 'none' },
  sheet: { version: 'none' },
};
const CANADIENS_MARKETS = {
  moneyline: {
    ours: { price: { home: 109, away: -118 } },
    outside: { price: { home: 106, away: -122 }, changed: '2026-12-27T17:19:51Z' },
  },
  total: {
    ours: { line: 5.5, price: { over: 107, under: -115 } },
    outside: { line: 5.5, price: { over: 103, under: -121 }, changed: '2026-12-27T17:19:52Z' },
  },
};

const show = (bench: Bench, game: string, entrant = SEARCH, over: Partial<AskWorld> = {}): Promise<AskEnd> =>
  ask(bench, ['--game', game, '--entrant', entrant, '--show'], over);

const inputOf = ({ out }: AskEnd): Record<string, unknown> => JSON.parse(out.at(-1) ?? '') as Record<string, unknown>;
const marketsIn = (end: AskEnd): string[] => Object.keys(inputOf(end).markets as object);

function keepAnswer(bench: Bench, name: string, text = '{}'): void {
  mkdirSync(join(bench.home, 'answers'), { recursive: true });
  writeFileSync(join(bench.home, 'answers', `${name}.json`), text);
}

function changeGame(bench: Bench, league: League, id: string, change: (game: BoardGame) => void): void {
  bench.board = capturedBoard();
  bench.board[league][0] = page(changed(league, (listing) => change(gameOf(listing, id))));
}

test('what is sent: the prompt by its name, version and SHA-256, the settings of the call, and the input of an NBA game, whole', () =>
  Bench.use(async (bench) => {
    const end = await show(bench, BLAZERS_AT_PISTONS);
    const sha256 = createHash('sha256').update(readFileSync(join(PROMPTS, 'full-draft-1.txt'))).digest('hex');
    assert.deepEqual([end.code, end.err], [0, []]);
    assert.deepEqual(end.out, [
      `prompt full-draft-1.txt, version draft-1, SHA-256 ${sha256}`,
      'model claude-opus-5-6, effort medium, at most 32000 tokens out, search on, at most 5 times',
      JSON.stringify(PISTONS_INPUT, null, 2),
    ]);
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

const GAME_PATHS = ['league', 'home', 'away', 'start', 'read.time', 'read.block'];
const PLACES = ['notebook.version', 'sheet.version'];
const pathsOf = (market: string, sides: string[], line: string[]): string[] =>
  ['ours', 'outside'].flatMap((whose) => [
    ...line.map((path) => `markets.${market}.${whose}.${path}`),
    ...sides.map((side) => `markets.${market}.${whose}.price.${side}`),
    ...(whose === 'outside' ? [`markets.${market}.outside.changed`] : []),
  ]);
const TOTAL_PATHS = pathsOf('total', ['over', 'under'], ['line']);
const LEAGUE_PATHS: Record<League, string[]> = {
  nba: [...GAME_PATHS, ...pathsOf('spread', ['home', 'away'], ['line.home', 'line.away']), ...TOTAL_PATHS, ...PLACES],
  nhl: [...GAME_PATHS, ...pathsOf('moneyline', ['home', 'away'], []), ...TOTAL_PATHS, ...PLACES],
};

test('never a field beyond those named, and never another input for the other way of entering: every captured game', () =>
  Bench.use(async (bench) => {
    assert.equal(CAPTURED.length, 17);
    for (const [league, game] of CAPTURED) {
      const withSearch = await show(bench, game, SEARCH);
      const plain = await show(bench, game, PLAIN);
      assert.deepEqual([withSearch.code, plain.code], [0, 0], game);
      assert.equal(plain.out[2], withSearch.out[2], game);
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

/** Ways in which the board does not offer a market whole. */
const NOT_WHOLE: Record<string, { change: (game: BoardGame, market: string) => void; why: string }> = {
  'one side has no price': {
    change: (game, market) => changeLevels(game, market, { shown: true, value: [] }),
    why: 'no line is priced whole on both sides',
  },
  'one side is not shown': {
    change: (game, market) => changeLevels(game, market, { shown: false, why: 'not-read-in-time' }),
    why: 'no line is priced whole on both sides',
  },
  'one side is not complete': {
    change: (game, market) => {
      for (const side of Object.values(linesOf(game).find((line) => line.market === market)?.sides ?? {})) side.complete = false;
    },
    why: 'no line is priced whole on both sides',
  },
  'it has two lines': {
    change: (game, market) => {
      const line = linesOf(game).find((each) => each.market === market);
      assert.ok(line);
      linesOf(game).push({ ...line, lineTicks: line.lineTicks + 10 });
    },
    why: 'more than one line is priced on both sides',
  },
};

function linesOf({ markets }: BoardGame) {
  assert.ok(markets.shown);
  return markets.value.markets;
}

function changeLevels(game: BoardGame, market: string, levels: { shown: true; value: [] } | { shown: false; why: string }): void {
  const sides = Object.values(linesOf(game).find((line) => line.market === market)?.sides ?? {});
  assert.equal(sides.length, 2);
  if (sides[0] !== undefined) sides[0].levels = levels;
}

for (const [name, { change, why }] of Object.entries(NOT_WHOLE)) {
  test(`never a market that is not offered whole: ${name}, so the other one is asked alone, and with neither nothing is`, () =>
    Bench.use(async (bench) => {
      changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => change(game, 'total'));
      const one = await show(bench, BLAZERS_AT_PISTONS);
      assert.deepEqual([one.code, marketsIn(one), one.err], [0, ['spread'], [`The total is not asked: ${why}.`]]);
      changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => {
        change(game, 'total');
        change(game, 'spread');
      });
      assert.deepEqual(await show(bench, BLAZERS_AT_PISTONS), {
        code: 1,
        out: [],
        err: [`The spread is not asked: ${why}.`, `The total is not asked: ${why}.`, 'No market of game 769 is left to ask.'],
      });
    }));
}

test('never a second ask for a market that has a kept answer: whatever that file holds, and only for its own entrant and game', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    keepAnswer(bench, `${PLAIN}.769.spread`);
    keepAnswer(bench, `${SEARCH}.770.spread`);
    keepAnswer(bench, `${SEARCH}.769.moneyline`);
    assert.deepEqual(marketsIn(await show(bench, BLAZERS_AT_PISTONS, SEARCH, over)), ['spread', 'total']);
    keepAnswer(bench, `${SEARCH}.769.spread`, 'cut o');
    const one = await show(bench, BLAZERS_AT_PISTONS, SEARCH, over);
    assert.deepEqual([one.code, marketsIn(one), one.err], [0, ['total'], ['The spread is not asked: it has a kept answer.']]);
    keepAnswer(bench, `${SEARCH}.769.total`);
    const none = await show(bench, BLAZERS_AT_PISTONS, SEARCH, over);
    assert.deepEqual([none.code, none.out, none.err.at(-1)], [1, [], 'No market of game 769 is left to ask.']);
  }));

test('a trial asks every market that is offered whole, and so does a draft: neither looks at the kept answers', () =>
  Bench.use(async (bench) => {
    for (const market of ['spread', 'total']) keepAnswer(bench, `${SEARCH}.769.${market}`);
    const argv = ['--game', BLAZERS_AT_PISTONS, '--entrant', SEARCH, '--show'];
    const kept: Partial<AskWorld>[] = [scored(bench), {}];
    for (const [over, extra] of [[kept[0], ['--trial']], [kept[1], []], [kept[1], ['--trial']]] as const) {
      let end: AskEnd | undefined;
      const used = await pathsUsed(bench.home, async () => {
        end = await ask(bench, [...argv, ...extra], over);
      });
      assert.ok(end);
      assert.deepEqual([end.code, marketsIn(end), used], [0, ['spread', 'total'], []]);
    }
  }));

test("under the agents' home a run opens the folder of the kept answers alone, and writes nothing there or elsewhere", () =>
  Bench.use(async (bench) => {
    for (const folder of ['secrets', 'agents-keystores', `take-ospex-${SEARCH}`]) {
      mkdirSync(join(bench.home, folder));
      writeFileSync(join(bench.home, folder, 'made-up.txt'), 'made up');
    }
    const over = scored(bench);
    const tree = (): string[] => readdirSync(bench.root, { recursive: true }).map(String).sort();
    const before = tree();
    const used = await pathsUsed(bench.home, () => show(bench, BLAZERS_AT_PISTONS, SEARCH, over));
    assert.deepEqual(used, [`answers/${SEARCH}.769.spread.json`, `answers/${SEARCH}.769.total.json`]);
    assert.deepEqual([tree(), bench.requests, bench.calls()], [before, ['nba'], []]);
  }));

test('a prompt that is no draft needs the home folder, to know what is answered: without one it stops, and as a trial it does not', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    bench.environment = { OSPEX_AGENTS_HOME: undefined };
    const end = await show(bench, BLAZERS_AT_PISTONS, SEARCH, over);
    assert.deepEqual(end, { code: 1, out: [], err: ['OSPEX_AGENTS_HOME must be the full path of a folder that is already there.'] });
    assert.equal((await ask(bench, ['--game', BLAZERS_AT_PISTONS, '--entrant', SEARCH, '--show', '--trial'], over)).code, 0);
    assert.equal((await show(bench, BLAZERS_AT_PISTONS)).code, 0);
  }));

test('a game that has started is not asked: not at its start, and still a second before it', () =>
  Bench.use(async (bench) => {
    const start = Date.parse(PISTONS_INPUT.start);
    assert.equal((await show(bench, BLAZERS_AT_PISTONS, SEARCH, { clock: () => start - 1000 })).code, 0);
    for (const now of [start, start + 1000]) {
      assert.deepEqual(await show(bench, BLAZERS_AT_PISTONS, SEARCH, { clock: () => now }), { code: 1, out: [], err: ['Game 769 has started.'] });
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

/** What the board can say of the outside numbers, and what a model is then shown for the spread. */
const OUTSIDE: Record<string, { reference: unknown; shown: unknown }> = {
  'none is shown': { reference: { shown: false, why: 'no-row' }, shown: null },
  'none for this market': { reference: { shown: true, value: { moneyline: null, spread: null, total: null } }, shown: null },
  'a number is missing': {
    reference: {
      shown: true,
      value: {
        moneyline: null,
        spread: { homeLine: null, awayLine: null, homeOddsAmerican: -110, awayOddsAmerican: null, changedAt: '2026-12-27T13:29:50.7-05:00' },
        total: null,
      },
    },
    shown: { line: { home: null, away: null }, price: { home: -110, away: null }, changed: '2026-12-27T18:29:50Z' },
  },
};

for (const [name, { reference, shown }] of Object.entries(OUTSIDE)) {
  test(`an outside number that the board does not have is null, and the market is still asked: ${name}`, () =>
    Bench.use(async (bench) => {
      changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => {
        game.reference = reference;
      });
      const markets = inputOf(await show(bench, BLAZERS_AT_PISTONS)).markets as typeof PISTONS_INPUT.markets;
      assert.deepEqual([markets.spread.ours, markets.spread.outside], [PISTONS_INPUT.markets.spread.ours, shown]);
    }));
}

/** Entries that cannot be read: each stops the ask, and leaves `picks` as it was. */
const UNREADABLE: Record<string, { change: (game: BoardGame) => void; words: RegExp }> = {
  'no start': { change: (game) => delete game.start, words: /another form \(start: Required\)/ },
  'a start that is no number': { change: (game) => (game.start = 'soon'), words: /another form \(start: / },
  'no teams': { change: (game) => delete game.identity, words: /another form \(identity: / },
  'teams that are not shown': { change: (game) => (game.identity = { shown: false, why: 'chain' }), words: /does not show the teams of game 769 \(chain\)/ },
  'no outside numbers at all': { change: (game) => delete game.reference, words: /another form \(reference: / },
  'an outside line as a text': {
    change: (game) => (game.reference = { shown: true, value: { moneyline: null, spread: null, total: { line: '218' } } }),
    words: /another form \(reference\.value\.total\.line: .*; reference\.value\.total\.overOddsAmerican: /,
  },
  'a price of ours that is not American': {
    change: (game) => {
      for (const { sides } of linesOf(game)) {
        for (const { levels } of Object.values(sides)) if (levels.shown && levels.value[0]) levels.value[0].priceAmerican = '1.95';
      }
    },
    words: /a price that is not an American one: 1\.95/,
  },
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
  for (const { prompt } of MODELS) assert.deepEqual([readPrompt(PROMPTS, prompt).version, readPrompt(PROMPTS, prompt).isDraft], ['draft-1', true]);
  for (const name of ['full.txt', 'full-draft.txt', 'full-draft-1-v1.txt', 'full-v0.txt', 'full-v1.md', '../full-v1.txt', 'Draft-v1.txt\n']) {
    assert.throws(() => readPrompt(PROMPTS, name), /does not end in a version/, name);
  }
});

test('the two drafts: at most 450 words, plain lines, the same words but for searching, and the limit that the entrant has', () => {
  const [full, plain] = [SEARCH, PLAIN].map((name) => {
    const model = MODELS.find(({ entrant }) => entrant === name);
    assert.ok(model);
    return { model, text: readPrompt(PROMPTS, model.prompt).text };
  });
  assert.ok(full && plain);
  for (const { text } of [full, plain]) {
    assert.ok(text.split(/\s+/).length <= 451, `${text.split(/\s+/).length}`);
    assert.match(text, /^[\x20-\x7e\n]*\n$/);
  }
  assert.deepEqual([full.model.search, plain.model.search], [{ on: true, most: 5 }, { on: false, most: 0 }]);
  assert.match(full.text, /You may search the web, at most five times\./);
  assert.match(plain.text, /you cannot search\./);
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
    });
    bench.environment = { OSPEX_AGENTS_HOME: undefined, OSPEX_TAKE_MAIN: undefined };
    const { code, out, err } = await ended(bench.askCommand(['--game', BLAZERS_AT_PISTONS, '--entrant', PLAIN, '--show']));
    assert.deepEqual([code, err], [0, '']);
    const [first, second, ...rest] = out.split('\n');
    assert.match(first ?? '', /^prompt plain-draft-1\.txt, version draft-1, SHA-256 [0-9a-f]{64}$/);
    assert.equal(second, 'model claude-opus-5-6, effort medium, at most 32000 tokens out, search off');
    assert.deepEqual(JSON.parse(rest.join('\n')), { ...PISTONS_INPUT, start: '2100-01-01T00:00:00Z' });
  }));

const runOf = (bench: Bench, ...flags: string[]): ReturnType<typeof ended> =>
  ended(bench.askCommand(['--game', BLAZERS_AT_PISTONS, '--entrant', PLAIN, ...flags]));

const openWithHome = (bench: Bench, home: string): void =>
  changeGame(bench, 'nba', BLAZERS_AT_PISTONS, (game) => {
    game.start = START_OF_2100;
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
    openWithHome(bench, EVERY_KEY);
    const shown = await runOf(bench, '--show');
    assert.deepEqual([shown.code, shown.err], [0, '']);
    assert.equal((JSON.parse(shown.out.slice(shown.out.indexOf('\n{'))) as { home: string }).home, EACH_STRUCK_OUT);
    bench.board = { ...capturedBoard(), nba: [{ status: 200, body: { shown: false, why: EVERY_KEY } }] };
    const unread = await runOf(bench, '--show');
    assert.deepEqual(unread, { code: 1, out: '', err: `The board was not read: nba: an answer was not shown (${EACH_STRUCK_OUT}).\n` });
    assert.doesNotMatch(shown.out + unread.err, PART_OF_A_KEY);
  }));

test("never a provider's key printed: a board that says them back under escapes has the whole text struck out, on both streams", () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    openWithHome(bench, escaped(EVERY_KEY));
    const shown = await runOf(bench, '--show');
    assert.deepEqual([shown.code, shown.err, shown.out.split('\n').slice(2)], [0, '', [STRUCK_OUT, '']]);
    bench.board = { ...capturedBoard(), nba: [{ status: 200, body: { shown: false, why: escaped('a-made-up-key').slice(0, 6) + EVERY_KEY.slice(1) } }] };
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
