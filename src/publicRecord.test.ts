import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { canonicalize } from './canonical.js';
import type { EntrantRow } from './entrants.js';
import { heldText, NotWritten } from './entry.js';
import { readPrices } from './modelCost.js';
import { MODEL_ENTRY_FORM } from './modelEntryForm.js';
import { MODELS } from './modelEntrants.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { entryOf, readPublicRecord, type PublicRecord } from './publicRecord.js';
import {
  argvOf,
  ask,
  BLOCK,
  CANADIENS,
  CANADIENS_ANSWER,
  COST,
  filesUnder,
  MODEL_ADDRESSES,
  MODEL_ROWS,
  PISTONS,
  PISTONS_ANSWER,
  PLAIN,
  provider,
  publicIn,
  readJson,
  scored,
  SEARCH,
  streamOf,
  USED,
} from './testFixtures/askBench.js';
import { Bench, CAPTURED_AT_MS, capturedBoard, changed, gameOf, page } from './testFixtures/picksBench.js';
import type { MarketKey } from './types.js';

const EXAMPLES = fileURLToPath(new URL('../fixtures/entries/', import.meta.url));
const GOOD = JSON.stringify(PISTONS_ANSWER);
const MODEL = MODELS.find(({ entrant }) => entrant === SEARCH)?.model ?? '';
const START_MS = Date.parse('2026-12-28T00:00:00Z');
const OF_THE_MODEL = readdirSync(EXAMPLES).filter((name) => name.startsWith('model-'));

type ModelEntry = Record<string, unknown> & {
  author: string;
  game: PublicRecord['game'];
  market: MarketKey;
  read: { block: number; taken: number; time: number };
  asked: { prompt: string; record: string };
};

const textAt = (bench: Bench, path: string): string => readFileSync(join(bench.home, path), 'utf8');
const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex');
const openIn = (bench: Bench, folder = 'answers'): PublicRecord => readPublicRecord(textAt(bench, publicIn(bench, folder)[0] ?? '')).record;

/** The public record from which an example of the formats would come, with nothing in it that the example does not say. */
function recordBehind(entry: ModelEntry): PublicRecord {
  const { author, game, market, line, price, read, asked, players, goalies, closeLine, closePrice, format: _, units: __, ...pick } = entry;
  const on = { market, ...(line === undefined ? {} : { line }), price, taken: read.taken, changed: read.taken } as PublicRecord['markets'][number];
  return {
    version: 'public-ask-v1',
    at: read.time,
    author,
    game,
    read: { block: read.block, hash: '0x00', time: read.time },
    markets: [on],
    prompt: { file: 'full-v1.txt', version: 'v1', sha256: asked.prompt },
    settings: { model: 'made-up', effort: 'medium', mostOutput: 1, mostSearches: 0 },
    input: { version: 'game-input-v3', text: '' },
    tries: [],
    notAgain: null,
    stoppedBefore: [],
    answer: { version: 'answer-v1', said: { facts: { players, ...(goalies === undefined ? {} : { goalies }) }, picks: { [market]: { ...pick, close: closeLine ?? closePrice } } } },
    cost: { usd: null },
  };
}

/** Their close is no half point, and an answer's is always one. */
const NOT_FROM_AN_ANSWER = ['model-largest-in-plain-letters.entry', 'model-of-4096-bytes.entry'];

test("the formats' own examples of a model's entry: the folder holds seven, and each one fits the form here to the byte", () => {
  assert.equal(OF_THE_MODEL.length, 7);
  for (const name of OF_THE_MODEL) {
    const text = readFileSync(join(EXAMPLES, name), 'utf8');
    assert.equal(heldText(MODEL_ENTRY_FORM, JSON.parse(text)), text, name);
  }
});

type Fields = Record<string, unknown>;
const exampleOf = (name: string): Fields => JSON.parse(readFileSync(join(EXAMPLES, `model-${name}.entry`), 'utf8')) as Fields;
const count = (many: number, word = 'a'): string => Array(many).fill(word).join(' ');
const PLAYER_OF_ONE = { team: 'home', name: 'a', plays: true, note: 'a' };

/** One change each to an example that fits: to the edge of a bound, and past it. */
const BOUNDS: [string, string, Fields, Fields][] = [
  ['units', 'spread', { units: 1 }, { units: 2 }],
  ['a rating', 'spread', { valuation: 5 }, { valuation: 6 }],
  ['a whole rating', 'spread', { trend: 1 }, { trend: 1.5 }],
  ['a driver', 'spread', { driver: 'softness' }, { driver: 'none' }],
  ['no driver', 'spread', { valuation: 1, trend: 1, consensus: 1, news: 1, softness: 1, driver: 'none' }, { valuation: 1, trend: 1, consensus: 1, news: 1, softness: 1 }],
  ['the words of expects', 'spread', { expects: count(40) }, { expects: count(41) }],
  ['the characters of expects', 'spread', { expects: '\u{1F3C0}'.repeat(400) }, { expects: '\u{1F3C0}'.repeat(401) }],
  ['the words of reasons', 'spread', { reasons: count(80) }, { reasons: count(81) }],
  ['the characters of reasons', 'spread', { reasons: 'a'.repeat(800) }, { reasons: 'a'.repeat(801) }],
  ['reasons with a word', 'spread', { reasons: '.' }, { reasons: ' ' }],
  ['how many players', 'spread', { players: Array(6).fill(PLAYER_OF_ONE) }, { players: Array(7).fill(PLAYER_OF_ONE) }],
  ["a player's name", 'spread', { players: [{ ...PLAYER_OF_ONE, name: 'a'.repeat(60) }] }, { players: [{ ...PLAYER_OF_ONE, name: 'a'.repeat(61) }] }],
  ["a player's note", 'spread', { players: [{ ...PLAYER_OF_ONE, note: count(15) }] }, { players: [{ ...PLAYER_OF_ONE, note: count(16) }] }],
  ["a player's team", 'spread', { players: [PLAYER_OF_ONE] }, { players: [{ ...PLAYER_OF_ONE, team: 'over' }] }],
  ['goalies in hockey', 'moneyline', { goalies: { away: null, home: null } }, { goalies: undefined }],
  ['no goalies elsewhere', 'spread', {}, { goalies: { away: null, home: null } }],
  ['the close of a moneyline', 'moneyline', { closePrice: 100000 }, { closePrice: 100001 }],
  ['the close of a spread', 'spread', { closeLine: -999.9 }, { closeLine: -1000 }],
  ['the close of a total', 'total', { closeLine: 0.1 }, { closeLine: 0 }],
  ['one close', 'spread', {}, { closePrice: -110 }],
  ['a chance', 'spread', { wins: 1 }, { wins: 1.0001 }],
  ['the places of a chance', 'spread', { beatsClose: 0.1234 }, { beatsClose: 0.12345 }],
  ['a passing', 'spread', { wouldPass: true }, { wouldPass: 'yes' }],
  ['a hash', 'spread', { asked: { prompt: '0'.repeat(64), record: 'f'.repeat(64) } }, { asked: { prompt: '0'.repeat(64), record: 'F'.repeat(64) } }],
  ['the fields', 'spread', {}, { words: 'a' }],
];
for (const [name, example, within, beyond] of BOUNDS) {
  test(`never a model's entry that does not fit its format: ${name}`, () => {
    const withChange = (change: Fields): unknown => JSON.parse(JSON.stringify({ ...exampleOf(example), ...change }));
    assert.ok(heldText(MODEL_ENTRY_FORM, withChange(within)).length > 0);
    assert.throws(() => heldText(MODEL_ENTRY_FORM, withChange(beyond)), NotWritten);
  });
}

for (const name of OF_THE_MODEL.filter((each) => !NOT_FROM_AN_ANSWER.includes(each))) {
  test(`the formats' own example, made again from its public record alone, byte for byte: ${name}`, () => {
    const text = readFileSync(join(EXAMPLES, name), 'utf8');
    const entry = JSON.parse(text) as ModelEntry;
    assert.equal(entryOf({ text: '', sha256: entry.asked.record, record: recordBehind(entry) }, entry.market), text);
  });
}

test("never an entry with other bytes than its public record alone gives: every entry of an ask is made again from that file, and names the file's SHA-256", () =>
  Bench.use(async (bench) => {
    for (const [game, answer] of [[PISTONS, PISTONS_ANSWER], [CANADIENS, CANADIENS_ANSWER]] as const) {
      assert.equal((await ask(bench, argvOf(game), { ...scored(bench), call: provider(JSON.stringify(answer)).call })).code, 0);
      const [path = ''] = publicIn(bench).filter((each) => each.includes(`.${game}.`));
      const text = textAt(bench, path);
      assert.equal(basename(path), `${SEARCH}.${game}.${sha256Of(text)}.json`);
      for (const market of Object.keys(answer.picks) as MarketKey[]) {
        const entry = textAt(bench, `answers/${SEARCH}.${game}.${market}.entry`);
        assert.equal(entryOf(readPublicRecord(text), market), entry);
        const { author, asked } = JSON.parse(entry) as ModelEntry;
        assert.deepEqual([author, asked.record], [MODEL_ADDRESSES[SEARCH], sha256Of(text)]);
      }
    }
  }));

const TOKENS = { input: 1234, output: 567, cacheWritten: 0, cacheRead: 0 };

test('what a public record holds, whole, and how it is written: the bytes of RFC 8785, with no line end', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const refused = GOOD.replace('"news":5', '"news":6').replace('{"side":"away"', '{"side":"away","a query of its own":1');
    const shown = await ask(bench, argvOf(PISTONS, SEARCH, '--show'), over);
    const { call } = provider(refused, GOOD);
    let now = CAPTURED_AT_MS;
    assert.equal((await ask(bench, argvOf(PISTONS), { ...over, clock: () => now, call: (...args) => call(...args).finally(() => (now += 61_500)) })).code, 0);
    const text = textAt(bench, publicIn(bench)[0] ?? '');
    const at = CAPTURED_AT_MS / MS_PER_SECOND;
    const price = readPrices()[MODEL];
    const each = { model: MODEL, why: null, tokens: TOKENS, searches: 1, usd: COST, price };
    const taken = Math.floor(Date.parse('2026-12-27T18:31:50Z') / MS_PER_SECOND);
    assert.deepEqual(JSON.parse(text), {
      version: 'public-ask-v1',
      at,
      author: MODEL_ADDRESSES[SEARCH],
      game: { id: 769, league: 'nba', away: 'Portland Trail Blazers', home: 'Detroit Pistons' },
      read: { block: Number(BLOCK.number), hash: BLOCK.hash, time: Number(BLOCK.time) },
      markets: [
        { market: 'spread', line: { away: 2, home: -2 }, price: { away: -108, home: -111 }, taken, changed: Date.parse('2026-12-27T18:29:50Z') / MS_PER_SECOND },
        { market: 'total', line: 218, price: { over: -110, under: -110 }, taken, changed: Date.parse('2026-12-27T15:29:45Z') / MS_PER_SECOND },
      ],
      prompt: { file: 'full-v1.txt', version: 'v1', sha256: sha256Of(readFileSync(join(over.prompts, 'full-v1.txt'), 'utf8')) },
      settings: { model: MODEL, effort: 'medium', mostOutput: 32000, mostSearches: 5 },
      input: { version: 'game-input-v3', text: shown.out.at(-1) },
      tries: [
        {
          ...each,
          at,
          seconds: 61.5,
          sent: 'first',
          end: 'faults',
          faults: [
            { place: 'picks.spread.news', message: 'Invalid option: expected one of 1|2|3|4|5' },
            { place: 'picks.spread', message: 'a field that the form does not have' },
          ],
        },
        { ...each, at: Math.floor(at + 61.5), seconds: 61.5, sent: 'correction', end: 'kept', faults: [] },
      ],
      notAgain: null,
      stoppedBefore: [],
      answer: { version: 'answer-v1', said: PISTONS_ANSWER },
      cost: { usd: 0.052552 },
    });
    assert.deepEqual([canonicalize(JSON.parse(text)), text.includes('a query of its own')], [text, false]);
  }));

/** What the provider said with a call, each time with words of its own, and the one word that a public record has for it. */
const OWN_WORDS = 'org-made-up: Slow down';
const errorEvent = `event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"${OWN_WORDS}"}}\n\n`;
const NO_ANSWERS = [
  ['http error', { status: 429, body: `{"type":"error","error":{"type":"rate_limit_error","message":"${OWN_WORDS}"}}` }],
  ['provider error', { body: streamOf(GOOD) + errorEvent }],
  ['broke off', { status: null, id: null, broken: OWN_WORDS }],
  ['cut off', { body: streamOf(GOOD).slice(0, -200) }],
  ['not finished', { body: streamOf(GOOD, OWN_WORDS) }],
  ['no text', { body: streamOf(' ') }],
] as const;

for (const [why, came] of NO_ANSWERS) {
  test(`never a text of the provider's own, a search's words or a page's address in a public record, which is there with no answer too: ${why}`, () =>
    Bench.use(async (bench) => {
      assert.equal((await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider(came).call })).code, 1);
      const { tries, answer } = openIn(bench);
      assert.deepEqual([tries.map((each) => [each.end, each.why, each.sent, each.faults]), answer.said], [Array(2).fill(['no answer', why, 'first', []]), null]);
      for (const own of ['org-made-up', 'a made-up query', 'example.com', 'A made-up page', 'msg_made_up', 'req_made_up']) {
        assert.ok(!textAt(bench, publicIn(bench)[0] ?? '').includes(own), own);
      }
    }));
}

/** Names of a model as a provider could write them, and what a public record has for each. */
const MODEL_NAMES = [
  ['a', 'a'],
  ['made-up-5.6-20261221', 'made-up-5.6-20261221'],
  ['a'.repeat(64), 'a'.repeat(64)],
  ...['', 'other model', 'Made-Up', 'made_up', 'made--up', '-made', 'made.', 'org/made-up', 'made-up\n', 'mäde', 'a'.repeat(65), 'another model'].map((name) => [name, 'another model']),
];

test("the provider's name for its model is there as a plain token, and any other is the one fixed word, which is no such token", () =>
  Bench.use(async (bench) => {
    for (const [index, [name = '', kept]] of MODEL_NAMES.entries()) {
      const body = streamOf(GOOD).replace(`"model":"${MODEL}"`, `"model":${JSON.stringify(name)}`);
      const clock = (): number => CAPTURED_AT_MS + index * MS_PER_SECOND;
      assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, '--trial'), { ...scored(bench), clock, call: provider({ body }).call })).code, 0, name);
      const [open] = publicIn(bench, 'trials').map((path) => readPublicRecord(textAt(bench, path)).record).filter(({ at }) => at === clock() / MS_PER_SECOND);
      assert.deepEqual([open?.tries[0]?.model, open?.tries[0]?.usd], [kept, null], name);
    }
  }));

test('what is not known is null and never zero: the tokens, the searches and the cost of a call that said none of them', () =>
  Bench.use(async (bench) => {
    await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider({ status: null, id: null, broken: 'made up' }).call });
    const { tries, cost } = openIn(bench);
    assert.deepEqual([tries[0]?.model, tries[0]?.tokens, tries[0]?.searches, tries[0]?.usd, cost.usd], [
      null, { input: null, output: null, cacheWritten: null, cacheRead: null }, null, null, null,
    ]);
    const counted = JSON.stringify(USED.server_tool_use);
    await ask(bench, argvOf(PISTONS, PLAIN), { ...scored(bench), call: provider({ body: streamOf(GOOD).replace(counted, '{}') }).call });
    const plain = publicIn(bench).find((path) => path.includes(PLAIN)) ?? '';
    assert.deepEqual(readPublicRecord(textAt(bench, plain)).record.tries.map(({ searches, usd }) => [searches, usd]), [[null, null]]);
  }));

const KEY = '12341234';

test('never a public record that holds a key: nothing public is written, the ask has its own record with the reason, and no entry and no kept answer', () =>
  Bench.use(async (bench) => {
    bench.environment = { BENCHMARK_WRITER: KEY };
    const body = streamOf(GOOD).replace('"input_tokens":1234,', `"input_tokens":${KEY},`);
    const end = await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider({ body }).call });
    const why = 'The public record would hold a key of this program.';
    assert.deepEqual([end.code, end.err], [1, [`No pick is kept. ${why}`]]);
    const files = filesUnder(bench);
    assert.deepEqual([files.length, readJson(join(bench.home, files[0] ?? ''))['public']], [1, { file: null, why }]);
    assert.ok(!textAt(bench, files[0] ?? '').includes(KEY));
  }));

test('never a public record written over: a file that has its name stays as it is', () =>
  Bench.use(async (bench) => {
    const over = { ...scored(bench), call: provider('{}').call };
    assert.equal((await ask(bench, argvOf(PISTONS), over)).code, 1);
    const [path = ''] = publicIn(bench);
    writeFileSync(join(bench.home, path), 'other bytes');
    assert.equal((await ask(bench, argvOf(PISTONS), over)).code, 1);
    assert.deepEqual([publicIn(bench), textAt(bench, path)], [[path], 'other bytes']);
  }));

/** Changes to a public record that leave its name. */
const NOT_ITS_BYTES: Record<string, (text: string) => string> = {
  'half of it': (text) => text.slice(0, text.length / 2),
  nothing: () => '',
  'another side': (text) => text.replace('"side":"away"', '"side":"home"'),
  'a line end more': (text) => `${text}\n`,
};
for (const [name, change] of Object.entries(NOT_ITS_BYTES)) {
  test(`never an entry or a kept answer from a public record whose bytes do not have the hash in its name: it is left and named in a line, and the market is asked: ${name}`, () =>
    Bench.use(async (bench) => {
      const over = scored(bench);
      assert.equal((await ask(bench, argvOf(PISTONS), { ...over, call: provider(GOOD).call })).code, 0);
      const [path = ''] = publicIn(bench);
      const bytes = change(textAt(bench, path));
      rmSync(join(bench.home, 'answers'), { recursive: true });
      mkdirSync(dirname(join(bench.home, path)), { recursive: true });
      writeFileSync(join(bench.home, path), bytes);
      const { call, sent } = provider(GOOD.replace('"side":"away"', '"side":"home"'));
      const end = await ask(bench, argvOf(PISTONS), { ...over, clock: () => CAPTURED_AT_MS + 5000, call });
      assert.deepEqual([end.code, end.err, sent.length], [0, [`The public record ${basename(path)} is not used: its bytes are not those that its name says.`], 1]);
      assert.deepEqual([textAt(bench, path), publicIn(bench).length], [bytes, 2]);
      assert.equal((JSON.parse(textAt(bench, `answers/${SEARCH}.769.spread.entry`)) as ModelEntry)['side'], 'home');
    }));
}

test('never a public record of another game or another entrant used for a pick: each ask makes its own', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const { call, sent } = provider(GOOD);
    for (const entrant of [SEARCH, PLAIN]) assert.equal((await ask(bench, argvOf(PISTONS, entrant), { ...over, call })).code, 0);
    assert.equal((await ask(bench, argvOf(CANADIENS), { ...over, call: provider(JSON.stringify(CANADIENS_ANSWER)).call })).code, 0);
    assert.deepEqual([sent.length, publicIn(bench).length], [2, 3]);
    const authors = [SEARCH, PLAIN].map((entrant) => (JSON.parse(textAt(bench, `answers/${entrant}.769.spread.entry`)) as ModelEntry).author);
    assert.deepEqual(authors, [MODEL_ADDRESSES[SEARCH], MODEL_ADDRESSES[PLAIN]]);
  }));

const rowOf = (over: Partial<EntrantRow>): EntrantRow[] => MODEL_ROWS.filter(({ entrant }) => entrant === SEARCH).map((row) => ({ ...row, ...over }));
const AT = Number(BLOCK.number);

test('never a call for an entrant with no row that counts at the block of the read; a trial and --show need none', () =>
  Bench.use(async (bench) => {
    const none = `${SEARCH} is not in the list of entrants at block ${AT}, and an entry needs its address.`;
    for (const rows of [[], rowOf({ first: AT + 1 }), rowOf({ last: AT - 1 }), MODEL_ROWS.filter(({ entrant }) => entrant === PLAIN)]) {
      const over = scored(bench, rows);
      assert.deepEqual(await ask(bench, argvOf(PISTONS), over), { code: 1, out: [], err: [none] });
      assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, '--show'), over)).code, 0);
    }
    assert.deepEqual(filesUnder(bench), []);
    assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, '--trial'), { ...scored(bench, []), call: provider(GOOD).call })).code, 0);
    assert.equal((await ask(bench, argvOf(PISTONS), { ...scored(bench, rowOf({ first: AT, last: AT })), call: provider(GOOD).call })).code, 0);
  }));

test('never an entry of a trial: its public record is under trials/, with no author', () =>
  Bench.use(async (bench) => {
    for (const [over, extra] of [[scored(bench), ['--trial']], [{}, []]] as const) {
      assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, ...extra), { ...over, call: provider(GOOD).call })).code, 0);
    }
    const files = filesUnder(bench);
    assert.deepEqual([files.filter((path) => path.endsWith('.entry') || !path.startsWith('trials/')), openIn(bench, 'trials').author], [[], null]);
    assert.equal(publicIn(bench, 'trials').length, 2);
  }));

test('never an entry once the game has started, though it was asked before: the two records and the kept answers are there, and a line says why', () =>
  Bench.use(async (bench) => {
    let now = START_MS - 1;
    const { call } = provider(GOOD);
    const end = await ask(bench, argvOf(PISTONS), { ...scored(bench), clock: () => now, call: (...args) => call(...args).finally(() => (now = START_MS)) });
    assert.deepEqual([end.code, end.err], [1, ['No entry was written: Game 769 has started.']]);
    const files = filesUnder(bench);
    assert.deepEqual([files.length, files.some((path) => path.endsWith('.entry')), existsSync(join(bench.home, `answers/${SEARCH}.769.spread.json`))], [4, false, true]);
  }));

test('never a later entry once the game has started: the one that was written before is told of, and both kept answers are there', () =>
  Bench.use(async (bench) => {
    const clock = (): number => (Object.keys(bench.entries()).length > 0 ? START_MS : START_MS - 1);
    const end = await ask(bench, argvOf(PISTONS), { ...scored(bench), clock, call: provider(GOOD).call });
    assert.deepEqual([end.code, end.err], [1, ['No other entry was written: Game 769 has started.']]);
    assert.deepEqual(Object.keys(bench.entries()), [`${SEARCH}.769.spread.entry`]);
    assert.deepEqual(end.out.filter((line) => /^(spread|total): /.test(line)).map((line) => line.split(',')[0]), ['spread: entry', `spread: ${PISTONS_ANSWER.picks.spread.side}`, `total: ${PISTONS_ANSWER.picks.total.side}`]);
  }));

/** A letter of three bytes, so that a text within its count of characters can be too long for an entry. */
const WIDE = '\u5c71';
const inSpread = (fields: object): string => JSON.stringify({ ...PISTONS_ANSWER, picks: { ...PISTONS_ANSWER.picks, spread: { ...PISTONS_ANSWER.picks.spread, ...fields } } });

test('an answer whose entry would be too long is a fault while the second try is open, and that try is told so', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(inSpread({ expects: WIDE.repeat(400), reasons: WIDE.repeat(800) }), GOOD);
    const end = await ask(bench, argvOf(PISTONS), { ...scored(bench), call });
    const fault = 'picks.spread: with the facts it makes no entry. The entry has more than 4096 bytes';
    assert.deepEqual([end.code, end.err, sent.length], [0, [`The answer of try 1 is not used: ${fault}.`], 2]);
    assert.ok(JSON.stringify(sent[1]?.body.messages.at(-1)).includes(fault));
    assert.deepEqual(openIn(bench).tries[0]?.faults, [{ place: 'picks.spread', message: 'with the facts it makes no entry. The entry has more than 4096 bytes' }]);
  }));

const codesOf = (text: string): string => Array.from(text, (letter) => `U+${letter.codePointAt(0)?.toString(16)}`).join(' ');

/** Values at an edge that an entry's form has and that the answer's form holds too: just within it, and just beyond it. */
const EDGES: [string, unknown, unknown][] = [
  ['wins', 0.1234, 0.12345],
  ['beatsClose', 0.0001, 0.00001],
  ['wins', 1, 0.99999],
  ['reasons', 'a\u00a0b', 'a\u180eb'],
  ['expects', 'a\ufffdb', 'a\ud83cb'],
  ['reasons', 'a\ufdcfb', 'a\ufdd0b'],
  ['reasons', 'a\u{10fffd}b', 'a\u{10ffff}b'],
  ['expects', 'a\u2764b', 'a\u2764\ufe0fb'],
];
for (const [field, within, beyond] of EDGES) {
  test(`the check holds an answer to what an entry can say: ${field}, ${typeof beyond === 'string' ? codesOf(beyond) : String(beyond)}`, () =>
    Bench.use(async (bench) => {
      const refused = await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider(inSpread({ [field]: beyond })).call });
      assert.deepEqual([refused.code, refused.err.length], [1, 2]);
      assert.match(refused.err[0] ?? '', new RegExp(`^The answer of try 1 is not used: picks\\.spread\\.${field}: `));
      const taken = await ask(bench, argvOf(PISTONS), { ...scored(bench), clock: () => CAPTURED_AT_MS + MS_PER_SECOND, call: provider(inSpread({ [field]: within })).call });
      assert.deepEqual([taken.code, taken.err], [0, []]);
      assert.deepEqual((JSON.parse(textAt(bench, `answers/${SEARCH}.769.spread.entry`)) as ModelEntry)[field], within);
    }));
}

test('an ask for one market alone has a record and an entry of that market alone', () =>
  Bench.use(async (bench) => {
    bench.board = capturedBoard();
    bench.board.nba[0] = page(
      changed('nba', (listing) => {
        const { value } = gameOf(listing, PISTONS).reference as { value: Record<string, object> };
        delete value['spread'];
      }),
    );
    const { facts, picks: { total } } = PISTONS_ANSWER;
    assert.equal((await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider(JSON.stringify({ facts, picks: { total } })).call })).code, 0);
    assert.deepEqual(openIn(bench).markets.map(({ market }) => market), ['total']);
    assert.deepEqual(filesUnder(bench).filter((path) => path.endsWith('.entry')), [`answers/${SEARCH}.769.total.entry`]);
  }));

test('never a public record read that is written in another way than its fields give', () =>
  Bench.use(async (bench) => {
    await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider(GOOD).call });
    const text = textAt(bench, publicIn(bench)[0] ?? '');
    assert.equal(readPublicRecord(text).text, text);
    for (const other of [`${text}\n`, `\ufeff${text}`, JSON.stringify(JSON.parse(text), null, 1), text.replace('{', '{"more":1,'), text.replace('"public-ask-v1"', '"public-ask-v2"')]) {
      assert.throws(() => readPublicRecord(other));
    }
  }));
