import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { canonicalize } from './canonical.js';
import type { Ask } from './ask.js';
import { keepAsk, openAskOf, type KeptFiles } from './askKeep.js';
import { askTwice, type Leave } from './askTries.js';
import type { EntrantRow } from './entrants.js';
import { heldText, MOST_BYTES, NotWritten } from './entry.js';
import { marketNumber } from './marketNumber.js';
import { checkAnswer, MOST_PLAYERS } from './modelAnswer.js';
import { readPrices } from './modelCost.js';
import { MODEL_ENTRY_FORM } from './modelEntryForm.js';
import { MODELS } from './modelEntrants.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { entryOf, misfitsOf, picksIn, publicName, publicRecords, readPublicRecord, STOOD, type Again, type KeptPublic, type PublicRecord } from './publicRecord.js';
import {
  argvOf,
  ask,
  askFirst,
  BLOCK,
  CANADIENS,
  CANADIENS_ANSWER,
  CLOSED_BY,
  closing,
  COST,
  filesUnder,
  forget,
  keep,
  keepFirst,
  MODEL_ADDRESSES,
  MODEL_ROWS,
  OLD_ASKS,
  PISTONS,
  PISTONS_ANSWER,
  PLAIN,
  provider,
  publicIn,
  readJson,
  scored,
  SEARCH,
  SEARCHED,
  SPREAD_ANSWER,
  STAMP,
  startOver,
  streamOf,
  USED,
} from './testFixtures/askBench.js';
import { Bench, boardFetchedAt, CAPTURED_AT_MS, capturedBoard, changed, gameOf, page } from './testFixtures/picksBench.js';
import type { MarketKey } from './types.js';

const EXAMPLES = fileURLToPath(new URL('../fixtures/entries/', import.meta.url));
const GOOD = JSON.stringify(SPREAD_ANSWER);
const MODEL = MODELS.find(({ entrant }) => entrant === SEARCH)?.model ?? '';
const START_MS = Date.parse('2026-12-28T00:00:00Z');
/** What is said of the Pistons' game from its start on: also of its next market, when that one's turn comes. */
const STARTED = 'Game 769 has started.';

/**
 * The formats' own examples of a model's entry. They show the form and nothing else: none of them was made from a public
 * record, and none is made up for them here. No answer could give `model-largest-in-plain-letters` or
 * `model-of-4096-bytes`: their closes are no half points.
 */
const OF_THE_FORMATS = readdirSync(EXAMPLES).filter((name) => name.startsWith('model-'));

type ModelEntry = Record<string, unknown> & { author: string; asked: { prompt: string; record: string } };

const textAt = (bench: Bench, path: string): string => readFileSync(join(bench.home, path), 'utf8');
const sha256Of = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
const openAt = (bench: Bench, path: string): KeptPublic => readPublicRecord(readFileSync(join(bench.home, path)));
const openIn = (bench: Bench, folder = 'answers'): Current => currentAt(bench, publicIn(bench, folder)[0] ?? '');

/** A record of the form that `ask` writes now. */
type Current = Extract<PublicRecord, { after: unknown }>;

function currentAt(bench: Bench, path: string): Current {
  const { record } = openAt(bench, path);
  assert.ok('after' in record, `${path} is of the old form`);
  return record;
}

test("the formats' own examples of a model's entry: the folder holds seven, and each one is taken and written back to the byte", () => {
  assert.equal(OF_THE_FORMATS.length, 7);
  for (const name of OF_THE_FORMATS) {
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

const ASKED = 'made-up-model';
const MARKETS_OF_AN_OLD_ASK = 2;

/**
 * Asks of a made-up model, by their games, as `ask` wrote them when a record was of both markets: the file of each one's public record, with the file of
 * each entry that was made from it beside it. Each reaches another edge of what an ask can say.
 */
const PAIRS: Record<string, string> = {
  [PISTONS]: 'a spread and a total',
  [CANADIENS]: 'a moneyline and a total, with one goalie not known',
  '781': 'entries as long as one can be',
  '763': 'the least that an answer can say, after a call that gave none',
};
const pairedEntries = (): string[] => readdirSync(OLD_ASKS).filter((name) => name.endsWith('.entry'));

for (const [game, what] of Object.entries(PAIRS)) {
  test(`never an entry with other bytes than its public record alone gives: the file of a record, read as \`ask\` reads it, gives each entry that is kept beside it, byte for byte: ${what}`, () => {
    const { records, notUsed } = publicRecords(OLD_ASKS, ASKED, game);
    const [open] = records;
    assert.ok(open !== undefined && records.length === 1);
    assert.deepEqual(notUsed, []);
    const made = Object.fromEntries(picksIn(open).map((market) => [`${ASKED}.${game}.${market}.entry`, Buffer.from(entryOf(open, market))]));
    const kept = pairedEntries().filter((name) => name.startsWith(`${ASKED}.${game}.`));
    assert.deepEqual(made, Object.fromEntries(kept.map((name) => [name, readFileSync(join(OLD_ASKS, name))])));
    assert.equal(kept.length, MARKETS_OF_AN_OLD_ASK);
  });
}

test('the asks beside their entries reach the edges of what one can say, and no file there is left out of the case above', () => {
  assert.equal(readdirSync(OLD_ASKS).length, Object.keys(PAIRS).length + pairedEntries().length);
  assert.equal(pairedEntries().length, MARKETS_OF_AN_OLD_ASK * Object.keys(PAIRS).length);
  const entries = pairedEntries().map((name) => readFileSync(join(OLD_ASKS, name)));
  const said = entries.map((bytes) => JSON.parse(bytes.toString('utf8')) as Fields & { players: unknown[] });
  assert.deepEqual([...new Set(said.map(({ market }) => market))].sort(), ['moneyline', 'spread', 'total']);
  assert.deepEqual([Math.min(...said.map(({ players }) => players.length)), Math.max(...said.map(({ players }) => players.length))], [0, MOST_PLAYERS]);
  assert.equal(entries.filter(({ length }) => length === MOST_BYTES).length, MARKETS_OF_AN_OLD_ASK);
  assert.ok(said.some(({ goalies }) => goalies !== undefined));
  assert.ok(said.some(({ driver }) => driver === 'none'));
});

test("never an entry with other bytes than its public record alone gives: every entry of an ask is made again from that file, and names the file's SHA-256", () =>
  Bench.use(async (bench) => {
    for (const [game, answer] of [[PISTONS, PISTONS_ANSWER], [CANADIENS, CANADIENS_ANSWER]] as const) {
      assert.equal((await keep(bench, argvOf(game), { ...scored(bench), call: provider(answer).call })).code, 0);
      for (const market of Object.keys(answer.picks) as MarketKey[]) {
        const [path = '', ...others] = publicIn(bench).filter((each) => each.includes(`.${game}.`) && currentAt(bench, each).markets[0]?.market === market);
        assert.deepEqual(others, []);
        const text = textAt(bench, path);
        assert.equal(basename(path), `${SEARCH}.${game}.${sha256Of(text)}.json`);
        const entry = textAt(bench, `answers/${SEARCH}.${game}.${market}.entry`);
        assert.equal(entryOf(openAt(bench, path), market), entry);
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
    const shown = await askFirst(bench, argvOf(PISTONS, SEARCH, '--show'), over);
    const { call } = provider(refused, GOOD);
    let now = CAPTURED_AT_MS;
    assert.equal((await keepFirst(bench, argvOf(PISTONS), { ...over, clock: () => now, call: (...args) => call(...args).finally(() => (now += 61_500)) })).code, 0);
    const text = textAt(bench, publicIn(bench)[0] ?? '');
    const at = CAPTURED_AT_MS / MS_PER_SECOND;
    const price = readPrices()[MODEL];
    const taken = Math.floor(Date.parse('2026-12-27T18:31:50Z') / MS_PER_SECOND);
    const number = { line: { away: 2, home: -2 }, price: { away: -108, home: -111 }, taken, changed: Date.parse('2026-12-27T18:29:50Z') / MS_PER_SECOND };
    const read = { block: Number(BLOCK.number), hash: BLOCK.hash, time: Number(BLOCK.time) };
    const each = { model: MODEL, why: null, tokens: TOKENS, searches: 1, usd: COST, price, searched: [SEARCHED], again: { end: 'stood', why: null, late: false, read, ...number } };
    assert.deepEqual(JSON.parse(text), {
      version: 'public-ask-v2',
      after: null,
      at,
      author: MODEL_ADDRESSES[SEARCH],
      game: { id: 769, league: 'nba', away: 'Portland Trail Blazers', home: 'Detroit Pistons' },
      read,
      markets: [{ market: 'spread', ...number }],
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
      answer: { version: 'answer-v1', said: SPREAD_ANSWER },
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
  test(`never a text of the provider's own, or a model's text before its answer, in a public record, which is there with no answer too: ${why}`, () =>
    Bench.use(async (bench) => {
      assert.equal((await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider(came).call })).code, 1);
      const { tries, answer } = openIn(bench);
      const calls = why === 'http error' ? 1 : 2;
      assert.deepEqual([tries.map((each) => [each.end, each.why, each.sent, each.faults]), answer.said], [Array(calls).fill(['no answer', why, 'first', []]), null]);
      for (const own of ['org-made-up', 'A made-up text before a search.', 'bWFkZSB1cA', 'msg_made_up', 'req_made_up']) {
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
      startOver(bench);
      assert.equal((await askFirst(bench, argvOf(PISTONS, SEARCH, '--trial'), { ...scored(bench), clock, call: provider({ body }).call })).code, 0, name);
      const [open] = publicIn(bench, 'trials').map((path) => openAt(bench, path).record).filter(({ at }) => at === clock() / MS_PER_SECOND);
      assert.deepEqual([open?.tries[0]?.model, open?.tries[0]?.usd], [kept, null], name);
    }
  }));

test('what is not known is null and never zero: the tokens, the searches and the cost of a call that said none of them', () =>
  Bench.use(async (bench) => {
    await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider({ status: null, id: null, broken: 'made up' }).call });
    const { tries, cost } = openIn(bench);
    assert.deepEqual([tries[0]?.model, tries[0]?.tokens, tries[0]?.searches, tries[0]?.usd, cost.usd], [
      null, { input: null, output: null, cacheWritten: null, cacheRead: null }, null, null, null,
    ]);
    const counted = JSON.stringify(USED.server_tool_use);
    await keepFirst(bench, argvOf(PISTONS, PLAIN), { ...scored(bench), call: provider({ body: streamOf(GOOD).replace(counted, '{}') }).call });
    const plain = publicIn(bench).find((path) => path.includes(PLAIN)) ?? '';
    assert.deepEqual(openAt(bench, plain).record.tries.map(({ searches, usd }) => [searches, usd]), [[null, null]]);
  }));

/** An ask of the spread that is made by hand, so that `change` can put in what no board may give. */
function askByHand(change: Partial<Ask>): Ask {
  const [entrant] = MODELS;
  assert.ok(entrant);
  const number = marketNumber(gameOf(changed('nba', () => undefined), PISTONS), 'spread', CAPTURED_AT_MS);
  assert.ok(!('why' in number), 'the board has no number for the spread');
  const prompt = { file: 'full-v1.txt', version: 'v1', isDraft: false, sha256: '0'.repeat(64), text: 'Made up.' };
  return { entrant, author: MODEL_ADDRESSES[SEARCH] ?? null, game: PISTONS, league: 'nba', away: 'Away', home: 'Home', start: START_MS, block: BLOCK, asked: [{ market: 'spread', number }], prompt, input: 'Made up.', at: CAPTURED_AT_MS, trial: false, ...change };
}

const STANDS: Again = { end: STOOD, why: null, late: false, read: null };

/** What is kept of an ask that is made by hand and has a good answer, whose number stood. */
async function keptOfAsk(bench: Bench, change: Partial<Ask>): Promise<KeptFiles> {
  const made = askByHand(change);
  const clock = (): number => made.at;
  const stands = { again: STANDS, start: made.start, takenAt: made.at };
  const begins = (): Promise<Leave> => Promise.resolve({ at: made.at, countAt: made.at });
  const tried = await askTwice(made, 'a-made-up-key', { call: provider(GOOD).call, prices: {}, clock, count: clock }, { most: 1, begins, settles: () => Promise.resolve(stands) });
  if (typeof tried === 'string') assert.fail(tried);
  const place = { home: bench.home, trial: made.trial, entrant: made.entrant.entrant, game: made.game };
  return keepAsk(place, openAskOf(made, { ...tried, callsBefore: 0, stoppedBefore: [], after: null }), { ...stands, notAgain: tried.notAgain }, clock);
}

/** Things that are thrown and are no refusal of this program, though one passes for it and one cannot be asked. */
const NO_REFUSALS: Record<string, unknown> = {
  'a thing that passes for a refusal of this program': Object.create(NotWritten.prototype, { message: { value: 'a made-up text' } }),
  'a thing that throws when its kind is asked for': new Proxy({}, {
    getPrototypeOf: () => {
      throw new TypeError('a made-up text');
    },
  }),
};

test('never a thing that is thrown taken for a refusal where a pick is held to the format of an entry: it is thrown on as it is', () => {
  const good = checkAnswer(GOOD, 'nba', ['spread']).said?.picks['spread'];
  assert.ok(good, 'the good answer has no pick on the spread');
  for (const [what, thrown] of Object.entries(NO_REFUSALS)) {
    const pick = {
      ...good,
      get side(): typeof good.side {
        throw thrown;
      },
    };
    let came: unknown;
    try {
      came = misfitsOf(askByHand({}), { facts: {}, picks: { spread: pick } });
    } catch (error) {
      came = error;
    }
    assert.ok(came === thrown, what);
  }
});

/** Texts that are not a block's hash as the chain writes one. */
const NO_HASHES = ['', 'A made-up text of the board.', BLOCK.hash.slice(2), BLOCK.hash.slice(0, -1), `${BLOCK.hash}0`, BLOCK.hash.toUpperCase(), `${BLOCK.hash}\n`];
const NOT_WHOLE = 'a text that is not whole Unicode';

const NOT_PUBLIC: [string, Partial<Ask>, string][] = [
  ...NO_HASHES.map((hash): [string, Partial<Ask>, string] => [`a block's hash of another form, ${JSON.stringify(hash)}`, { block: { ...BLOCK, hash } }, 'read.hash']),
  ["half of a pair in a block's hash", { block: { ...BLOCK, hash: `${BLOCK.hash.slice(0, -1)}\ud83c` } }, `read.hash, ${NOT_WHOLE}`],
  ['half of a pair in a text', { input: 'a\ud83cb' }, NOT_WHOLE],
];
for (const [name, change, place] of NOT_PUBLIC) {
  test(`never a public record with ${name}: nothing public is written, the ask has its own record with the reason, and no entry and no kept answer`, () =>
    Bench.use(async (bench) => {
      const why = `The public record would have another form (${place}).`;
      const { record, ...kept } = await keptOfAsk(bench, change);
      assert.deepEqual(kept, { public: null, sha256: null, noPublic: why, entries: [], answers: [], answeredBefore: [], noEntry: null });
      assert.deepEqual(filesUnder(bench).map(dirname), ['answers/records']);
      assert.deepEqual(readJson(record)['public'], { file: null, why });
    }));
}

test('an ask that is made by hand is kept whole, also with a pair in a text', () =>
  Bench.use(async (bench) => {
    const { noPublic, entries, answers } = await keptOfAsk(bench, { input: 'a\u{1F3C0}b' });
    assert.deepEqual([noPublic, entries.length, answers.length, openIn(bench).input.text], [null, 1, 1, 'a\u{1F3C0}b']);
  }));

test("never a text of the board in the place of a block's hash: nothing is public, no pick is kept, and no line repeats it", () =>
  Bench.use(async (bench) => {
    const text = 'A made-up text of the board.';
    bench.board = capturedBoard();
    bench.board.nba[0] = page(changed('nba', (listing) => Object.assign(listing, { block: { ...listing.block, hash: text } })));
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider(GOOD).call });
    assert.equal(end.code, 1);
    assert.deepEqual(filesUnder(bench).filter((path) => !path.startsWith('answers/records/')), []);
    assert.ok(![...end.out, ...end.err].some((line) => line.includes(text)));
  }));

const KEY = '12341234';

test('never a public record that holds a key: nothing public is written, the ask has its own record with the reason, and no entry and no kept answer', () =>
  Bench.use(async (bench) => {
    bench.environment = { BENCHMARK_WRITER: KEY };
    const body = streamOf(GOOD).replace('"input_tokens":1234,', `"input_tokens":${KEY},`);
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider({ body }).call });
    const why = 'The public record would hold a key of this program.';
    assert.deepEqual([end.code, end.err], [1, [`No pick is kept. ${why}`]]);
    const files = filesUnder(bench);
    assert.deepEqual([files.length, readJson(join(bench.home, files[0] ?? ''))['public']], [1, { file: null, why }]);
    assert.ok(!textAt(bench, files[0] ?? '').includes(KEY));
  }));

/** Changes to the bytes of a public record, none of which leaves the bytes that its name says. */
const NOT_ITS_BYTES: Record<string, (bytes: Buffer) => Buffer> = {
  'half of it': (bytes) => bytes.subarray(0, bytes.length / 2),
  nothing: () => Buffer.alloc(0),
  'another side': (bytes) => withText(bytes, '"side":"away"', '"side":"home"'),
  'a line end more': (bytes) => Buffer.from(`${bytes.toString('utf8')}\n`),
};

const NEVER_IN_UTF_8 = 0xff;

/** Changes after which the bytes are no public record, whatever name they get. */
const NO_RECORD: Record<string, (bytes: Buffer) => Buffer> = {
  'half of it': (bytes) => bytes.subarray(0, bytes.length / 2),
  'a byte that is not UTF-8': (bytes) => {
    const changed = Buffer.from(bytes);
    changed[bytes.indexOf('Made up for a test.')] = NEVER_IN_UTF_8;
    return changed;
  },
  'half of a pair under an escape': (bytes) => withText(bytes, '"text":"', '"text":"\\ud83c'),
  "a text in the place of a block's hash": (bytes) => withText(bytes, BLOCK.hash, 'A made-up text of the board.'),
};

function withText(bytes: Buffer, old: string, other: string): Buffer {
  const text = bytes.toString('utf8');
  assert.ok(text.includes(old), old);
  return Buffer.from(text.replace(old, other));
}

const notUsedLine = (name: string): string => `The public record ${name} is not used: its bytes are not those that its name says, or are no public record.`;

/** Asks a game, and leaves of what was kept the public record alone, with other bytes and under the name that `named` gives them. */
async function onlyRecordLeft(bench: Bench, over: object, change: (bytes: Buffer) => Buffer, named: (path: string, bytes: Buffer) => string): Promise<{ path: string; bytes: Buffer }> {
  assert.equal((await keepFirst(bench, argvOf(PISTONS), { ...over, call: provider(GOOD).call })).code, 0);
  const [kept = ''] = publicIn(bench);
  const bytes = change(readFileSync(join(bench.home, kept)));
  const path = named(kept, bytes);
  rmSync(join(bench.home, 'answers'), { recursive: true });
  mkdirSync(dirname(join(bench.home, path)), { recursive: true });
  writeFileSync(join(bench.home, path), bytes);
  return { path, bytes };
}

const asItWas = (path: string): string => path;
const byItsBytes = (path: string, bytes: Buffer): string => `${dirname(path)}/${publicName(SEARCH, PISTONS, sha256Of(bytes))}`;

const NOT_USED = [
  ...Object.entries(NOT_ITS_BYTES).map(([name, change]) => ({ name: `whose bytes do not have the hash in its name: ${name}`, change, named: asItWas })),
  ...Object.entries(NO_RECORD).map(([name, change]) => ({ name: `that is none, though its name has the hash of its bytes: ${name}`, change, named: byItsBytes })),
];
for (const { name, change, named } of NOT_USED) {
  test(`never an entry or a kept answer from a public record ${name}. It is left and named in a line, and the market is asked`, () =>
    Bench.use(async (bench) => {
      const over = scored(bench);
      const { path, bytes } = await onlyRecordLeft(bench, over, change, named);
      const { call, sent } = provider(GOOD.replace('"side":"away"', '"side":"home"'));
      const end = await keepFirst(bench, argvOf(PISTONS), { ...over, clock: () => CAPTURED_AT_MS + 5000, call });
      assert.deepEqual([end.code, end.err, sent.length], [0, [notUsedLine(basename(path))], 1]);
      assert.deepEqual([readFileSync(join(bench.home, path)), publicIn(bench).length], [bytes, 2]);
      const { side, asked } = JSON.parse(textAt(bench, `answers/${SEARCH}.769.spread.entry`)) as ModelEntry;
      assert.deepEqual([side, publicIn(bench).includes(`answers/public/${publicName(SEARCH, PISTONS, asked.record)}`)], ['home', true]);
    }));
}

const NAME_TAKEN = "What has the public record's name already is not that record, or cannot be read.";

for (const [name, change] of Object.entries(NOT_ITS_BYTES)) {
  test(`never an entry or a kept answer that names a public record whose name other bytes have: they stay as they are, and the ask has its own record with the reason: ${name}`, () =>
    Bench.use(async (bench) => {
      const over = scored(bench);
      const { path, bytes } = await onlyRecordLeft(bench, over, change, asItWas);
      const end = await keepFirst(bench, argvOf(PISTONS), { ...over, call: provider(GOOD).call });
      assert.deepEqual([end.code, end.err], [1, [notUsedLine(basename(path)), `No pick is kept. ${NAME_TAKEN}`]]);
      const own = `answers/records/${SEARCH}.769.${STAMP}.json`;
      assert.deepEqual([filesUnder(bench), readFileSync(join(bench.home, path))], [[path, own], bytes]);
      assert.deepEqual(readJson(join(bench.home, own))['public'], { file: null, why: NAME_TAKEN });
    }));
}

test('the same public record twice is one file, and both asks of a trial that was started over name it and have their picks', () =>
  Bench.use(async (bench) => {
    const over = { ...scored(bench), call: provider(GOOD).call };
    const first = await askFirst(bench, argvOf(PISTONS, SEARCH, '--trial'), over);
    const filesOfOne = filesUnder(bench).length - 1;
    startOver(bench);
    const second = await askFirst(bench, argvOf(PISTONS, SEARCH, '--trial'), over);
    for (const end of [first, second]) assert.deepEqual([end.code, end.err], [0, []]);
    const [path = '', ...others] = publicIn(bench, 'trials');
    assert.deepEqual(others, []);
    const named = filesUnder(bench).filter((each) => each !== path).map((each) => {
      const { public: open, record } = readJson(join(bench.home, each)) as { public?: { file: string }; record?: { file: string } };
      return (open ?? record)?.file;
    });
    assert.deepEqual(named, Array(filesOfOne + filesOfOne).fill(`public/${basename(path)}`));
    assert.equal(filesOfOne, 2);
  }));

test('never a public record of another game or another entrant used for a pick: each ask makes its own', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const { call, sent } = provider(GOOD);
    for (const entrant of [SEARCH, PLAIN]) assert.equal((await keepFirst(bench, argvOf(PISTONS, entrant), { ...over, call })).code, 0);
    assert.equal((await keepFirst(bench, argvOf(CANADIENS), { ...over, call: provider(CANADIENS_ANSWER).call })).code, 0);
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
      assert.deepEqual(await keep(bench, argvOf(PISTONS), over), { code: 1, out: [], err: [none, none] });
      assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, '--show'), over)).code, 0);
    }
    assert.deepEqual(filesUnder(bench), []);
    assert.equal((await askFirst(bench, argvOf(PISTONS, SEARCH, '--trial'), { ...scored(bench, []), call: provider(GOOD).call })).code, 0);
    assert.equal((await keepFirst(bench, argvOf(PISTONS), { ...scored(bench, rowOf({ first: AT, last: AT })), call: provider(GOOD).call })).code, 0);
  }));

test('never an entry of a trial: its public record is under trials/, with no author', () =>
  Bench.use(async (bench) => {
    for (const [over, extra] of [[scored(bench), ['--trial']], [{}, []]] as const) {
      startOver(bench);
      assert.equal((await askFirst(bench, argvOf(PISTONS, SEARCH, ...extra), { ...over, call: provider(GOOD).call })).code, 0);
    }
    const files = filesUnder(bench);
    assert.deepEqual([files.filter((path) => path.endsWith('.entry') || !path.startsWith('trials/')), openIn(bench, 'trials').author], [[], null]);
    assert.equal(publicIn(bench, 'trials').length, 2);
  }));

test('never a pick once the game has started, though it was asked before: the two records are there, and the public one says it', () =>
  Bench.use(async (bench) => {
    let now = START_MS - 1;
    bench.board = boardFetchedAt(now);
    const { call } = provider(GOOD);
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), clock: () => now, call: (...args) => call(...args).finally(() => (now = START_MS)) });
    assert.deepEqual([end.code, end.err], [1, ['The answer on the spread is no pick: the game had started at the read after it.', closing('spread', CLOSED_BY.started), STARTED]]);
    assert.deepEqual([filesUnder(bench).map(dirname), openIn(bench).tries.map(({ again }) => again.end)], [['answers/public', 'answers/records'], ['started']]);
  }));

test('never an entry once the game has started, though the number stood at the read before: the two records and the kept answer are there, a line says why, and the ask is not done', () =>
  Bench.use(async (bench) => {
    bench.board = boardFetchedAt(START_MS - 1);
    let looksAfterTheRecord = 0;
    const clock = (): number => (publicIn(bench).length > 0 && (looksAfterTheRecord += 1) === 1 ? START_MS : START_MS - 1);
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), clock, call: provider(GOOD).call });
    assert.deepEqual([end.code, end.err, bench.entries()], [1, [`No entry was written: ${STARTED}`], {}]);
    assert.deepEqual(end.out.filter((line) => line.startsWith('spread: ')).map((line) => line.split(',')[0]), [`spread: ${SPREAD_ANSWER.picks.spread.side}`]);
  }));

/** A letter of three bytes, so that a text within its count of characters can be too long for an entry. */
const WIDE = '\u5c71';
const inSpread = (fields: object): string => JSON.stringify({ ...SPREAD_ANSWER, picks: { spread: { ...SPREAD_ANSWER.picks.spread, ...fields } } });

test('an answer whose entry would be too long is a fault while the second try is open, and that try is told so', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(inSpread({ expects: WIDE.repeat(400), reasons: WIDE.repeat(800) }), GOOD);
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call });
    const fault = 'picks.spread: with the facts it makes no entry. The entry has more than 4096 bytes';
    assert.deepEqual([end.code, end.err, sent.length], [0, [`The answer of try 1 on the spread is not used: ${fault}.`], 2]);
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
      const refused = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider(inSpread({ [field]: beyond })).call });
      assert.deepEqual([refused.code, refused.err.length, refused.err.at(-1)], [1, 3, closing('spread')]);
      assert.match(refused.err[0] ?? '', new RegExp(`^The answer of try 1 on the spread is not used: picks\\.spread\\.${field}: `));
      forget(bench);
      const taken = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), clock: () => CAPTURED_AT_MS + MS_PER_SECOND, call: provider(inSpread({ [field]: within })).call });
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
    assert.equal((await keep(bench, argvOf(PISTONS), { ...scored(bench), call: provider(JSON.stringify({ facts, picks: { total } })).call })).code, 0);
    assert.deepEqual(openIn(bench).markets.map(({ market }) => market), ['total']);
    assert.deepEqual(filesUnder(bench).filter((path) => path.endsWith('.entry')), [`answers/${SEARCH}.769.total.entry`]);
  }));

test('never a public record read that is written in another way than its fields give', () =>
  Bench.use(async (bench) => {
    await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: provider(GOOD).call });
    const text = textAt(bench, publicIn(bench)[0] ?? '');
    assert.deepEqual(readPublicRecord(Buffer.from(text)), { text, sha256: sha256Of(text), record: JSON.parse(text) });
    for (const other of [`${text}\n`, `\ufeff${text}`, JSON.stringify(JSON.parse(text), null, 1), text.replace('{', '{"more":1,'), text.replace('"public-ask-v2"', '"public-ask-v1"')]) {
      assert.throws(() => readPublicRecord(Buffer.from(other)));
    }
  }));
