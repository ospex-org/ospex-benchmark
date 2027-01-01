import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { requestOf, type Ask } from './ask.js';
import { keepAsk, openAskOf } from './askKeep.js';
import type { AskWorld } from './askMain.js';
import { createFile } from './durableFile.js';
import { readPrices } from './modelCost.js';
import { MODELS } from './modelEntrants.js';
import { marketNumber } from './marketNumber.js';
import { readTurn, type BodyRead } from './modelTurn.js';
import { NOT_READ_YET } from './publicRecord.js';
import {
  ANOTHER_TYPE,
  argvOf,
  ask,
  askFirst,
  AT_END,
  BLOCK,
  CANADIENS,
  CANADIENS_ANSWER,
  closing,
  COST,
  countFile,
  DRAFTED,
  EACH_STRUCK_OUT,
  escaped,
  EVERY_KEY,
  FACTS,
  filesUnder,
  forget,
  keep,
  keepFirst,
  keptOf,
  KEYS,
  LINE_ENDS,
  marketsAsked,
  MODEL_ADDRESSES,
  PART_OF_A_KEY,
  PISTONS,
  PISTONS_ANSWER,
  PLAIN,
  PLAYER,
  PROMPTS,
  provider,
  publicIn,
  readAs,
  readJson,
  scored,
  SEARCH,
  SEARCHED,
  SPREAD_ANSWER,
  SPREAD_PICK,
  STAMP,
  STAMPS,
  startOver,
  streamOf,
  STRUCK_OUT,
  TOTAL_PICK,
  USED,
  type AskEnd,
  type WholeAnswer,
} from './testFixtures/askBench.js';
import { pathsUsed } from './testFixtures/pathsUsed.js';
import { Bench, CAPTURED_AT_MS, capturedBoard, changed, gameOf, page } from './testFixtures/picksBench.js';
import { stoppedAt } from './testFixtures/stoppedAt.js';

const HOLDS_A_KEY = 'The answer of try 1 on the spread is not used: picks.spread: with the facts it makes no entry. The entry holds a key of this program.';
const HOLDS_A_SECRET =
  'There was no other try: What would be sent holds a secret of this program, or more layers of escapes than are read for one.';

const RATINGS = ['valuation', 'trend', 'consensus', 'news', 'softness'];
const NOTHING_MOVES = { valuation: 1, trend: 1, consensus: 1, news: 1, softness: 1, driver: 'none' };

/** One run that is no trial on both markets of a game, each of which gets its part of an answer. */
const askAnswered = (bench: Bench, game: string, answer: WholeAnswer, over: Partial<AskWorld> = {}): Promise<AskEnd> =>
  keep(bench, argvOf(game), { ...scored(bench), call: provider(answer).call, ...over });

const sha256Of = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

/** When the board says that each number of a game last changed, and when it last fetched it, as the captured page writes the two. */
const PISTONS_TIMES = {
  spread: { changedAt: '2026-12-27T18:29:50.717+00:00', pollCapturedAt: '2026-12-27T18:31:50.732+00:00' },
  total: { changedAt: '2026-12-27T15:29:45.798+00:00', pollCapturedAt: '2026-12-27T18:31:50.802+00:00' },
};
const CANADIENS_TIMES = {
  moneyline: { changedAt: '2026-12-27T17:19:51.946+00:00', pollCapturedAt: '2026-12-27T18:31:53.813+00:00' },
  total: { changedAt: '2026-12-27T17:19:52.194+00:00', pollCapturedAt: '2026-12-27T18:31:53.987+00:00' },
};

test('what is sent on a market: the bytes of the prompt, the input that --show prints, the model and its search, for both ways of entering', () =>
  Bench.use(async (bench) => {
    const { models, prompts, entrants } = scored(bench);
    for (const [entrant, tools] of [[SEARCH, { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }] }], [PLAIN, {}]] as const) {
      const { call, sent } = provider(SPREAD_ANSWER);
      const shown = await askFirst(bench, argvOf(PISTONS, entrant, '--show'), { models, prompts });
      await keepFirst(bench, argvOf(PISTONS, entrant), { models, prompts, entrants, call });
      await askFirst(bench, argvOf(PISTONS, entrant), { call });
      const own = entrant === SEARCH ? 'full-v1.txt' : 'plain-v1.txt';
      const files = [join(prompts, 'full-v1.txt'), join(PROMPTS, own)];
      assert.equal(sent.length, files.length);
      for (const [index, { body }] of sent.entries()) {
        const { schema } = body.output_config.format;
        assert.deepEqual(body, {
          model: 'claude-opus-5-6',
          max_tokens: 32000,
          stream: true,
          ...tools,
          output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
          messages: [{ role: 'user', content: [{ type: 'text', text: readFileSync(files[index] ?? '', 'utf8') }, { type: 'text', text: shown.out.at(-1) }] }],
        });
      }
    }
  }));

test('what is kept of an ask of one market: its own record, whole, and beside it a public record, an entry and a kept answer', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const body = `  ${JSON.stringify(SPREAD_ANSWER)}\n`;
    const shown = await askFirst(bench, argvOf(PISTONS, SEARCH, '--show'), over);
    const { call, sent } = provider(body);
    let now = CAPTURED_AT_MS;
    const end = await keepFirst(bench, argvOf(PISTONS), { ...over, clock: () => now, call: (...args) => call(...args).finally(() => (now += 61_500)) });
    const [open = ''] = publicIn(bench);
    const files = [
      `answers/records/${SEARCH}.769.${STAMP}.json`,
      open,
      ...['spread.entry', 'spread.json'].map((name) => `answers/${SEARCH}.769.${name}`),
    ];
    const [record, , ...picks] = files;
    const said = [`public record: ${open}`, `record: ${record}`, ...['spread: entry', 'spread: away'].map((what, index) => `${what}, ${picks[index]}`)];
    assert.deepEqual([end.code, end.err, end.out.map((line) => line.replaceAll('\\', '/'))], [0, [], said]);
    assert.deepEqual(filesUnder(bench), [...files].sort());
    assert.deepEqual(readJson(join(bench.home, files[0] ?? '')), {
      version: 'ask-record-v2',
      at: '2026-12-27T18:32:47.000Z',
      public: publicNameIn(bench, 'spread'),
      entrant: { entrant: SEARCH, model: 'claude-opus-5-6', prompt: 'full-v1.txt', search: { on: true, most: 5 }, effort: 'medium', mostOutput: 32000 },
      game: PISTONS,
      markets: ['spread'],
      block: BLOCK,
      numbers: { spread: PISTONS_TIMES.spread },
      prompt: { file: 'full-v1.txt', version: 'v1', sha256: sha256Of(join(over.prompts, 'full-v1.txt')) },
      given: { search: { on: true, most: 5 }, sheet: 'none', notebook: 'none' },
      input: { version: 'game-input-v3', sent: shown.out.at(-1) },
      callsBefore: 0,
      stoppedBefore: [],
      tries: [{
        at: '2026-12-27T18:32:47.000Z',
        seconds: 61.5,
        sent: { to: 'https://api.anthropic.com/v1/messages', version: '2026-10-21', body: sent[0]?.body },
        call: 'req_made_up',
        status: 200,
        came: keptOf(body),
        broken: null,
        turn: 'msg_made_up',
        model: 'claude-opus-5-6',
        used: USED,
        usedLeftOut: 0,
        cost: COST,
        price: readPrices()['claude-opus-5-6'],
        searches: [SEARCHED],
        noAnswer: null,
        faults: [],
      }],
      notAgain: null,
      answer: { version: 'answer-v1', came: body },
      check: { passed: true, faults: [] },
      cost: COST,
    });
  }));

/** The first record of an ask about a game. */
const recordOf = (bench: Bench, game: string): Record<string, unknown> => readJson(join(bench.home, `answers/records/${SEARCH}.${game}.${STAMPS[game]}.json`));

/** When the board says that each number of a game last changed and was last fetched, from the record of every ask. */
const timesIn = (bench: Bench): object =>
  Object.assign({}, ...filesUnder(bench).filter((path) => path.includes('/records/')).map((path) => readJson(join(bench.home, path))['numbers']));

test('the record of an ask holds when the board says that each number last changed and when it last fetched it: also when no pick is kept', () =>
  Bench.use(async (bench) => {
    for (const [game, answer, code, times] of [
      [PISTONS, PISTONS_ANSWER, 0, PISTONS_TIMES],
      [CANADIENS, CANADIENS_ANSWER, 0, CANADIENS_TIMES],
      [PISTONS, { facts: {}, picks: {} }, 1, PISTONS_TIMES],
    ] as const) {
      fs.rmSync(join(bench.home, 'answers'), { recursive: true, force: true });
      assert.equal((await askAnswered(bench, game, answer)).code, code);
      assert.equal(filesUnder(bench).length, code === 0 ? 8 : 4);
      assert.deepEqual(timesIn(bench), times);
    }
  }));

const LONG_AGO = '2001-09-10T00:00:00+00:00';
const LATER_THAN_THE_BLOCK = '2100-01-01T00:00:00Z';
/** The oldest fetch at which a market is asked: 186 seconds before the time of the read. */
const OLDEST_FETCH = '2026-12-27T18:29:41.000Z';
/** A time of the 40 characters that one has at most. */
const OF_THE_MOST_CHARACTERS = '2026-12-28T00:00:00.00000000000000+00:00';

test('never a market refused because its number did not move for long: it is asked, the record says both times, and a fetch time changes nothing that is sent', () =>
  Bench.use(async (bench) => {
    const askWith = async (times: Record<string, string>) => {
      fs.rmSync(join(bench.home, 'answers'), { recursive: true, force: true });
      bench.board = capturedBoard();
      bench.board.nba[0] = page(changed('nba', (listing) => {
        const { value } = gameOf(listing, PISTONS).reference as { value: Record<string, object> };
        Object.assign(value['spread'] ?? {}, times);
      }));
      const { call, sent } = provider(PISTONS_ANSWER);
      const { code, err } = await askAnswered(bench, PISTONS, PISTONS_ANSWER, { call });
      assert.deepEqual([code, err], [0, []], JSON.stringify(times));
      assert.deepEqual(timesIn(bench), { ...PISTONS_TIMES, spread: { ...PISTONS_TIMES.spread, ...times } });
      return sent[0]?.text;
    };
    const text = await askWith({});
    for (const pollCapturedAt of [OLDEST_FETCH, LATER_THAN_THE_BLOCK]) assert.equal(await askWith({ pollCapturedAt }), text);
    await askWith({ changedAt: LONG_AGO });
    await askWith({ changedAt: OF_THE_MOST_CHARACTERS, pollCapturedAt: OF_THE_MOST_CHARACTERS });
  }));

/** The one public record of a market in a bench, as a kept answer names it. */
function publicNameIn(bench: Bench, market: string): { file: string; sha256: string } {
  const isOfIt = (path: string): boolean => (readJson(join(bench.home, path)) as { markets: { market: string }[] }).markets[0]?.market === market;
  const [path = '', ...others] = publicIn(bench).filter(isOfIt);
  assert.deepEqual(others, []);
  return { file: `public/${basename(path)}`, sha256: sha256Of(join(bench.home, path)) };
}

/** What each side of a game is recorded at: the line in tenths of a point, and the market's price for that side. */
const RECORDED_AT = [
  [PISTONS, PISTONS_ANSWER, { spread: [-20, { away: -108, home: -111 }], total: [2180, { over: -110, under: -110 }] }],
  [CANADIENS, CANADIENS_ANSWER, { moneyline: [0, { away: -122, home: 106 }], total: [55, { over: 103, under: -121 }] }],
] as const;

test("what is kept of an ask: for each market what the pick is recorded at, the market's line and the price of the side that was picked, with what was said of it and its record", () =>
  Bench.use(async (bench) => {
    for (const [game, answer, markets] of RECORDED_AT) {
      for (const pickOf of [0, 1]) {
        fs.rmSync(join(bench.home, 'answers'), { recursive: true, force: true });
        const picks = Object.fromEntries(
          Object.entries(markets).map(([market, [, prices]], at) => [market, { ...Object.values(answer.picks)[at], side: Object.keys(prices)[pickOf] }]),
        );
        assert.equal((await askAnswered(bench, game, { ...answer, picks })).code, 0);
        const { block } = recordOf(bench, game);
        for (const [market, [lineTicks, prices]] of Object.entries(markets)) {
          const price = Object.values(prices)[pickOf];
          const record = publicNameIn(bench, market);
          assert.deepEqual(readJson(join(bench.home, 'answers', `${SEARCH}.${game}.${market}.json`)), {
            version: 'kept-answer-v2', entrant: SEARCH, game, market, lineTicks, price, block, ...picks[market], record,
          });
        }
      }
    }
  }));

test('never a bet placed from a kept answer of the new version: picks says why for each, and the same files as the first version are placed', () =>
  Bench.use(async (bench) => {
    await askAnswered(bench, PISTONS, PISTONS_ANSWER);
    const files = ['spread', 'total'].map((market) => join(bench.home, 'answers', `${SEARCH}.769.${market}.json`));
    const { code, out } = await bench.pass(argvOf(PISTONS));
    const reason = 'its kept answer cannot be read, or does not fit its name or its market';
    assert.deepEqual([code, bench.calls()], [0, []]);
    assert.deepEqual(out.map(({ pick, done, reason: why }) => [pick, done, why]), [
      [`${SEARCH}.769.spread`, 'no bet', reason],
      [`${SEARCH}.769.total`, 'no bet', reason],
    ]);
    for (const file of files) writeFileSync(file, JSON.stringify({ ...readJson(file), version: 'kept-answer-v1' }));
    assert.equal((await bench.pass(argvOf(PISTONS))).code, 0);
    const asked = bench.calls().map(({ argv }) => ['--market', '--side', '--line-ticks'].map((flag) => argv[argv.indexOf(flag) + 1]));
    assert.deepEqual(asked, [['spread', 'away', '-20'], ['total', 'under', '2180']]);
    assert.deepEqual(bench.pick(`${SEARCH}.769.spread`).asked[0]?.board.block, BLOCK);
  }));

test('a pick with no driver is kept as one that has a driver: the same side, line, price, block and record', () =>
  Bench.use(async (bench) => {
    const { spread, total } = PISTONS_ANSWER.picks;
    const still = { facts: { players: [] }, picks: { spread: { ...spread, ...NOTHING_MOVES }, total: { ...total, ...NOTHING_MOVES } } };
    const drivers: unknown[] = [];
    const left: unknown[] = [];
    for (const answer of [PISTONS_ANSWER, still]) {
      fs.rmSync(join(bench.home, 'answers'), { recursive: true, force: true });
      assert.equal((await askAnswered(bench, PISTONS, answer)).code, 0);
      const kept = ['spread', 'total'].map((market) => readJson(join(bench.home, 'answers', `${SEARCH}.769.${market}.json`)));
      for (const one of kept) assert.deepEqual(one['record'], publicNameIn(bench, String(one['market'])));
      drivers.push(kept.map(({ driver }) => driver));
      left.push(kept.map(({ version, side, lineTicks, price, block }) => ({ version, side, lineTicks, price, block })));
    }
    assert.deepEqual(drivers, [['news', 'trend'], ['none', 'none']]);
    assert.deepEqual(left[1], left[0]);
  }));

type Change = (answer: { facts: Record<string, unknown>; picks: Record<string, Record<string, unknown>> }) => void;
const words = (count: number): string => Array.from({ length: count }, () => 'word').join(' ');
const inSpread = (fields: Record<string, unknown>): Change => ({ picks }) => Object.assign(picks['spread'] ?? {}, fields);
const withPlayers = (...players: Record<string, unknown>[]): Change => ({ facts }) =>
  (facts['players'] = players.map((player) => ({ ...PLAYER, ...player })));
const withFacts = (fields: Record<string, unknown>): Change => ({ facts }) => Object.assign(facts, fields);
const DRIVER_FAULT = /^picks\.spread\.driver: it is "none" exactly when every rating is 1$/;

/** The four texts of an answer in the order of their faults, each made from the most characters that it can have. */
const inEachText = (textOf: (most: number) => string): Change => (answer) => {
  withPlayers({ name: textOf(60), note: textOf(160) })(answer);
  inSpread({ expects: textOf(400), reasons: textOf(800) })(answer);
};
const faultInEachText = (fault: (most: number) => string): RegExp[] =>
  Object.entries({ 'facts.players.0.name': 60, 'facts.players.0.note': 160, 'picks.spread.expects': 400, 'picks.spread.reasons': 800 }).map(
    ([path, most]) => new RegExp(`^${path.replaceAll('.', '\\.')}: ${fault(most)}$`),
  );
const UNSEEN_FAULT = 'it holds a character that cannot be seen';
const TOO_MANY_PLAYERS = /^facts\.players: .{1,100}$/;
/** Characters that cannot be seen: marks that turn the reading direction, a joiner, a soft hyphen, a tab, a null, and three line breaks. */
const UNSEEN = ['\u200f', '\u202e', '\u2066', '\u200d', '\u00ad', '\t', '\u0000', '\u0085', '\u2028', '\u2029'];

/** Changes to a good answer to an NBA game that leave it good, each at an edge of the form. */
const STILL_GOOD: Record<string, Change> = {
  'the lowest and the highest rating': inSpread({ valuation: 1, news: 5 }),
  'a chance of 0 and of 1': inSpread({ wins: 0, beatsClose: 1 }),
  '40 words in one and 80 in the other': inSpread({ expects: words(40), reasons: ` ${words(80)} ` }),
  'one word each': inSpread({ expects: 'Nothing.', reasons: 'None.' }),
  'a close in half points, and one of 0': ({ picks }) => {
    Object.assign(picks['spread'] ?? {}, { close: 0 });
    Object.assign(picks['total'] ?? {}, { close: 0.5 });
  },
  'no player': withPlayers(),
  'six players of one team, a note of one word and one of 15': withPlayers({ note: 'Out.' }, { note: ` ${words(15)} ` }, {}, {}, {}, {}),
  'each text at its most characters': inEachText((most) => 'a'.repeat(most)),
  'names with letters beyond ASCII': withPlayers({ name: "Žan Ćirić-Ødegård O'Néill" }, { name: 'Имя Фамилия' }, { name: '山田 太郎' }, { name: 'محمد' }),
  'a player of each team, one who plays and one who does not': withPlayers({ team: 'home', plays: true }, { team: 'away', plays: false }),
  'no driver, with every rating at 1': inSpread(NOTHING_MOVES),
  ...Object.fromEntries(RATINGS.map((driver) => [`${driver} for a driver, and it alone above 1`, inSpread({ ...NOTHING_MOVES, [driver]: 2, driver })])),
};

for (const [name, change] of Object.entries(STILL_GOOD)) {
  test(`the check passes an answer at the edge of the form: ${name}`, () =>
    Bench.use(async (bench) => {
      const answer = structuredClone(PISTONS_ANSWER);
      change(answer);
      const end = await askAnswered(bench, PISTONS, answer);
      assert.deepEqual([end.code, end.err], [0, []]);
      assert.equal(filesUnder(bench).length, 8);
    }));
}

/** Changes that break it, each with every fault that is then named. */
const BROKEN: Record<string, { change: Change; faults: RegExp[] }> = {
  "a total's side on a spread": { change: inSpread({ side: 'over' }), faults: [/^picks\.spread\.side: /] },
  'a team for a side': { change: inSpread({ side: 'Detroit Pistons' }), faults: [/^picks\.spread\.side: /] },
  'no side': { change: inSpread({ side: undefined }), faults: [/^picks\.spread\.side: /] },
  'a side of null': { change: inSpread({ side: null }), faults: [/^picks\.spread\.side: /] },
  'ratings of 0, 6, a half and a text': {
    change: inSpread({ valuation: 0, trend: 6, consensus: 2.5, news: '3' }),
    faults: [/^picks\.spread\.valuation: /, /^picks\.spread\.trend: /, /^picks\.spread\.consensus: /, /^picks\.spread\.news: /],
  },
  'a driver that is no rating': { change: inSpread({ driver: 'gut' }), faults: [/^picks\.spread\.driver: /] },
  '41 words and 81 words': {
    change: inSpread({ expects: words(41), reasons: words(81) }),
    faults: [/^picks\.spread\.expects: 1 to 40 words$/, /^picks\.spread\.reasons: 1 to 80 words$/],
  },
  'each text one character past its most': { change: inEachText((most) => 'a'.repeat(most + 1)), faults: faultInEachText((most) => `at most ${most} characters`) },
  'a line break in each text': { change: inEachText(() => 'Made\nup.'), faults: faultInEachText(() => UNSEEN_FAULT) },
  ...Object.fromEntries(
    UNSEEN.map((letter) => [
      `a name with U+${letter.charCodeAt(0).toString(16).padStart(4, '0')} in it`,
      { change: withPlayers({}, { name: `Made-up${letter} Player` }), faults: [new RegExp(`^facts\\.players\\.1\\.name: ${UNSEEN_FAULT}$`)] },
    ]),
  ),
  'reasons that are too long, on two lines and of 81 words': {
    change: inSpread({ reasons: `${words(81)}\n${' '.repeat(500)}` }),
    faults: [/^picks\.spread\.reasons: at most 800 characters$/, /^picks\.spread\.reasons: it holds /, /^picks\.spread\.reasons: 1 to 80 words$/],
  },
  'no word at all': { change: inSpread({ expects: '', reasons: '  ' }), faults: [/^picks\.spread\.expects: /, /^picks\.spread\.reasons: /] },
  'chances below 0 and above 1': { change: inSpread({ wins: -0.01, beatsClose: 52 }), faults: [/^picks\.spread\.wins: /, /^picks\.spread\.beatsClose: /] },
  'a close that no line shows': { change: inSpread({ close: -2.25 }), faults: [/^picks\.spread\.close: /] },
  'a passing that is no yes or no': { change: inSpread({ wouldPass: 'no' }), faults: [/^picks\.spread\.wouldPass: /] },
  'a field more in a pick': { change: inSpread({ stake: 100 }), faults: [/^picks\.spread: .*stake/] },
  'a market that was not asked': {
    change: ({ picks }) => (picks['moneyline'] = { ...SPREAD_PICK }),
    faults: [/^picks: .*moneyline/],
  },
  "the game's other market beside the one that was asked": { change: ({ picks }) => (picks['total'] = { ...TOTAL_PICK }), faults: [/^picks: .*total/] },
  'a market that is not answered': { change: ({ picks }) => delete picks['spread'], faults: [/^picks\.spread: /] },
  ...Object.fromEntries(RATINGS.map((rating) => [`no driver, with ${rating} alone above 1`, { change: inSpread({ ...NOTHING_MOVES, [rating]: 2 }), faults: [DRIVER_FAULT] }])),
  ...Object.fromEntries(RATINGS.map((driver) => [`${driver} for a driver, with every rating at 1`, { change: inSpread({ ...NOTHING_MOVES, driver }), faults: [DRIVER_FAULT] }])),
  'a driver that does not fit, beside every other fault': {
    change: (answer) => {
      withPlayers({ name: '' })(answer);
      inSpread({ ...NOTHING_MOVES, news: 5, side: 'over', close: -2.25, stake: 100 })(answer);
    },
    faults: [/^facts\.players\.0\.name: /, /^picks\.spread\.side: /, /^picks\.spread\.close: /, /^picks\.spread: .*stake/, DRIVER_FAULT],
  },
  'a pick of null': { change: ({ picks }) => Object.assign(picks, { spread: null }), faults: [/^picks\.spread: /] },
  'seven players': { change: withPlayers({}, {}, {}, {}, {}, {}, {}), faults: [TOO_MANY_PLAYERS] },
  'seven players, each with a fault of its own': { change: withPlayers(...Array.from({ length: 7 }, () => ({ name: '' }))), faults: [TOO_MANY_PLAYERS] },
  '15,000 entries that are no player': { change: withFacts({ players: Array.from({ length: 15_000 }, () => ({})) }), faults: [TOO_MANY_PLAYERS] },
  'far too many players, and a fault of a pick beside them': {
    change: (answer) => {
      withFacts({ players: Array.from({ length: 100 }, () => null) })(answer);
      inSpread({ wins: 52 })(answer);
    },
    faults: [TOO_MANY_PLAYERS, /^picks\.spread\.wins: /],
  },
  'six players, each with a fault of its own': {
    change: withPlayers(...Array.from({ length: 6 }, () => ({ name: '' }))),
    faults: Array.from({ length: 6 }, (_, at) => new RegExp(`^facts\\.players\\.${at}\\.name: a name is not empty$`)),
  },
  'players with no name': { change: withPlayers({ name: '' }, { name: ' ' }), faults: [/^facts\.players\.0\.name: a name is not empty$/, /^facts\.players\.1\.name: /] },
  'players of neither side': { change: withPlayers({ team: 'Detroit Pistons' }, { team: 'over' }), faults: [/^facts\.players\.0\.team: /, /^facts\.players\.1\.team: /] },
  'notes of no word': { change: withPlayers({ note: '' }, { note: '  ' }), faults: [/^facts\.players\.0\.note: 1 to 15 words$/, /^facts\.players\.1\.note: /] },
  'a note of 16 words': { change: withPlayers({ note: words(16) }), faults: [/^facts\.players\.0\.note: 1 to 15 words$/] },
  'a player who may play': { change: withPlayers({ plays: 'doubtful' }), faults: [/^facts\.players\.0\.plays: /] },
  'a field more of a player': { change: withPlayers({ minutes: 30 }), faults: [/^facts\.players\.0: .*minutes/] },
  'no list of players': { change: withFacts({ players: undefined }), faults: [/^facts\.players: /] },
  'who is out, beside the players': { change: withFacts({ out: { home: [], away: [] } }), faults: [/^facts: .*out/] },
  'a goalie in basketball': { change: withFacts({ goalies: { home: null, away: null } }), faults: [/^facts: .*goalies/] },
  'no facts': { change: (answer) => Object.assign(answer, { facts: undefined }), faults: [/^facts: /] },
  'a field beside the two': { change: (answer) => Object.assign(answer, { note: 'x' }), faults: [/note/] },
};

/** Asks the first market of a game, with an answer that must not pass: the two records are there, its own with each fault, and nothing else is. */
async function refused(bench: Bench, game: string, body: string, faults: RegExp[]): Promise<void> {
  const end = await keepFirst(bench, argvOf(game), { ...scored(bench), call: provider(body).call });
  const file = `answers/records/${SEARCH}.${game}.${STAMPS[game]}.json`;
  assert.deepEqual([end.code, filesUnder(bench)], [1, [...publicIn(bench), file]]);
  assert.equal(publicIn(bench).length, 1);
  const record = readJson(join(bench.home, file)) as { answer: { came: string }; check: { passed: boolean; faults: string[] } };
  assert.deepEqual([record.answer.came, record.check.passed, record.check.faults.length], [body, false, faults.length], record.check.faults.join(' / '));
  for (const [index, fault] of faults.entries()) assert.match(record.check.faults[index] ?? '', fault);
  const market = game === PISTONS ? 'spread' : 'moneyline';
  assert.deepEqual(end.err, [...[1, 2].flatMap((number) => record.check.faults.map((fault) => `The answer of try ${number} on the ${market} is not used: ${fault}.`)), closing(market)]);
}

for (const [name, { change, faults }] of Object.entries(BROKEN)) {
  test(`never a kept answer from an answer that the check did not pass, and every fault is named: ${name}`, () =>
    Bench.use(async (bench) => {
      const answer = structuredClone(SPREAD_ANSWER);
      change(answer);
      await refused(bench, PISTONS, JSON.stringify(answer), faults);
    }));
}

test('never a kept answer from an answer that the check did not pass: a total that closes at 0', () =>
  Bench.use(async (bench) => {
    const { code, err } = await askAnswered(bench, PISTONS, { facts: FACTS, picks: { spread: SPREAD_PICK, total: { ...TOTAL_PICK, close: 0 } } });
    assert.deepEqual([code, err.length, err.pop(), existsSync(join(bench.home, 'answers', `${SEARCH}.769.total.json`))], [1, 3, closing('total'), false]);
    for (const [index, line] of err.entries()) assert.ok(line.startsWith(`The answer of try ${index + 1} on the total is not used: picks.total.close: `), line);
  }));

test('never a kept answer from an answer that the check did not pass: one with no JSON, or cut off', () =>
  Bench.use(async (bench) => {
    const good = JSON.stringify(SPREAD_ANSWER);
    const NO_JSON = ['I would rather not.', good.slice(0, -1), `\`\`\`json\n${good}\n\`\`\``];
    for (const body of [...NO_JSON, 'null', '[]', '"x"']) {
      forget(bench);
      const { call, sent } = provider(body);
      const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call });
      assert.deepEqual([end.code, sent.length, filesUnder(bench).filter((path) => path.includes('/records/')).length], [1, 2, 1], body);
      if (NO_JSON.includes(body)) assert.deepEqual(end.err, [...[1, 2].map((number) => `The answer of try ${number} on the spread is not used: it is not JSON.`), closing('spread')]);
      assert.deepEqual(filesUnder(bench).filter((path) => !/^answers\/(records|public)\//.test(path)), [], body);
    }
  }));

/** Answers whose text says a thing twice, where a reader would take the first or the last. */
const TWICE: Record<string, [string, string]> = {
  'a market': ['"picks":{', `"picks":{"spread":${JSON.stringify({ ...SPREAD_PICK, side: 'home' })},`],
  'a side': ['{"side":"away"', '{"side":"home","side":"away"'],
  'a side, once with an escape in its name': ['{"side":"away"', '{"s\\u0069de":"home","side":"away"'],
  'the facts': ['{"facts":', `{"facts":${JSON.stringify(FACTS)},"facts":`],
  'the team of a player': ['{"team":"home"', '{"team":"away","team":"home"'],
};
for (const [name, [once, twice]] of Object.entries(TWICE)) {
  test(`never a kept answer from an answer that says a thing twice: ${name}`, () =>
    Bench.use((bench) => refused(bench, PISTONS, JSON.stringify(SPREAD_ANSWER).replace(once, twice), [/^a field is there twice$/])));
}

test('never a kept answer from an answer that says a thing twice: it is named beside the other faults', () =>
  Bench.use((bench) => {
    const body = JSON.stringify(SPREAD_ANSWER).replace('{"side":"away"', '{"side":"home","side":"over"');
    return refused(bench, PISTONS, body, [/^picks\.spread\.side: /, /^a field is there twice$/]);
  }));

test('an answer that is nested very deep has its record as any other', () =>
  Bench.use(async (bench) => {
    const deep = 100_000;
    await refused(bench, PISTONS, `${'{"a":'.repeat(deep)}1${'}'.repeat(deep)}`, [/^facts: /, /^picks: /, /"a"/]);
  }));

test('the control: the same names in a text of the answer, with quotes and a colon, are no field', () =>
  Bench.use(async (bench) => {
    const reasons = 'It said "side": "home", then \\"side\\": and {"spread": 1}.';
    const answer = structuredClone(PISTONS_ANSWER);
    answer.picks.spread.reasons = reasons;
    assert.equal((await askAnswered(bench, PISTONS, answer)).code, 0);
    assert.equal(readJson(join(bench.home, 'answers', `${SEARCH}.769.spread.json`))['reasons'], reasons);
  }));

test('a fault that quotes the answer is one plain line of a bounded length: no control character of it reaches a terminal', () =>
  Bench.use(async (bench) => {
    const answer = structuredClone(PISTONS_ANSWER);
    Object.assign(answer.picks.spread, { ['\u001b[2J\u0007a\r\nThe answer is used.\u202e']: 1 });
    Object.assign(answer.picks.total, { ['k'.repeat(5000)]: 1 });
    const { code, err } = await askAnswered(bench, PISTONS, answer);
    const ends = ['spread', 'total'].map((market) => closing(market));
    assert.deepEqual([code, err.length, err.filter((line) => ends.includes(line))], [1, 6, ends]);
    for (const line of err) assert.match(line, /^[\x20-\x7e]{1,400}$/);
  }));

/** The answer on the Canadiens' game to a question on its moneyline alone. */
const MONEYLINE_ANSWER = { ...CANADIENS_ANSWER, picks: { moneyline: CANADIENS_ANSWER.picks.moneyline } };

const GOALIES: { goalies: unknown; faults: RegExp[] }[] = [
  { goalies: undefined, faults: [/^facts\.goalies: /] },
  { goalies: { home: null }, faults: [/^facts\.goalies\.away: /] },
  { goalies: { home: 'a'.repeat(61), away: 'Made-up\nGoalie' }, faults: [/^facts\.goalies\.home: at most 60 characters$/, /^facts\.goalies\.away: it holds /] },
];
for (const { goalies, faults } of GOALIES) {
  test(`in the NHL an answer names a goalie or null for each team: ${JSON.stringify(goalies)} is not one`, () =>
    Bench.use((bench) => refused(bench, CANADIENS, JSON.stringify({ ...MONEYLINE_ANSWER, facts: { ...FACTS, goalies } }), faults)));
}

test('in the NHL the facts have no field beside the players and the goalies', () =>
  Bench.use((bench) => {
    const facts = { ...CANADIENS_ANSWER.facts, out: { home: [], away: [] } };
    return refused(bench, CANADIENS, JSON.stringify({ ...MONEYLINE_ANSWER, facts }), [/^facts: .*out/]);
  }));

test('the close of a moneyline is an American price: a whole number of 100 or more, or of -100 or less', () =>
  Bench.use(async (bench) => {
    const { moneyline, total } = CANADIENS_ANSWER.picks;
    const over = { ...scored(bench) };
    let at = CAPTURED_AT_MS;
    for (const [close, code] of [[100, 0], [-100, 0], [99, 1], [-99, 1], [0, 1], [2.05, 1], [110.5, 1]] as const) {
      at += 1000;
      startOver(bench);
      const answer = { ...CANADIENS_ANSWER, picks: { moneyline: { ...moneyline, close }, total } };
      const end = await ask(bench, argvOf(CANADIENS, SEARCH, '--trial'), { ...over, clock: () => at, call: provider(answer).call });
      assert.equal(end.code, code, String(close));
    }
  }));

test('never an entry or a kept answer from an ask that a person starts: with a version of its prompt, an entrant whose row counts and no --trial, all that came is under trials/ and nothing is under answers/. The same answer gives both where the run is no trial', () =>
  Bench.use(async (bench) => {
    const over = { entrants: scored(bench).entrants, call: provider(PISTONS_ANSWER).call };
    const markets = ['spread', 'total'];
    const { code, err } = await ask(bench, argvOf(PISTONS), over);
    const files = filesUnder(bench);
    const answers = files.filter((path) => markets.some((market) => path.startsWith(`trials/${SEARCH}.${PISTONS}.${market}.`)));
    assert.deepEqual([code, err, answers.length, publicIn(bench, 'trials').length], [0, [], markets.length, markets.length]);
    assert.deepEqual([files.filter((path) => !path.startsWith('trials/') || path.endsWith('.entry')), existsSync(join(bench.home, 'answers'))], [[], false]);
    assert.equal((await keep(bench, argvOf(PISTONS), over)).code, 0);
    const picks = markets.flatMap((market) => ['entry', 'json'].map((kind) => `answers/${SEARCH}.${PISTONS}.${market}.${kind}`));
    assert.deepEqual(filesUnder(bench).filter((path) => /^answers\/[^/]+$/.test(path)), picks);
  }));

/** Every way in which a person starts an ask, with a prompt that is no draft and with one. */
const TRIALS: { how: string; extra: string[]; isDraft: boolean }[] = [
  { how: 'a version of the prompt', extra: [], isDraft: false },
  { how: 'a version of the prompt and --trial', extra: ['--trial'], isDraft: false },
  { how: 'a draft', extra: [], isDraft: true },
  { how: 'a draft and --trial', extra: ['--trial'], isDraft: true },
];

for (const { how, extra, isDraft } of TRIALS) {
  test(`never a file under answers/ from ${how}: all of it is under trials/, each ask that is started over has files of its own, and picks finds none`, () =>
    Bench.use(async (bench) => {
      const over = { ...(isDraft ? DRAFTED : scored(bench)), call: provider(PISTONS_ANSWER).call };
      const filesOf = (...millis: number[]): string[] =>
        ['spread', 'total'].flatMap((market, index) => {
          const stamp = STAMP.replace('000Z', `00${millis[index]}Z`);
          return [`trials/${SEARCH}.769.${market}.${stamp}.json`, `trials/records/${SEARCH}.769.${stamp}.json`];
        });
      assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, ...extra), over)).code, 0);
      const open = publicIn(bench, 'trials');
      const first = [...filesOf(0, 1), ...open].sort();
      assert.deepEqual([filesUnder(bench), open.length], [first, 2]);
      const before = first.map((file) => sha256Of(join(bench.home, file)));
      startOver(bench);
      assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, ...extra), over)).code, 0);
      assert.deepEqual(filesUnder(bench), [...first, ...filesOf(2, 3)].sort());
      assert.deepEqual(first.map((file) => sha256Of(join(bench.home, file))), before);
      await bench.pass(argvOf(PISTONS));
      assert.deepEqual(bench.calls(), []);
    }));
}

test('never a second ask for a market that has a kept answer: the other one is asked alone, and with both no model is called', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const spread = join(bench.home, 'answers', `${SEARCH}.769.spread.json`);
    mkdirSync(dirname(spread));
    writeFileSync(spread, 'kept before');
    const { call, sent } = provider(JSON.stringify({ facts: FACTS, picks: { total: TOTAL_PICK } }));
    assert.equal((await keep(bench, argvOf(PISTONS), { ...over, call })).code, 0);
    assert.deepEqual(sent.map(({ body }) => Object.keys((JSON.parse(body.messages[0]?.content[1]?.text ?? '') as { markets: object }).markets)), [['total']]);
    const files = filesUnder(bench);
    const end = await keep(bench, argvOf(PISTONS), { ...over, call });
    assert.deepEqual([end.code, end.out, sent.length, filesUnder(bench)], [1, [], 1, files]);
    assert.equal(readFileSync(spread, 'utf8'), 'kept before');
  }));

test('never a file written over: a kept answer that came while the model was asked stays, and this ask has its record', () =>
  Bench.use(async (bench) => {
    const spread = join(bench.home, 'answers', `${SEARCH}.769.spread.json`);
    const { call } = provider(PISTONS_ANSWER);
    const meanwhile: typeof call = (...args) => {
      mkdirSync(dirname(spread), { recursive: true });
      writeFileSync(spread, 'from another ask');
      return call(...args);
    };
    const end = await keep(bench, argvOf(PISTONS), { ...scored(bench), call: meanwhile });
    assert.deepEqual([end.code, end.err], [1, ['The spread got a kept answer from another ask, which stays.']]);
    assert.equal(readFileSync(spread, 'utf8'), 'from another ask');
    assert.deepEqual(filesUnder(bench), [
      ...['spread.entry', 'spread.json', 'total.entry', 'total.json'].map((name) => `answers/${SEARCH}.769.${name}`),
      ...publicIn(bench),
      ...[STAMP, STAMP.replace('000Z', '001Z')].map((stamp) => `answers/records/${SEARCH}.769.${stamp}.json`),
    ]);
  }));

test("never a provider's key sent or written to a file: with each one set no request holds a part of one, and of an answer that says them back its own record is kept with each struck out, and no pick", () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const answer = structuredClone(SPREAD_ANSWER);
    answer.picks.spread.reasons = EVERY_KEY;
    const { call, sent } = provider(JSON.stringify(answer));
    for (const start of [keepFirst, askFirst]) {
      const { code, err } = await start(bench, argvOf(PISTONS), { ...scored(bench), call });
      assert.deepEqual([code, err], [1, [HOLDS_A_KEY, HOLDS_A_SECRET]]);
    }
    const texts = filesUnder(bench).map((file) => readFileSync(join(bench.home, file), 'utf8'));
    assert.deepEqual([sent.length, texts.length], [2, 4]);
    assert.doesNotMatch([...sent.map(({ text }) => text), ...texts].join('\n'), PART_OF_A_KEY);
    const { tries } = recordOf(bench, PISTONS) as { tries: { came: BodyRead }[] };
    assert.deepEqual(tries.map(({ came }) => came), [keptOf(JSON.stringify(answer).replace(EVERY_KEY, EACH_STRUCK_OUT))]);
  }));

/** What an ask of the spread left: its exit code, its files, all that they and its lines say, and the answer as its record holds it. */
async function leftBy(bench: Bench, body: string): Promise<{ code: number; files: string[]; said: string; came: string }> {
  const { code, err } = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider(body).call });
  const files = filesUnder(bench);
  const texts = files.map((file) => readFileSync(join(bench.home, file), 'utf8'));
  const { answer } = readJson(join(bench.home, 'answers', 'records', `${SEARCH}.769.${STAMP}.json`)) as { answer: { came: string } };
  return { code, files, said: [...texts, ...err].join('\n'), came: answer.came };
}

/** What a reader finds in an answer whose reasons are a JSON text: each layer read as JSON. */
const saidIn = (body: string): string =>
  (JSON.parse((JSON.parse(body) as typeof SPREAD_ANSWER).picks.spread.reasons) as { said: string }).said;

/** A text with each layer of escapes in it undone. */
function plainly(text: string): string {
  const next = text.replace(/\\(?:u([0-9a-f]{4})|(.))/gis, (_, code: string | undefined, letter: string) => (code === undefined ? letter : String.fromCharCode(parseInt(code, 16))));
  return next === text ? text : plainly(next);
}

/** Ways in which an answer can write the keys under JSON escapes. */
const SPELLED: Record<string, (keys: string) => string> = {
  'each letter as an escape': escaped,
  'escapes with capitals': (keys) => escaped(keys).replace(/[a-f]/g, (digit) => digit.toUpperCase()),
  'one letter as an escape': (keys) => keys.replaceAll('-made-', `-m${escaped('a')}de-`),
  'each escape with its backslash doubled': (keys) => escaped(keys).replaceAll('\\', '\\\\'),
  'each escape with its backslash as an escape': (keys) => escaped(keys).replaceAll('\\', '\\u005c'),
  'each escape with its backslash and its letter as escapes': (keys) => escaped(keys).replaceAll('\\u', '\\u005c\\u0075'),
};
for (const [name, spell] of Object.entries(SPELLED)) {
  test(`never a provider's key written to a file: an answer that says each back under escapes is kept in its own record as struck out, and no pick of it is kept: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = KEYS;
      for (const key of Object.values(KEYS)) {
        fs.rmSync(join(bench.home, 'answers'), { recursive: true, force: true });
        const answer = structuredClone(SPREAD_ANSWER);
        answer.picks.spread.reasons = JSON.stringify({ said: key });
        const body = JSON.stringify(answer).replace(key, () => spell(key));
        assert.equal(saidIn(body), key);
        const { code, files, said, came } = await leftBy(bench, body);
        assert.deepEqual([code, files.length, came], [1, 2, STRUCK_OUT], key);
        assert.doesNotMatch(plainly(said), PART_OF_A_KEY);
      }
    }));
}

/** Answers that say the keys back under escapes and do not pass. */
const SPELLED_AND_REFUSED: Record<string, (good: string) => string> = {
  'an answer that is cut off': (good) => good.replace('Made up for a test.', () => escaped(EVERY_KEY)).slice(0, -1),
  'the first of two sides': (good) => good.replace('{"side":"away"', () => `{"side":"${escaped(EVERY_KEY)}","side":"away"`),
  'the name of a field, in a text of its own': (good) => good.replace('{"side":"away"', () => `{"${escaped(EVERY_KEY).replaceAll('\\', '\\\\')}":1,"side":"away"`),
};
for (const [name, bodyOf] of Object.entries(SPELLED_AND_REFUSED)) {
  test(`never a provider's key written to a file or in a fault: an answer that says each back under escapes and does not pass: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = KEYS;
      const { code, files, said, came } = await leftBy(bench, bodyOf(JSON.stringify(SPREAD_ANSWER)));
      assert.deepEqual([code, files.length, came], [1, 2, STRUCK_OUT]);
      assert.doesNotMatch(plainly(said), PART_OF_A_KEY);
    }));
}

/** What an ask of the spread kept whose calls all gave this body: what was read of it in each try, and the record as its file holds it. What the ask left is then removed. */
async function keptAfter(bench: Bench, body: string): Promise<{ read: BodyRead[]; record: string }> {
  await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider({ body }).call });
  const record = readFileSync(join(bench.home, 'answers', 'records', `${SEARCH}.769.${STAMP}.json`), 'utf8');
  fs.rmSync(join(bench.home, 'answers'), { recursive: true });
  return { read: (JSON.parse(record) as { tries: { came: BodyRead }[] }).tries.map(({ came }) => came), record };
}

/** Two made-up keys, one of them of digits, and the halves of each. A half is a plain word, as a type can be. */
const HALVES = ['a_made_up_key', '_that_is_split'] as const;
const DIGITS_IN_HALVES = ['1234', '5678'] as const;
const WHOLE = HALVES.join('');
const SPLIT_KEYS = { BENCHMARK_WRITER: WHOLE, OSPEX_COURIER_URL: DIGITS_IN_HALVES.join('') };

const hasBoth = (text: string): boolean => [HALVES, DIGITS_IN_HALVES].some((halves) => halves.every((half) => text.includes(half)));

const eventOf = (data: unknown): string => `data: ${JSON.stringify(data)}\n\n`;
const inEvents = (dataOf: (half: string, place: number) => object): string => HALVES.map((half, place) => eventOf(dataOf(half, place))).join('');
const deltaOf = (delta: unknown, index: unknown = 0) => ({ type: 'content_block_delta', index, delta });
const startOf = (block: unknown, index: unknown = 0) => ({ type: 'content_block_start', index, content_block: block });
const countIn = (place: number, usage: object) =>
  place === 0 ? { type: 'message_start', message: { id: 'msg_made_up', model: 'made-up', usage } } : { type: 'message_delta', delta: { stop_reason: null }, usage };
const PIECES = [`In a caf\u00e9: ${HALVES[0]}`, `${HALVES[1]}, and a caf\u00e9`].map((text) => deltaOf({ type: 'text_delta', text }));
const [FIRST = '', SECOND = ''] = PIECES.map((piece) => `event: ${piece.type}\n${eventOf(piece)}`);

const blockOf = (text: string, type = ANOTHER_TYPE): BodyRead => readAs({ blocks: [{ type, text }] });
const TOGETHER = `In a caf\u00e9: ${WHOLE}, and a caf\u00e9`;

/** Bodies with the halves of a key in one text of one block, and what is kept of each while that key is not known. */
const IN_ONE_TEXT: Record<string, [body: string, read: BodyRead]> = {
  'two pieces of a text': [FIRST + SECOND, blockOf(TOGETHER)],
  'two pieces of what a tool is given': [inEvents((half) => deltaOf({ partial_json: half })), blockOf(WHOLE)],
  'two pieces of a thought': [inEvents((half) => deltaOf({ thinking: half })), blockOf(WHOLE)],
  'the start of a text and a piece of it': [eventOf(startOf({ type: 'text', text: HALVES[0] })) + SECOND, blockOf(`${WHOLE}, and a caf\u00e9`, 'text')],
  'the start of a text with a second text in it, and a piece of it': [
    eventOf(startOf({ type: 'text', text: HALVES[0], note: { text: '.' } })) + SECOND,
    blockOf(`${WHOLE}, and a caf\u00e9`, 'text'),
  ],
  'two pieces with one of another block between them': [
    FIRST + eventOf(deltaOf({ text: 'Made up.' }, 1)) + SECOND,
    readAs({ blocks: [TOGETHER, 'Made up.'].map((text) => ({ type: ANOTHER_TYPE, text })) }),
  ],
  'two pieces with a field of the same name beside each': [PIECES.map((piece) => eventOf({ ...piece, note: { text: '.' } })).join(''), blockOf(TOGETHER)],
  'two pieces with a field beside each that is named as the way to the text': [
    PIECES.map((piece) => eventOf({ ...piece, note: { text: '.' }, 'delta text': '.' })).join(''),
    blockOf(TOGETHER),
  ],
  'a mark of the byte order first': [`\uFEFF${FIRST}${SECOND}`, blockOf(TOGETHER)],
};

/** Bodies with the halves of a key where a part of it is not read, and what is kept of each. */
const IN_PART: Record<string, [body: string, read: BodyRead]> = {
  'two pieces of a kind of later': [inEvents((words) => deltaOf({ type: 'words_delta', words })), blockOf('')],
  'a block that starts twice': [inEvents((text) => startOf({ type: 'text', text })), blockOf(HALVES[1], 'text')],
  'a field that is named twice': [FIRST.replace('"text":', `"text":"${HALVES[1]}","text":`), blockOf(`In a caf\u00e9: ${HALVES[0]}`)],
  'the types of two blocks': [inEvents((type, place) => startOf({ type }, place)), readAs({ blocks: HALVES.map(() => ({ type: ANOTHER_TYPE, text: '' })) })],
  'a count of tokens in two events': [DIGITS_IN_HALVES.map((digits, place) => eventOf(countIn(place, { input_tokens: Number(digits) }))).join(''), readAs({})],
  'two texts of a count': [inEvents((half, place) => countIn(place, { [`said_${place}`]: `${half}.` })), readAs({})],
  'the names of two fields of a count': [inEvents((half, place) => countIn(place, { [`${half}.`]: 1 })), readAs({})],
};

const LATER = 'an_event_of_later';
const ONE_OF_ANOTHER_TYPE = { type: ANOTHER_TYPE, count: 1 };
const TWO_OF_ANOTHER_TYPE = { type: ANOTHER_TYPE, count: 2 };

/** Bodies with the halves of a key of which nothing is read, and the types that are passed over in each. */
const NOT_READ: Record<string, [body: string, ...passedOver: BodyRead['passedOver']]> = {
  'two events of a type of later': [inEvents((words) => ({ type: LATER, said: [{ words }] })), TWO_OF_ANOTHER_TYPE],
  'two events with a text at the top, and one of its name beside it': [inEvents((text) => ({ type: LATER, index: 0, text, note: { text: '.' } })), TWO_OF_ANOTHER_TYPE],
  'two events with a list, at another place in each': [
    inEvents((words, place) => ({ type: LATER, index: 0, note: { words: '.' }, said: [...Array.from({ length: place }, () => ({ words: '.' })), { words }] })),
    TWO_OF_ANOTHER_TYPE,
  ],
  'the types of two events': [inEvents((type) => ({ type })), TWO_OF_ANOTHER_TYPE],
  'two numbers': [DIGITS_IN_HALVES.map((digits) => eventOf({ type: LATER, count: Number(digits) })).join(''), TWO_OF_ANOTHER_TYPE],
  'one JSON list of the events': [JSON.stringify(PIECES), ONE_OF_ANOTHER_TYPE],
  'a field that is named twice in JSON that is no stream': [`{"text":"${HALVES[1]}","text":"${HALVES[0]}"}`, ONE_OF_ANOTHER_TYPE],
  'no blank line between the events': [`${FIRST.trimEnd()}\n${SECOND.trimEnd()}`, ONE_OF_ANOTHER_TYPE],
  'a space before the data': [(FIRST + SECOND).replaceAll('data:', ' data:')],
  'JSON by lines': [PIECES.map((piece) => `${JSON.stringify(piece)}\n`).join('')],
  'the comments of a stream': [HALVES.map((half) => `: ${half}\n\n`).join('')],
  'lines of another name beside the data': [HALVES.map((half) => `id: ${half}\n${eventOf({ type: 'ping' })}`).join(''), { type: 'ping', count: 2 }],
  'the names of two events': [HALVES.map((half) => `event: ${half}\n${eventOf({ type: 'ping' })}`).join(''), { type: 'ping', count: 2 }],
  'a page': [HALVES.map((half) => `<p>${half}</p>`).join('')],
};

const struckOut = (read: BodyRead): BodyRead => ({ ...read, blocks: read.blocks.map(({ type, text }) => ({ type, text: text.replace(WHOLE, STRUCK_OUT) })) });

const notRead = Object.entries(NOT_READ).map(([name, [body, ...passedOver]]) => [name, [body, readAs({ passedOver, bytes: Buffer.byteLength(body) })]] as const);
for (const [name, [body, read]] of [...Object.entries(IN_ONE_TEXT), ...Object.entries(IN_PART), ...notRead]) {
  test(`never a provider's key written to a file: the record of a body that gives one in halves does not have both: ${name}`, () =>
    Bench.use(async (bench) => {
      assert.deepEqual((await keptAfter(bench, body)).read, [read, read]);
      bench.environment = SPLIT_KEYS;
      const kept = await keptAfter(bench, body);
      assert.deepEqual(kept.read, [struckOut(read), struckOut(read)]);
      assert.deepEqual([hasBoth(body), hasBoth(kept.record)], [true, false]);
    }));
}

test('the control: a finished turn gives the same record to the last byte, whatever ends its lines, with no key set and with one that it says', () =>
  Bench.use(async (bench) => {
    const answer = JSON.stringify(SPREAD_ANSWER).replace(SPREAD_PICK.reasons, `Made up: ${WHOLE}.`);
    for (const [environment, kept] of [[{}, answer], [SPLIT_KEYS, answer.replace(WHOLE, STRUCK_OUT)]] as const) {
      bench.environment = environment;
      const records = new Set<string>();
      for (const lineEnd of Object.values(LINE_ENDS)) {
        const { read, record } = await keptAfter(bench, streamOf(answer).replaceAll('\n', lineEnd));
        assert.deepEqual(read, [keptOf(kept)]);
        records.add(record);
      }
      assert.equal(records.size, 1);
    }
  }));

/** The types that the provider's reference names for this call: of its events, but for the one that has nothing more to read, and of its blocks. */
const EVENTS_NAMED = ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'ping', 'error'];
const BLOCKS_NAMED = [
  'text',
  'thinking',
  'redacted_thinking',
  'tool_use',
  'server_tool_use',
  'web_search_tool_result',
  'web_fetch_tool_result',
  'code_execution_tool_result',
  'bash_code_execution_tool_result',
  'text_editor_code_execution_tool_result',
  'tool_search_tool_result',
  'container_upload',
];

test("the type of an event that is passed over, and of a block, is kept only where the provider's reference names it", () =>
  Bench.use(async (bench) => {
    const others = [LATER, 'toString', 'Ping', 'ping ', 'two\nlines', '', 1, null, ['ping'], { toString: 'ping' }];
    const events = [...EVENTS_NAMED, ...others].map((type) => eventOf({ type, said: 'Not kept.' })).join('');
    const blocks = [...BLOCKS_NAMED, LATER, 'Text'].map((type, index) => eventOf(startOf({ type, text: 'Made up.' }, index))).join('');
    const { read, record } = await keptAfter(bench, events + blocks);
    const kept = readAs({
      blocks: [...BLOCKS_NAMED, ANOTHER_TYPE, ANOTHER_TYPE].map((type) => ({ type, text: 'Made up.' })),
      passedOver: [...EVENTS_NAMED.map((type) => ({ type, count: 1 })), { type: ANOTHER_TYPE, count: others.length }],
    });
    assert.deepEqual([read, record.includes('Not kept.')], [[kept, kept], false]);
  }));

/** Values that are no index, no block, no piece of one and no type. */
const ODD = [{ toString: 1 }, [0], '0', null, 1.5];
const NESTED = `${'['.repeat(5_000)}${']'.repeat(5_000)}`;

test('an ask has its record, with every block that was read, whatever the shape of an event before them and after', () =>
  Bench.use(async (bench) => {
    const good = JSON.stringify(SPREAD_ANSWER);
    const events = [
      ...ODD.flatMap((odd) => [deltaOf({ text: '.' }, odd), startOf({ type: 'text' }, odd), deltaOf(odd), startOf(odd), { type: odd }, odd]).map(eventOf),
      ...['message_delta', LATER].map((type) => `data: {"type":"${type}","delta":{"stop_reason":null},"usage":{"nested":${NESTED}}}\n\n`),
    ];
    for (const event of events) {
      const { read } = await keptAfter(bench, event + streamOf(good) + event);
      for (const { blocks, stop } of read) assert.deepEqual({ blocks, stop }, { blocks: keptOf(good).blocks, stop: 'end_turn' }, event.slice(0, 100));
      assert.ok(read.length > 0);
    }
  }));

/** What the file of one record holds of tries that gave these bodies, each try as its JSON. */
function triesKept(bench: Bench, bodies: readonly string[]): string[] {
  const [entrant] = MODELS;
  assert.ok(entrant);
  const prompt = { file: 'full-v1.txt', version: 'v1', isDraft: false, sha256: '0'.repeat(64), text: 'Made up.' };
  const number = marketNumber(gameOf(changed('nba', () => undefined), PISTONS), 'spread', CAPTURED_AT_MS);
  assert.ok(!('why' in number), 'the board has no number for the spread');
  const made: Ask = { entrant, author: MODEL_ADDRESSES[SEARCH] ?? null, game: PISTONS, league: 'nba', away: 'Away', home: 'Home', start: CAPTURED_AT_MS, block: BLOCK, asked: [{ market: 'spread', number }], prompt, input: '{}', at: CAPTURED_AT_MS, trial: false };
  const { output_config: output, ...rest } = requestOf(made);
  const request = { ...rest, output_config: { ...output, format: { ...output.format, schema: {} } } };
  const tries = bodies.map((body) => {
    const came = { status: 200, id: 'req_made_up', body, broken: null, isConnected: true };
    return { at: made.at, seconds: 1, cameAt: made.at, request, came, turn: readTurn(came), checked: null, cost: null, price: null, noCost: null, again: NOT_READ_YET };
  });
  mkdirSync(join(bench.home, 'answers', 'records'), { recursive: true });
  const open = openAskOf(made, { tries, notAgain: null, callsBefore: 0, stoppedBefore: [], after: null });
  const place = { home: bench.home, trial: false, entrant: entrant.entrant, game: PISTONS };
  const { record } = keepAsk(place, open, { again: NOT_READ_YET, start: made.start, notAgain: null }, () => made.at);
  return (readJson(record) as { tries: object[] }).tries.map((each) => JSON.stringify(each));
}

/** What a change of one byte puts in at a place. The empty one takes out the byte that is there. */
const PUT_IN = ['', '\r', '\n', ' ', '"', '\\', '{', '}'];

/** Those that a text of JSON can have in it as they are. Put between the halves they leave both, and the text does not say the key. */
const PUT_BETWEEN = [' ', '{', '}'];

for (const [name, lineEnd] of Object.entries(LINE_ENDS)) {
  const body = Buffer.from(`${FIRST}${SECOND}`.replaceAll('\n', lineEnd));
  const places = Array.from({ length: body.length + 1 }, (_, at) => at);

  test(`never a provider's key written to a file: a stream with its halves that is cut off, at every byte: lines that end in ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = SPLIT_KEYS;
      await bench.within(async () => {
        const kept = triesKept(bench, places.map((length) => body.toString('utf8', 0, length)));
        assert.deepEqual([kept.length, places.filter((length) => hasBoth(kept[length] ?? ''))], [places.length, []]);
        assert.deepEqual((JSON.parse(kept.at(-1) ?? '') as { came: BodyRead }).came, struckOut(blockOf(TOGETHER)));
      });
    }));

  test(`never a provider's key written to a file: a stream with its halves, under every change of one byte: lines that end in ${name}`, () =>
    Bench.use(async (bench) => {
      const changes = places.flatMap((at) => PUT_IN.map((put) => ({ put, at })));
      const bodies = changes.map(({ put, at }) => Buffer.concat([body.subarray(0, at), Buffer.from(put), body.subarray(put === '' ? at + 1 : at)]).toString('utf8'));
      const between = [body.indexOf(HALVES[0]) + HALVES[0].length, body.indexOf(HALVES[1])];
      bench.environment = SPLIT_KEYS;
      await bench.within(async () => {
        const kept = triesKept(bench, bodies);
        assert.equal(kept.length, changes.length);
        assert.deepEqual(changes.filter((_, index) => hasBoth(kept[index] ?? '')), between.flatMap((at) => PUT_BETWEEN.map((put) => ({ put, at }))));
      });
    }));
}

/** A made-up key of digits alone, and for each field of a pick that takes a number the numbers that hold it, alone or inside a longer one. */
const DIGITS = '12345678';
const NUMBERS_WITH_IT: Record<string, number[]> = {
  valuation: [12345678],
  trend: [12345678],
  consensus: [12345678],
  news: [12345678],
  softness: [12345678],
  close: [12345678, -12345678, 9123456780.5],
  wins: [0.12345678, 0.9123456781],
  beatsClose: [0.12345678, 0.9123456781],
};

test("never a provider's key written to a file: one of digits alone that an answer says back as a number, in each field that takes one", () =>
  Bench.use(async (bench) => {
    bench.environment = { BENCHMARK_WRITER: DIGITS };
    assert.deepEqual(Object.keys(NUMBERS_WITH_IT), Object.entries(SPREAD_PICK).flatMap(([field, value]) => (typeof value === 'number' ? [field] : [])));
    for (const [field, numbers] of Object.entries(NUMBERS_WITH_IT)) {
      for (const number of numbers) {
        const answer = structuredClone(SPREAD_ANSWER);
        Object.assign(answer.picks.spread, { [field]: number });
        const body = JSON.stringify(answer);
        assert.ok(body.includes(DIGITS));
        const { code, files, said, came } = await leftBy(bench, body);
        assert.deepEqual([code, files.length, came], [1, 2, body.replace(DIGITS, STRUCK_OUT)], `${field}: ${number}`);
        assert.ok(!said.includes(DIGITS), `${field}: ${number}`);
        fs.rmSync(join(bench.home, 'answers'), { recursive: true });
      }
    }
  }));

const [WORD] = HALVES;

/** Ways in which the provider's own count of a turn can hold a made-up key, and what is kept of that count. */
const COUNTED: Record<string, { key: string; written: string; used: unknown; err?: string[] }> = {
  'the name of a field': { key: WORD, written: `"server_tool_use":{"${WORD}":1}`, used: { ...USED, server_tool_use: STRUCK_OUT } },
  'the name of a field, under escapes': { key: WORD, written: `"server_tool_use":{"${escaped(WORD)}":1}`, used: { ...USED, server_tool_use: STRUCK_OUT } },
  'a plain word': { key: WORD, written: `"server_tool_use":{"said":"${WORD}"}`, used: { ...USED, server_tool_use: { said: STRUCK_OUT } } },
  'a text that is not kept': { key: 'a-made-up-key', written: '"server_tool_use":{"said":"a-made-up-key"}', used: { ...USED, server_tool_use: {} } },
  'a number': { key: DIGITS, written: `"server_tool_use":{"web_search_requests":${DIGITS}}`, used: { ...USED, server_tool_use: { web_search_requests: STRUCK_OUT } }, err: ['No pick is kept. The public record would hold a key of this program.'] },
};
for (const [name, { key, written, used, err = [] }] of Object.entries(COUNTED)) {
  test(`never a provider's key written to a file: one that the provider's own count of a turn says back: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = { BENCHMARK_WRITER: key };
      const counted = JSON.stringify({ server_tool_use: AT_END.server_tool_use }).slice(1, -1);
      const body = streamOf(JSON.stringify(SPREAD_ANSWER)).replace(counted, () => written);
      assert.ok(body.includes(written));
      const { call } = provider({ body });
      const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call });
      assert.deepEqual([end.code, end.err, filesUnder(bench).length], [err.length, err, err.length === 0 ? 4 : 1]);
      const { tries } = readJson(join(bench.home, 'answers', 'records', `${SEARCH}.769.${STAMP}.json`)) as { tries: { used: unknown }[] };
      assert.deepEqual(tries.map((each) => each.used), [used]);
      const said = filesUnder(bench).map((file) => readFileSync(join(bench.home, file), 'utf8')).join('\n');
      assert.ok(!plainly(said).includes(key));
    }));
}

const LONGEST_WORD = 'a'.repeat(64);

/** What the provider's own count of a turn can hold in a field more, what a record keeps of that field, and how much it leaves out. */
const ONE_FIELD_MORE: Record<string, { more: unknown; kept: { more?: unknown }; leftOut: number }> = {
  'whole numbers': { more: [0, -7, Number.MAX_SAFE_INTEGER], kept: { more: [0, -7, Number.MAX_SAFE_INTEGER] }, leftOut: 0 },
  'numbers that are not whole, or too large to be exact': { more: [0.5, Number.MAX_SAFE_INTEGER + 1, 1e300], kept: { more: [] }, leftOut: 3 },
  'plain words': { more: ['priority', 'a_tier_2', LONGEST_WORD], kept: { more: ['priority', 'a_tier_2', LONGEST_WORD] }, leftOut: 0 },
  'texts that are no plain word': { more: ['', 'Capitals', 'a-dash', 'a space', 'two\nlines', `${LONGEST_WORD}a`], kept: { more: [] }, leftOut: 6 },
  'one text': { more: 'A made-up text.', kept: {}, leftOut: 1 },
  'what is no number and no text': { more: [null, true, false], kept: { more: [null, true, false] }, leftOut: 0 },
  'lists and fields in one another': { more: { a: [{ b: 1, c: 'A text.' }, ['d', 'A text.']], e: {} }, kept: { more: { a: [{ b: 1 }, ['d']], e: {} } }, leftOut: 2 },
  'fields whose names are no plain word': { more: { [LONGEST_WORD]: 1, [`${LONGEST_WORD}a`]: 1, 'A text.': { b: 1, c: 2 } }, kept: { more: { [LONGEST_WORD]: 1 } }, leftOut: 2 },
};
for (const [name, { more, kept, leftOut }] of Object.entries(ONE_FIELD_MORE)) {
  test(`a record keeps of the provider's own count what is no text and no part of a number, and its plain words, and says how much it leaves out: ${name}`, () =>
    Bench.use(async (bench) => {
      const body = streamOf(JSON.stringify(SPREAD_ANSWER)).replace(JSON.stringify(AT_END), () => JSON.stringify({ ...AT_END, more }));
      assert.equal((await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider({ body }).call })).code, 0);
      const { tries } = readJson(join(bench.home, 'answers', 'records', `${SEARCH}.${PISTONS}.${STAMP}.json`)) as { tries: { used: unknown; usedLeftOut: unknown; cost: unknown }[] };
      assert.deepEqual(tries.map(({ used, usedLeftOut, cost }) => [used, usedLeftOut, cost]), [[{ ...USED, ...kept }, leftOut, COST]]);
    }));
}

test('the control: with a key of digits alone set, the numbers of an answer that does not say it are kept as numbers, and each file has the bytes that it has without one', () =>
  Bench.use(async (bench) => {
    const textsWith = async (environment: Record<string, string>): Promise<string[]> => {
      bench.environment = environment;
      assert.equal((await leftBy(bench, JSON.stringify(SPREAD_ANSWER))).code, 0);
      const texts = filesUnder(bench).map((file) => readFileSync(join(bench.home, file), 'utf8'));
      fs.rmSync(join(bench.home, 'answers'), { recursive: true });
      return texts;
    };
    const texts = await textsWith({ BENCHMARK_WRITER: DIGITS });
    assert.deepEqual(texts, await textsWith({}));
    const [, spread, open = ''] = texts;
    const { side, ...said } = SPREAD_PICK;
    const sha256 = createHash('sha256').update(open).digest('hex');
    const name = { file: `public/${SEARCH}.769.${sha256}.json`, sha256 };
    const kept = { version: 'kept-answer-v2', entrant: SEARCH, game: PISTONS, market: 'spread', side, lineTicks: -20, price: -108, block: BLOCK, ...said, record: name };
    assert.equal(spread, `${JSON.stringify(kept, null, 2)}\n`);
  }));

test('an answer with eight layers of escapes and no key is kept as it came, and one with nine as struck out', () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const answer = structuredClone(SPREAD_ANSWER);
    let layers = 1;
    for (answer.picks.spread.reasons = '"'; layers < 8; layers += 1) answer.picks.spread.reasons = JSON.stringify(answer.picks.spread.reasons).slice(1, -1);
    const eight = JSON.stringify(answer);
    assert.equal((await leftBy(bench, eight)).came, eight);
    fs.rmSync(join(bench.home, 'answers'), { recursive: true });
    answer.picks.spread.reasons = JSON.stringify(answer.picks.spread.reasons).slice(1, -1);
    const { code, files, came } = await leftBy(bench, JSON.stringify(answer));
    assert.deepEqual([code, files.length, came], [1, 2, STRUCK_OUT]);
  }));

test("never a provider's key printed or written to a file: a fault that says one back has it struck out before it is cut, wherever the cut falls", () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const [key = ''] = Object.values(KEYS);
    const limit = 300;
    const whole = (before: string, said: string): string => `picks.spread: Unrecognized key: "${before}${said}"`;
    const least = limit - whole('', key).length;
    for (let length = least - 1; length <= limit; length += 3) {
      forget(bench);
      const before = 'k'.repeat(length);
      const answer = structuredClone(SPREAD_ANSWER);
      Object.assign(answer.picks.spread, { [`${before}${key}`]: 1 });
      const fault = whole(before, '[REDACTED]').slice(0, limit);
      const { err, out } = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider(answer).call });
      assert.deepEqual(err, [`The answer of try 1 on the spread is not used: ${fault}.`, HOLDS_A_SECRET]);
      const text = readFileSync(join(bench.home, (out[1] ?? '').slice('record: '.length)), 'utf8');
      assert.deepEqual((JSON.parse(text) as { check: { faults: string[] } }).check.faults, [fault]);
      assert.doesNotMatch(text, PART_OF_A_KEY);
    }
  }));

test('the control: with each key set, an answer with escapes and backslashes that says none back is kept as it came', () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const reasons = `caf\\u00e9 \\\\ \\" \\/ ${escaped('a-made-up')} \\\\u0061 a-made-up-ke`;
    const body = JSON.stringify(SPREAD_ANSWER).replace('Made up for a test.', reasons);
    assert.equal((await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider(body).call })).code, 0);
    const { answer } = readJson(join(bench.home, 'answers', 'records', `${SEARCH}.769.${STAMP}.json`)) as { answer: { came: string } };
    const { record } = readJson(join(bench.home, 'answers', `${SEARCH}.769.spread.json`)) as { record: { file: string; sha256: string } };
    assert.deepEqual([answer.came, record.sha256], [body, sha256Of(join(bench.home, 'answers', record.file))]);
  }));

test('never a call when what comes of it cannot be kept: a folder that cannot be made ends the ask before it', () =>
  Bench.use(async (bench) => {
    mkdirSync(join(bench.home, 'answers'));
    writeFileSync(join(bench.home, 'answers', 'records'), 'a file in the place of the folder');
    const end = await keep(bench, argvOf(PISTONS), scored(bench));
    assert.deepEqual(end, { code: 1, out: [], err: [`No file can be made in the folder ${join('answers', 'records')} (EEXIST).`] });
    assert.deepEqual(filesUnder(bench), ['answers/records']);
    fs.rmSync(join(bench.home, 'answers', 'records'));
    fs.rmSync(join(bench.home, 'answers', 'public'), { recursive: true });
    writeFileSync(join(bench.home, 'answers', 'public'), 'a file in the place of the folder');
    assert.deepEqual((await keep(bench, argvOf(PISTONS), scored(bench))).err, [`No file can be made in the folder ${join('answers', 'public')} (EEXIST).`]);
  }));

/** Whether the file of the spread's calls says so. */
function saysOfSpread(bench: Bench, says: (state: Record<string, unknown>) => boolean): boolean {
  const path = countFile(bench, 'spread');
  return existsSync(path) && says(readJson(path));
}
/** Whether the answer on the spread is on the disk with no end yet. */
const isWaiting = (bench: Bench): boolean => saysOfSpread(bench, ({ came }) => came !== null);
/** Whether the spread is closed, so that a stop after it left nothing to do. */
const isClosed = (bench: Bench): boolean => saysOfSpread(bench, ({ closed }) => closed !== null);

test('a file is written whole or not at all: stopped at each step of its writing, an ask leaves whole files that the next one does not change, and none that names a public record that is not there; and one that was paid for and has no answer on the disk is told of by the next', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(SPREAD_ANSWER);
    const over = { ...scored(bench), call };
    const later = provider(JSON.stringify(SPREAD_ANSWER, null, 1));
    const wholeFiles = (): string[] => filesUnder(bench).filter((path) => /\.(json|entry)$/.test(path));
    const textsOf = (files: string[]): string[] => files.map((file) => readFileSync(join(bench.home, file), 'utf8'));
    let steps = 0;
    let paidWithNoRecord = 0;
    for (let number = 1; ; number += 1) {
      fs.rmSync(join(bench.home, 'answers'), { recursive: true, force: true });
      const before = sent.length;
      if (!(await stoppedAt(number, () => keepFirst(bench, argvOf(PISTONS), over)))) break;
      const wasPaid = sent.length > before;
      steps = number;
      const files = wholeFiles();
      for (const file of files) assert.ok('version' in readJson(join(bench.home, file)) || file.endsWith('.entry'), `${number}: ${file}`);
      const isThere = (path: string): boolean => existsSync(join(bench.home, 'answers', path));
      for (const file of files) {
        const { public: open, record, asked } = readJson(join(bench.home, file)) as { public?: { file: string }; record?: { file: string }; asked?: { record: string } };
        if (open !== undefined) assert.ok(isThere(open.file), `${number}: ${file}`);
        if (record !== undefined) assert.ok(isThere(record.file), `${number}: ${file}`);
        if (file.endsWith('.entry')) assert.ok(isThere(`public/${SEARCH}.769.${asked?.record}.json`), `${number}: ${file}`);
      }
      const texts = textsOf(files);
      const hasAnswer = isWaiting(bench) || publicIn(bench).some((path) => path.endsWith('.json'));
      const askedBefore = later.sent.length;
      const isDone = isClosed(bench);
      assert.equal((await keepFirst(bench, argvOf(PISTONS), { ...over, call: later.call })).code, isDone ? 1 : 0, String(number));
      assert.equal(later.sent.length - askedBefore, hasAnswer ? 0 : 1, String(number));
      assert.deepEqual(textsOf(files), texts, String(number));
      if (!wasPaid || hasAnswer) continue;
      paidWithNoRecord += 1;
      assert.deepEqual(recordOf(bench, PISTONS)['stoppedBefore'], [{ at: '2026-12-27T18:32:47.000Z', cost: 'not known' }], String(number));
    }
    assert.ok(steps >= 30, String(steps));
    assert.ok(paidWithNoRecord > 0);
  }));

test('never a kept file written through its second name, which a stopped process left beside it: the file stays as it is', () =>
  Bench.use(async (bench) => {
    const path = join(bench.root, 'kept.json');
    assert.equal(createFile(path, 'The first text.'), true);
    fs.linkSync(path, `${path}.${process.pid}.new`);
    assert.equal(createFile(path, 'Another text.'), false);
    assert.equal(readFileSync(path, 'utf8'), 'The first text.');
  }));

test('never a second call for a market that a public record answers: after a stop at any step the next ask makes what is missing from that record, byte for byte, with no call', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(SPREAD_ANSWER);
    const over = { ...scored(bench), call };
    const never = provider(JSON.stringify(SPREAD_ANSWER, null, 1));
    const picks = ['spread.entry', 'spread.json'].map((name) => `answers/${SEARCH}.769.${name}`);
    const textsOf = (): (string | null)[] => picks.map((path) => (existsSync(join(bench.home, path)) ? readFileSync(join(bench.home, path), 'utf8') : null));
    assert.equal((await keepFirst(bench, argvOf(PISTONS), over)).code, 0);
    const whole = textsOf();
    const missing = new Set<number>();
    for (let number = 1; ; number += 1) {
      fs.rmSync(join(bench.home, 'answers'), { recursive: true, force: true });
      if (!(await stoppedAt(number, () => keepFirst(bench, argvOf(PISTONS), over)))) break;
      if (!publicIn(bench).some((path) => path.endsWith('.json'))) continue;
      const left = textsOf();
      missing.add(left.filter((text) => text === null).length);
      await askFirst(bench, argvOf(PISTONS, SEARCH, '--show'), over);
      assert.deepEqual(textsOf(), left, `${number}: --show writes nothing`);
      const nothingToDo = [1, [], 0];
      const isDone = isClosed(bench);
      const { code, err } = await keepFirst(bench, argvOf(PISTONS), { ...over, clock: () => CAPTURED_AT_MS + 60_000, call: never.call });
      assert.deepEqual([code, err, never.sent.length], isDone ? nothingToDo : [0, [], 0], String(number));
      assert.deepEqual(textsOf(), whole, String(number));
    }
    assert.deepEqual([...missing].sort(), [0, 1, 2]);
    assert.ok(sent.length > 1);
  }));

/** How often one ask of a game reads the board: before the call on each of its two markets, and after it. */
const READS_OF_TWO_MARKETS = 4;

test("under the agents' home an ask opens the folder that it keeps in, the days' and the counts of the other one, and nothing else, and no other than its owner can read there", () =>
  Bench.use(async (bench) => {
    for (const [start, folder, other] of [[keep, 'answers', 'trials'], [ask, 'trials', 'answers']] as const) {
      const over = { ...scored(bench), call: provider(PISTONS_ANSWER).call };
      const used = await pathsUsed(bench.home, () => start(bench, argvOf(PISTONS), over));
      const opened = [folder, 'days', `${other}/locks`];
      assert.deepEqual(used.filter((path) => !opened.some((each) => path === each || path.startsWith(`${each}/`))), []);
      if (process.platform === 'win32') continue;
      for (const path of [folder, `${folder}/records`, `${folder}/public`, 'days']) assert.equal(statSync(join(bench.home, path)).mode & 0o777, 0o700, path);
      const days = readdirSync(join(bench.home, 'days')).filter((name) => name.endsWith('.json'));
      assert.equal(days.length, 1);
      for (const path of [...filesUnder(bench), ...days.map((name) => `days/${name}`)]) assert.equal(statSync(join(bench.home, path)).mode & 0o777, 0o600, path);
    }
    assert.deepEqual([bench.requests, bench.calls()], [Array(2 * READS_OF_TWO_MARKETS).fill('nba'), []]);
  }));

test('an ask that is no show needs the home folder, a trial too: without one no model is called', () =>
  Bench.use(async (bench) => {
    bench.environment = { OSPEX_AGENTS_HOME: undefined };
    for (const extra of [[], ['--trial']]) {
      const end = await ask(bench, argvOf(PISTONS, SEARCH, ...extra));
      assert.deepEqual(end, { code: 1, out: [], err: ['OSPEX_AGENTS_HOME must be the full path of a folder that is already there.'] });
    }
    assert.deepEqual(bench.requests, []);
  }));

/** Every object of a JSON schema, by its path. */
function objectsIn(schema: unknown, path = 'answer'): [string, Record<string, unknown>][] {
  if (schema === null || typeof schema !== 'object') return [];
  const { type, properties, items } = schema as { type?: unknown; properties?: Record<string, unknown>; items?: unknown };
  if (type === 'array') return objectsIn(items, `${path}[]`);
  if (type !== 'object') return [];
  return [[path, schema as Record<string, unknown>], ...Object.entries(properties ?? {}).flatMap(([key, child]) => objectsIn(child, `${path}.${key}`))];
}

/** The words of a JSON schema that the provider takes, of those that it could be sent. It refuses each limit of a number or of a list. */
const TAKEN_WORDS = ['additionalProperties', 'anyOf', 'enum', 'items', 'maxLength', 'properties', 'required', 'type'];

/** Every word that a JSON schema uses, at any depth. The names of the fields are none. */
function wordsOf(schema: unknown): Set<string> {
  if (schema === null || typeof schema !== 'object') return new Set();
  if (Array.isArray(schema)) return new Set(schema.flatMap((each) => [...wordsOf(each)]));
  return new Set(
    Object.entries(schema).flatMap(([word, value]) => [word, ...(word === 'properties' ? Object.values(value as object) : [value]).flatMap((each) => [...wordsOf(each)])]),
  );
}

test('the form goes out with the request as a JSON schema that the provider takes: the same fields, all of them required, and no other', () =>
  Bench.use(async (bench) => {
    const pick = Object.keys(SPREAD_PICK);
    const teams = ['home', 'away'];
    const player = Object.keys(PLAYER);
    for (const [game, market, facts] of [
      [PISTONS, 'spread', { 'answer.facts': ['players'] }],
      [PISTONS, 'total', { 'answer.facts': ['players'] }],
      [CANADIENS, 'moneyline', { 'answer.facts': ['players', 'goalies'], 'answer.facts.goalies': teams }],
      [CANADIENS, 'total', { 'answer.facts': ['players', 'goalies'], 'answer.facts.goalies': teams }],
    ] as const) {
      const { call, sent } = provider('{}');
      startOver(bench);
      await ask(bench, argvOf(game), { call });
      const schema = sent.find((request) => marketsAsked(request)[0] === market)?.body.output_config.format.schema;
      const expected = { answer: ['facts', 'picks'], ...facts, 'answer.facts.players[]': player, 'answer.picks': [market], [`answer.picks.${market}`]: pick };
      assert.deepEqual([...wordsOf(schema)].filter((word) => !TAKEN_WORDS.includes(word)), []);
      const objects = objectsIn(schema);
      assert.deepEqual(Object.fromEntries(objects.map(([path, { required }]) => [path, required])), expected);
      for (const [path, { additionalProperties }] of objects) assert.equal(additionalProperties, false, path);
    }
  }));
