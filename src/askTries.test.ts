import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ModelRequest } from './ask.js';
import type { AskWorld } from './askMain.js';
import { NotWritten } from './entry.js';
import type { Call, Came } from './modelCall.js';
import { readPrices, type Price } from './modelCost.js';
import type { BodyRead } from './modelTurn.js';
import { readPublicRecord } from './publicRecord.js';
import {
  ANOTHER_TYPE,
  argvOf,
  CLOSED_BY,
  closing,
  COST,
  COST_OF_TWO,
  filesUnder,
  forget,
  keepFirst,
  keptOf,
  KEYS,
  LINE_ENDS,
  PASSED_OVER,
  PASSED_OVER_BY_NAME,
  PISTONS,
  PLAIN,
  provider,
  publicIn,
  readAs,
  readJson,
  scored,
  SEARCH,
  SPREAD_ANSWER,
  STAMP,
  startEscaped,
  streamOf,
  USED,
} from './testFixtures/askBench.js';
import { Bench, boardFetchedAt, CAPTURED_AT_MS, capturedBoard, changed, fetchGameAt, gameOf, MINUTE, page, SECOND } from './testFixtures/picksBench.js';

const START_MS = Date.parse('2026-12-28T00:00:00Z');
const GOOD = JSON.stringify(SPREAD_ANSWER);
const REFUSED = GOOD.replace('{"side":"away"', '{"side":"over"').replace('"news":5', '"news":6');

type RecordRead = {
  version: string;
  public: { file: string | null; why?: string };
  tries: {
    at: string;
    seconds: number;
    sent: { body: ModelRequest };
    call: string | null;
    status: number | null;
    came: BodyRead;
    broken: string | null;
    turn: string | null;
    model: string | null;
    used: unknown;
    usedLeftOut: number;
    cost: unknown;
    price: Price | null;
    searches: unknown[];
    noAnswer: string | null;
    faults: string[] | null;
  }[];
  notAgain: string | null;
  answer: { came: string | null };
  check: { passed: boolean; faults: string[] };
  cost: unknown;
};

const recordOf = (bench: Bench, entrant = SEARCH): RecordRead =>
  readJson(join(bench.home, 'answers', 'records', `${entrant}.769.${STAMP}.json`)) as RecordRead;

/** The kept answers and the entries: every file but the records. */
const keptIn = (bench: Bench): string[] => filesUnder(bench).filter((path) => !/\/(records|public)\//.test(path));

/** What is said where a call did not reach the model and its market has another one left. */
const LEFT_FOR_LATER = 'There was no other try: the one that was made did not reach the model, and the other one is left for a later run.';

const errorEvent = 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n';

const LAST_EVENT = 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
const CUT_OFF = streamOf(GOOD).slice(0, -200);

const TWO_OF_ANOTHER_TYPE = { type: ANOTHER_TYPE, count: 2 };

/** What comes of a call that gives no finished answer. Where it can, the body holds a whole good answer. */
const UNFINISHED: Record<string, { came: Partial<Came>; why: string; used?: unknown; kept: BodyRead; isLost?: boolean }> = {
  ...Object.fromEntries(
    ['max_tokens', 'pause_turn', 'refusal', 'model_context_window_exceeded', 'schema_enforcement_failed', 'stop_sequence', 'tool_use', 'a_reason_of_later'].map((stop) => [
      `the turn ends with ${stop}`,
      { came: { body: streamOf(GOOD, stop) }, why: `the turn was not finished: ${stop}`, used: USED, kept: keptOf(GOOD, { stop }) },
    ]),
  ),
  'the stream has no end': {
    came: { body: streamOf(GOOD).replace(LAST_EVENT, '') },
    why: 'the answer stopped before the turn ended',
    used: USED,
    kept: keptOf(GOOD),
  },
  'the call broke off': {
    came: { body: CUT_OFF, broken: 'aborted' },
    why: 'the call broke off: aborted',
    kept: keptOf(GOOD, { stop: null, passedOver: [...PASSED_OVER_BY_NAME, TWO_OF_ANOTHER_TYPE] }),
  },
  'there was no connection': {
    came: { status: null, id: null, broken: 'connect ECONNREFUSED', isConnected: false },
    why: 'the call broke off: connect ECONNREFUSED',
    kept: readAs({ bytes: 0 }),
    isLost: true,
  },
  'the connection stood, and nothing came': {
    came: { status: null, id: null, broken: 'read ECONNRESET' },
    why: 'the call broke off: read ECONNRESET',
    kept: readAs({ bytes: 0 }),
  },
  'the stream says an error': {
    came: { body: streamOf(GOOD) + errorEvent },
    why: 'the provider ended the turn with overloaded_error: Overloaded',
    used: USED,
    kept: keptOf(GOOD, { error: { type: 'overloaded_error', message: 'Overloaded' } }),
  },
  'the provider refuses the call': {
    came: { status: 429, body: '{"type":"error","error":{"type":"rate_limit_error","message":"Slow\\u001bdown"},"request_id":"req_made_up"}' },
    why: 'the provider answered with HTTP 429, rate_limit_error: Slow down',
    kept: readAs({ error: { type: 'rate_limit_error', message: 'Slow\u001bdown' } }),
    isLost: true,
  },
  'a page in the place of an answer': {
    came: { status: 502, body: '<html>\u00e9</html>' },
    why: 'the provider answered with HTTP 502',
    kept: readAs({ bytes: 15 }),
    isLost: true,
  },
  'JSON of another form in the place of an answer': {
    came: { body: '{"type":"made-up","text":"Made up."}' },
    why: 'the answer stopped before the turn ended',
    kept: readAs({ passedOver: [{ type: ANOTHER_TYPE, count: 1 }], bytes: 36 }),
  },
  'a good answer under a status that is not 200': {
    came: { status: 500, body: streamOf(GOOD) },
    why: 'the provider answered with HTTP 500',
    used: USED,
    kept: keptOf(GOOD),
    isLost: true,
  },
  'the last text is blank': {
    came: { body: streamOf(' \n ') },
    why: 'the turn has no text',
    used: USED,
    kept: keptOf(' \n '),
  },
  'an event has another form': {
    came: { body: streamOf(GOOD).replace('"index":4,"delta":{"type":"text_delta"', '"index":"4","delta":{"type":"text_delta"') },
    why: 'the answer stopped before the turn ended',
    used: USED,
    kept: keptOf(GOOD.slice(Math.floor(GOOD.length / 2)), { passedOver: [...PASSED_OVER, { type: 'content_block_delta', count: 1 }] }),
  },
  'an event is null, and the last one has no data': {
    came: { body: `data: null\n\n${streamOf(GOOD).replace(LAST_EVENT, 'event: message_stop\n\n')}` },
    why: 'the answer stopped before the turn ended',
    used: USED,
    kept: keptOf(GOOD, { passedOver: [TWO_OF_ANOTHER_TYPE, ...PASSED_OVER_BY_NAME] }),
  },
  'the provider says an error in JSON, with no stream': {
    came: { body: '{"type":"error","error":{"type":"api_error","message":"Made up"}}' },
    why: 'the provider ended the turn with api_error: Made up',
    kept: readAs({ error: { type: 'api_error', message: 'Made up' } }),
  },
  'the body is empty': { came: { body: '' }, why: 'the answer stopped before the turn ended', kept: readAs({ bytes: 0 }) },
};

const gaveNone = (number: number, why: string): string => `Try ${number} on the spread gave no answer: ${why}.`;

for (const [name, { came, why, used = 'not known', kept: read, isLost = false }] of Object.entries(UNFINISHED)) {
  const asked = isLost ? 'the first request goes out once more in the next run, unchanged, as this call did not reach the model' : 'the first request goes out once more, unchanged';
  test(`never a turn that is not finished taken for an answer: ${asked}, and both tries are kept: ${name}`, () =>
    Bench.use(async (bench) => {
      const over = scored(bench);
      const twice = provider(came);
      const none = await keepFirst(bench, argvOf(PISTONS), { ...over, call: twice.call });
      const said = isLost ? [gaveNone(1, why), LEFT_FOR_LATER] : [gaveNone(1, why), gaveNone(2, why), closing('spread')];
      assert.deepEqual([none.code, none.err], [1, said]);
      assert.deepEqual([twice.sent.length, keptIn(bench)], [isLost ? 1 : 2, []]);
      const { tries, answer, check, cost, notAgain } = recordOf(bench);
      const kept = { came: read, used, noAnswer: why, faults: null };
      assert.deepEqual(tries.map((each) => ({ came: each.came, used: each.used, noAnswer: each.noAnswer, faults: each.faults })), isLost ? [kept] : [kept, kept]);
      assert.deepEqual([answer.came, check, cost, notAgain], [null, { passed: false, faults: [] }, used !== USED ? 'not known' : isLost ? COST : COST_OF_TWO, null]);
      if (isLost) {
        const last = await keepFirst(bench, argvOf(PISTONS), { ...over, call: twice.call });
        assert.deepEqual([last.code, last.err, twice.sent.length], [1, [gaveNone(1, why), closing('spread')], 2]);
      }

      forget(bench);
      const once = provider(came, GOOD);
      const end = await keepFirst(bench, argvOf(PISTONS), { ...over, call: once.call });
      const next = isLost ? await keepFirst(bench, argvOf(PISTONS), { ...over, call: once.call }) : { code: 0, err: [] };
      assert.deepEqual([end.code, end.err], isLost ? [1, said] : [0, [gaveNone(1, why)]]);
      assert.deepEqual([next.code, next.err, keptIn(bench).length], [0, [], 2]);
      assert.deepEqual([once.sent.length, once.sent[1]?.text], [2, once.sent[0]?.text]);
    }));
}

for (const [name, lineEnd] of Object.entries(LINE_ENDS)) {
  test(`a turn that the model finished is an answer though the connection broke after its end, no second call is made, and each block of it is kept: lines that end in ${name}`, () =>
    Bench.use(async (bench) => {
      const { call, sent } = provider({ body: streamOf(GOOD).replaceAll('\n', lineEnd), broken: 'aborted' });
      const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call });
      assert.deepEqual([end.code, end.err, sent.length, keptIn(bench).length], [0, [], 1, 2]);
      assert.deepEqual(recordOf(bench).tries.map(({ came, broken }) => [came, broken]), [[keptOf(GOOD), 'aborted']]);
    }));
}

const FAULT_LINES = [/^picks\.spread\.side: /, /^picks\.spread\.news: /];

for (const entrant of [SEARCH, PLAIN]) {
  test(`after an answer that the check refused one more call goes out, with that answer and each fault, and it cannot search: ${entrant}`, () =>
    Bench.use(async (bench) => {
      const { call, sent } = provider(REFUSED, GOOD);
      const end = await keepFirst(bench, argvOf(PISTONS, entrant), { ...scored(bench), call });
      const { tries, answer, check } = recordOf(bench, entrant);
      const faults = tries[0]?.faults ?? [];
      assert.equal(faults.length, FAULT_LINES.length);
      for (const [index, line] of FAULT_LINES.entries()) assert.match(faults[index] ?? '', line);
      assert.deepEqual([end.code, end.err, sent.length], [0, faults.map((fault) => `The answer of try 1 on the spread is not used: ${fault}.`), 2]);
      const [first, second] = sent.map(({ body }) => body);
      assert.ok(first && second);
      const { tools, ...rest } = first;
      assert.deepEqual([tools !== undefined, 'tools' in second], [entrant === SEARCH, false]);
      const words = [
        'Your answer was not used. What is wrong with it:',
        ...faults.map((fault) => `- ${fault}`),
        'Send the whole answer again as one JSON object, with this put right and the rest as it was. You cannot search now.',
      ].join('\n');
      assert.deepEqual(second, {
        ...rest,
        messages: [...rest.messages, { role: 'assistant', content: [{ type: 'text', text: REFUSED }] }, { role: 'user', content: [{ type: 'text', text: words }] }],
      });
      assert.deepEqual(tries.map(({ sent: { body } }) => body), [first, second]);
      assert.deepEqual([tries[1]?.faults, answer.came, check], [[], GOOD, { passed: true, faults: [] }]);
      assert.equal(readJson(join(bench.home, 'answers', `${entrant}.769.spread.json`))['side'], 'away');
    }));
}

/** Two tries that give no pick, by what each gave. A third answer, which is good, waits for a third call. */
const NO_PICK: Record<string, { answers: (string | Partial<Came>)[]; last: string }> = {
  'both answers are refused': { answers: [REFUSED, REFUSED], last: REFUSED },
  'one is refused, then a turn is not finished': { answers: [REFUSED, { body: streamOf(GOOD, 'max_tokens') }], last: REFUSED },
  'a turn is not finished, then one is refused': { answers: [{ body: streamOf(GOOD, 'refusal') }, REFUSED], last: REFUSED },
};
for (const [name, { answers, last }] of Object.entries(NO_PICK)) {
  test(`never more than two calls for one ask, and never a pick that the model did not give: ${name}`, () =>
    Bench.use(async (bench) => {
      const { call, sent } = provider(...answers, GOOD);
      const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call });
      const { tries, answer, check } = recordOf(bench);
      assert.deepEqual([end.code, sent.length, tries.length, keptIn(bench)], [1, 2, 2, []]);
      assert.deepEqual([answer.came, check.passed, check.faults.length], [last, false, 2]);
    }));
}

test('never a second call once the game has started: the first try is kept, and why there is no other', () =>
  Bench.use(async (bench) => {
    let now = START_MS - 1;
    bench.board = boardFetchedAt(now);
    const { call, sent } = provider(REFUSED, GOOD);
    const late: typeof call = (...args) => call(...args).finally(() => (now = START_MS));
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), clock: () => now, call: late });
    assert.deepEqual([end.code, sent.length, end.err.slice(-3)], [1, 1, ['There was no other try: Game 769 has started.', closing('spread', CLOSED_BY.started), 'Game 769 has started.']]);
    const file = filesUnder(bench).find((path) => path.includes('/records/')) ?? '';
    const { tries, notAgain } = readJson(join(bench.home, file)) as RecordRead;
    assert.deepEqual([filesUnder(bench).length, tries.length, tries[0]?.seconds, notAgain], [2, 1, 0.001, 'Game 769 has started.']);
  }));

test('never a call with an input that holds a key of this program, plainly or under escapes: nothing is sent, and nothing is kept', () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    for (const home of Object.values(KEYS).flatMap((key) => [key, startEscaped(key)])) {
      bench.board = capturedBoard();
      bench.board.nba[0] = page(
        changed('nba', (listing) => {
          gameOf(listing, PISTONS).identity = { shown: true, value: { home, away: 'Portland Trail Blazers' } };
        }),
      );
      const end = await keepFirst(bench, argvOf(PISTONS), scored(bench));
      assert.deepEqual(end, { code: 1, out: [], err: ['What would be sent holds a secret of this program, or more layers of escapes than are read for one.'] });
    }
    assert.deepEqual(filesUnder(bench), []);
  }));

test("the key goes to the call beside the request and never in it, and it is the one of the model's provider", () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const { call, sent } = provider({ body: '' });
    await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call });
    assert.deepEqual(sent.map(({ key, text }) => [key, text.includes(key)]), Array(2).fill([KEYS['ANTHROPIC_API_KEY'], false]));
  }));

for (const value of ['null', '1', '{"prototype":null}']) {
  test(`never a paid ask with no record over a field named constructor at the top of the provider's own count: it is read as any other: ${value}`, () =>
    Bench.use(async (bench) => {
      const { call, sent } = provider({ body: streamOf(GOOD).replaceAll('"usage":{', `"usage":{"constructor":${value},`) });
      const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call });
      assert.deepEqual([end.code, end.err, sent.length, keptIn(bench).length], [0, [], 1, 2]);
      const { tries, cost } = recordOf(bench);
      assert.deepEqual([tries.map(({ used }) => used), cost], [[{ ...USED, constructor: JSON.parse(value) as unknown }], COST]);
    }));
}

const RECORD = 'ask-record-v2';
/** The fields of a try in that version, and it has no other. */
const FIELDS_OF_A_TRY = [
  ...['at', 'seconds', 'sent', 'call', 'status', 'came', 'broken', 'turn', 'model'],
  ...['used', 'usedLeftOut', 'cost', 'price', 'searches', 'noAnswer', 'faults'],
];
const formOf = ({ version, tries }: RecordRead): unknown[] => [version, ...tries.map((each) => Object.keys(each))];
/** What an assertion says that fails for a thing that is not there. With no message Node looks for one in the source, for minutes. */
const MISSING = 'a thing that this case needs is not there';

const ONE_TRY = [RECORD, FIELDS_OF_A_TRY];
const TWO_TRIES = [...ONE_TRY, FIELDS_OF_A_TRY];
const NOT_KNOWN = 'not known';
const MODEL = 'claude-opus-5-6';

/** A plain word that is in what is thrown, and must be in no file and on no line. */
const MARK = 'MadeUpMark';
const CHOKED = new TypeError(`It choked on ${MARK}.`);

/** What comes of a call whose body throws at its first read, and is there at each later one. */
function unreadable(thrown: unknown): Came {
  let isRead = false;
  return {
    status: 200,
    id: 'req_made_up',
    broken: null,
    isConnected: true,
    get body() {
      if (isRead) return streamOf(GOOD);
      isRead = true;
      throw thrown;
    },
  };
}

/** A call that gives another thing the first time. */
function firstGives(first: () => Came, call: Call): Call {
  let isFirst = true;
  return async (...args) => {
    const came = await call(...args);
    if (!isFirst) return came;
    isFirst = false;
    return first();
  };
}

/** A call that throws the second time. */
function secondThrows(thrown: unknown, call: Call): Call {
  let isFirst = true;
  return async (...args) => {
    if (!isFirst) throw thrown;
    isFirst = false;
    return call(...args);
  };
}

/** A call and the published prices, which throw when the model's is asked for after the call, from the ask of this number on. */
function pricesThatThrow(thrown: unknown, from: number, call: Call): Pick<AskWorld, 'call' | 'prices'> {
  const { [MODEL]: price } = readPrices();
  assert.ok(price, MISSING);
  let asks = -Infinity;
  return {
    call: (...args) => call(...args).finally(() => (asks = 0)),
    prices: {
      get [MODEL]() {
        asks += 1;
        if (asks >= from) throw thrown;
        return price;
      },
    },
  };
}

/** A call and the published prices, of which one number throws at its second read after the call. The first is the cost's, and the second is the public record's. */
function priceThatThrowsOnce(thrown: unknown, call: Call): Pick<AskWorld, 'call' | 'prices'> {
  const { [MODEL]: price } = readPrices();
  assert.ok(price, MISSING);
  let reads = -Infinity;
  return {
    call: (...args) => call(...args).finally(() => (reads = 0)),
    prices: {
      [MODEL]: {
        ...price,
        get perThousandSearches() {
          reads += 1;
          if (reads === 2) throw thrown;
          return price.perThousandSearches;
        },
      },
    },
  };
}

/** What the one public record of an ask says of how each try ended, of a second call that was not made, and of the cost. */
function saidInPublic(bench: Bench): unknown {
  const [file, ...others] = publicIn(bench);
  assert.ok(file !== undefined && others.length === 0, 'the ask has another number of public records than one');
  const { tries, notAgain, cost: { usd } } = readPublicRecord(readFileSync(join(bench.home, file))).record;
  return { tries: tries.map((each) => [each.end, each.why, each.usd]), notAgain, usd };
}

/** How often the clock is read between a call and the request that follows it: beside the board's time in the read after it. */
const LOOKS_AFTER_A_CALL = 1;

/** How far a clock is behind the board's time, in milliseconds. */
const BEHIND = { 'a clock that is right': 0, 'a clock ten minutes behind': 10 * MINUTE };

for (const [name, behind] of Object.entries(BEHIND)) {
  test(`never a second call where the game starts between the read after the first one and the second request: ${name}`, () =>
    Bench.use(async (bench) => {
      const read = START_MS - SECOND;
      const lastSecond = changed('nba', ({ block, games }) => {
        block.time = String(read / SECOND);
        for (const game of games) fetchGameAt(game, read);
      });
      bench.board.nba[0] = page(lastSecond);
      const { call, sent } = provider(REFUSED, GOOD);
      let looksLeft = Infinity;
      const count = (): number => (looksLeft < 0 ? START_MS : read);
      const clock = (): number => {
        looksLeft -= 1;
        return count() - behind;
      };
      const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), clock, count, call: (...args) => call(...args).finally(() => (looksLeft = LOOKS_AFTER_A_CALL)) });
      assert.deepEqual([end.code, sent.length, saidInPublic(bench)], [1, 1, { tries: [['faults', null, COST]], notAgain: 'started', usd: COST }]);
      assert.ok(end.err.includes('There was no other try: Game 769 has started.'), end.err.join('\n'));
    }));
}

/** A call, and a clock that throws once, where the second request reads it. */
function clockThatThrows(thrown: unknown, call: Call): Pick<AskWorld, 'call' | 'clock' | 'count'> {
  let left = Infinity;
  return {
    call: (...args) => call(...args).finally(() => (left = LOOKS_AFTER_A_CALL)),
    count: () => CAPTURED_AT_MS,
    clock: () => {
      left -= 1;
      if (left === -1) throw thrown;
      return CAPTURED_AT_MS;
    },
  };
}

test('never a call that came back with no record: where its body cannot be read the try is kept as one of which nothing was read, and the first request goes out once more', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(GOOD);
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: firstGives(() => unreadable(CHOKED), call) });
    const noAnswer = 'the reading of what came failed (TypeError)';
    assert.deepEqual([end.code, end.err, keptIn(bench).length], [0, [`Try 1 on the spread gave no answer: ${noAnswer}.`], 2]);
    assert.deepEqual([sent.length, sent[1]?.text], [2, sent[0]?.text]);
    const record = recordOf(bench);
    assert.deepEqual([formOf(record), record.cost, record.notAgain], [TWO_TRIES, NOT_KNOWN, null]);
    const [first] = record.tries;
    assert.ok(first, MISSING);
    const { at, sent: request } = first;
    const back = { call: 'req_made_up', status: 200, came: readAs({ bytes: Buffer.byteLength(streamOf(GOOD)) }), broken: null };
    const nothing = { turn: null, model: null, used: NOT_KNOWN, usedLeftOut: 0, cost: NOT_KNOWN, price: null, searches: [], faults: null };
    assert.deepEqual(first, { at, seconds: 0, sent: request, ...back, ...nothing, noAnswer });
    assert.deepEqual(saidInPublic(bench), { tries: [['no answer', 'not read', null], ['kept', null, COST]], notAgain: null, usd: null });
  }));

/** More escapes in one text of an answer than the check's own pattern has room for. */
const TOO_MANY_ESCAPES = 10_000_000;

test('never a call that came back with no record: where the check of its answer throws the turn is kept as it was read, with its cost and no answer, and the first request goes out once more', () =>
  Bench.use(async (bench) => {
    const unchecked = `{"facts":"${'\\n'.repeat(TOO_MANY_ESCAPES)}"}`;
    const { call, sent } = provider(unchecked, GOOD);
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call });
    const noAnswer = 'the check of the answer failed (RangeError)';
    assert.deepEqual([end.code, end.err, keptIn(bench).length], [0, [`Try 1 on the spread gave no answer: ${noAnswer}.`], 2]);
    assert.deepEqual([sent.length, sent[1]?.text === sent[0]?.text], [2, true]);
    const record = recordOf(bench);
    assert.deepEqual([formOf(record), record.answer.came, record.check], [TWO_TRIES, GOOD, { passed: true, faults: [] }]);
    const [first, second] = record.tries;
    assert.ok(first && second, MISSING);
    assert.deepEqual([first.came.stop, first.came.blocks.at(-1)?.text === unchecked], ['end_turn', true]);
    const { at, sent: request, came } = first;
    assert.deepEqual([first, record.cost], [{ ...second, at, sent: request, came, noAnswer, faults: null }, COST_OF_TWO]);
    assert.deepEqual(saidInPublic(bench), { tries: [['no answer', 'not checked', COST], ['kept', null, COST]], notAgain: null, usd: COST_OF_TWO });
  }));

for (const [name, from] of [['the cost', 1], ['the price alone', 2]] as const) {
  test(`never a call that came back with no record: where ${name} throws the try and its answer stand, its cost is not known, and its picks are kept`, () =>
    Bench.use(async (bench) => {
      const { call, sent } = provider(GOOD);
      const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), ...pricesThatThrow(CHOKED, from, call) });
      assert.deepEqual([end.code, end.err, sent.length, keptIn(bench).length], [0, ['The cost of try 1 on the spread is not known: its reckoning failed (TypeError).'], 1, 2]);
      const record = recordOf(bench);
      const { tries, answer, check, cost } = record;
      assert.deepEqual([formOf(record), answer.came, check, cost], [ONE_TRY, GOOD, { passed: true, faults: [] }, NOT_KNOWN]);
      assert.deepEqual(tries.map((each) => [each.cost, each.price, each.used, each.noAnswer, each.faults]), [[NOT_KNOWN, null, USED, null, []]]);
      assert.deepEqual(saidInPublic(bench), { tries: [['kept', null, null]], notAgain: null, usd: null });
    }));
}

test('never a call that came back with no record: whatever the making of its public record throws there is none and no pick is kept, and its own record says why', () =>
  Bench.use(async (bench) => {
    for (const [what, { thrown, word }] of Object.entries(THROWN)) {
      const { call, sent } = provider(GOOD);
      const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), ...priceThatThrowsOnce(thrown, call) });
      const why = `The making of the public record failed (${word}).`;
      assert.deepEqual([end.code, end.err, sent.length], [1, [`No pick is kept. ${why}`], 1], what);
      assert.deepEqual([keptIn(bench), publicIn(bench)], [[], []], what);
      const record = recordOf(bench);
      assert.deepEqual([formOf(record), record.public, record.answer.came, record.cost], [ONE_TRY, { file: null, why }, GOOD, COST], what);
      assert.ok(!markIn(bench, end), what);
      forget(bench);
    }
  }));

test('never a call that came back with no record: where the making of the second request throws there is no second try, and the record says why', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(REFUSED, GOOD);
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), ...clockThatThrows(CHOKED, call) });
    const why = 'The making of the second request failed (TypeError).';
    assert.deepEqual([end.code, end.err.at(-1), sent.length, keptIn(bench)], [1, `There was no other try: ${why}`, 1, []]);
    const record = recordOf(bench);
    const { tries, answer, notAgain, cost } = record;
    assert.deepEqual([formOf(record), tries[0]?.faults?.length, answer.came, notAgain, cost], [ONE_TRY, 2, REFUSED, why, COST]);
    assert.deepEqual(saidInPublic(bench), { tries: [['faults', null, COST]], notAgain: 'failed', usd: COST });
  }));

test('never a call that came back with no record: where the second call itself throws it is kept as one that broke off, so what the ask cost is not known', () =>
  Bench.use(async (bench) => {
    const { call } = provider(REFUSED);
    const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), call: secondThrows(CHOKED, call) });
    const broken = 'it failed (TypeError)';
    const noAnswer = `the call broke off: ${broken}`;
    assert.deepEqual([end.code, end.err.slice(-2), keptIn(bench)], [1, [gaveNone(2, noAnswer), closing('spread')], []]);
    const record = recordOf(bench);
    const { tries: [first, second], answer, notAgain, cost } = record;
    assert.ok(first && second, MISSING);
    assert.deepEqual([formOf(record), first.cost, answer.came, notAgain, cost], [TWO_TRIES, COST, REFUSED, null, NOT_KNOWN]);
    assert.deepEqual([second.call, second.status, second.came, second.broken, second.cost, second.noAnswer], [null, null, readAs({ bytes: 0 }), broken, NOT_KNOWN, noAnswer]);
    assert.deepEqual(saidInPublic(bench), { tries: [['faults', null, COST], ['no answer', 'broke off', null]], notAgain: null, usd: null });
  }));

/** Each step after a call that can throw what a case gives it: where it does, and where the reason then stands. */
const STEPS: Record<string, { worldOf: (thrown: unknown) => Partial<AskWorld>; reasonIn: (record: RecordRead, err: string[]) => unknown; reason: (name: string) => string }> = {
  'the reader': {
    worldOf: (thrown) => ({ call: firstGives(() => unreadable(thrown), provider(GOOD).call) }),
    reasonIn: ({ tries }) => tries[0]?.noAnswer,
    reason: (name) => `the reading of what came failed (${name})`,
  },
  'the cost': {
    worldOf: (thrown) => pricesThatThrow(thrown, 1, provider(GOOD).call),
    reasonIn: (_, err) => err[0],
    reason: (name) => `The cost of try 1 on the spread is not known: its reckoning failed (${name}).`,
  },
  'the making of the second request': {
    worldOf: (thrown) => clockThatThrows(thrown, provider(REFUSED).call),
    reasonIn: ({ notAgain }) => notAgain,
    reason: (name) => `The making of the second request failed (${name}).`,
  },
  'the second call': {
    worldOf: (thrown) => ({ call: secondThrows(thrown, provider(REFUSED).call) }),
    reasonIn: ({ tries }) => tries[1]?.broken,
    reason: (name) => `it failed (${name})`,
  },
};

const named = <Thrown extends object>(thrown: Thrown, name: unknown): Thrown => Object.defineProperty(thrown, 'name', { value: name });

/** The word for a thing that is thrown and is none of the kinds that these steps are known to throw. */
const OTHER = 'unknown';

/** Whether the text from outside is in a file of an ask or on a line that it said. */
const markIn = (bench: Bench, { out, err }: { out: string[]; err: string[] }): boolean =>
  [...filesUnder(bench).map((file) => readFileSync(join(bench.home, file), 'utf8')), ...out, ...err].join('\n').includes(MARK);

/** A class of errors whose own name is a text from outside. */
const Marked = named(class extends Error {}, MARK);

/** What can be thrown, and the word that a reason has for it. */
const THROWN: Record<string, { thrown: unknown; word: string }> = {
  'an error whose message holds a text': { thrown: CHOKED, word: 'TypeError' },
  'the error of a value out of range': { thrown: new RangeError(MARK), word: 'RangeError' },
  'an error that these steps are not known to throw': { thrown: new SyntaxError(MARK), word: OTHER },
  'an error of a known kind whose name is a text from outside': { thrown: named(new TypeError(MARK), MARK), word: 'TypeError' },
  'an error whose name is a text from outside': { thrown: named(new Error(MARK), MARK), word: OTHER },
  'an error of another class': { thrown: new Marked(MARK), word: OTHER },
  'a thing that is no error, with such a name': { thrown: { name: MARK, message: MARK }, word: OTHER },
  'a thing that is no error, with the name of one': { thrown: { name: 'TypeError' }, word: OTHER },
  'a thing that throws when its kind is asked for': {
    thrown: new Proxy({}, {
      getPrototypeOf: () => {
        throw CHOKED;
      },
    }),
    word: OTHER,
  },
  'a thing that passes for a refusal of this program': { thrown: Object.create(NotWritten.prototype, { message: { value: MARK } }), word: OTHER },
  'a text': { thrown: MARK, word: OTHER },
  'null': { thrown: null, word: OTHER },
};

for (const [step, { worldOf, reasonIn, reason }] of Object.entries(STEPS)) {
  test(`never the message of an error, or its name, in a file or on a line: ${step} throws`, () =>
    Bench.use(async (bench) => {
      for (const [what, { thrown, word }] of Object.entries(THROWN)) {
        const end = await keepFirst(bench, argvOf(PISTONS), { ...scored(bench), ...worldOf(thrown) });
        assert.equal(reasonIn(recordOf(bench), end.err), reason(word), what);
        assert.ok(!markIn(bench, end), what);
        forget(bench);
      }
    }));
}
