import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AskWorld } from './askMain.js';
import { readPrices, type Prices } from './modelCost.js';
import { MODELS } from './modelEntrants.js';
import type { BodyRead } from './modelTurn.js';
import {
  argvOf,
  askFirst,
  AT_END,
  COST,
  COST_OF_TWO,
  PISTONS,
  SPREAD_ANSWER,
  PLAIN,
  provider,
  readJson,
  scored,
  SEARCH,
  SEARCHED,
  STAMP,
  streamOf,
} from './testFixtures/askBench.js';
import { Bench } from './testFixtures/picksBench.js';

const GOOD = JSON.stringify(SPREAD_ANSWER);
const NOT_KNOWN = 'not known';

/** How much is cut from the end of a stream so that its last count does not come, and the stream of a good answer that is cut off there. */
const TO_BEFORE_THE_LAST_COUNT = 250;
const BROKEN = streamOf(GOOD).slice(0, -TO_BEFORE_THE_LAST_COUNT);

type Costs = {
  cost: unknown;
  tries: { cost: unknown; price: unknown; searches: unknown; came: BodyRead }[];
};

/** What the record of an ask says of its costs, after calls that gave these bodies. */
async function costsOf(bench: Bench, bodies: readonly string[], over: Partial<AskWorld> = {}, entrant = SEARCH): Promise<Costs> {
  await askFirst(bench, argvOf(PISTONS, entrant), { ...scored(bench), call: provider(...bodies.map((body) => ({ body }))).call, ...over });
  return readJson(join(bench.home, 'answers', 'records', `${entrant}.${PISTONS}.${STAMP}.json`)) as Costs;
}

/** The stream of a good answer whose last count has these fields changed. */
const counted = (change: object): string => streamOf(GOOD).replace(JSON.stringify(AT_END), () => JSON.stringify({ ...AT_END, ...change }));

const without = (field: keyof typeof AT_END): string => streamOf(GOOD).replaceAll(JSON.stringify({ [field]: AT_END[field] }).slice(1, -1), '"nothing":0');

test('a paid answer is not lost over a block of later whose fields have another form: it is used, and its cost is known', () =>
  Bench.use(async (bench) => {
    const later = { type: 'content_block_start', index: 9, content_block: { type: 'a_block_of_later', id: null, name: 7, tool_use_id: {}, content: 'later' } };
    const { cost, tries } = await costsOf(bench, [`event: content_block_start\ndata: ${JSON.stringify(later)}\n\n${streamOf(GOOD)}`]);
    assert.deepEqual([cost, tries.map((each) => each.searches)], [COST, [[SEARCHED]]]);
  }));

test("never a provider's key written to a file: one that a search's query gives in pieces is struck out of the query and of the body, and of a call that broke off", () =>
  Bench.use(async (bench) => {
    const halves = ['a-made-up-key', '-that-is-split'];
    bench.environment = { BENCHMARK_WRITER: halves.join('') };
    const query = '{"query":"a made-up query"}';
    const searched = streamOf(GOOD);
    const pieces = [`{"query":"${halves[0]}`, `${halves[1]}"}`];
    const event = searched.split(/(?<=\n\n)/).find((each) => each.includes(JSON.stringify(query))) ?? '';
    const [first = '', second = ''] = pieces.map((piece) => event.replace(JSON.stringify(query), () => JSON.stringify(piece)));
    const whole = searched.replace(event, () => first + second);
    const cutOff = whole.slice(0, whole.indexOf(second) + second.length - '"}}\n\n'.length);
    for (const [body, said, given] of [
      [whole, '[REDACTED]', '{"query":"[REDACTED]"}'],
      [cutOff, pieces[0], pieces[0]],
    ] as const) {
      const { tries } = await costsOf(bench, [body]);
      const kept = tries.map(({ searches, came }) => [(searches as { query: string }[]).map((each) => each.query), came.blocks.find(({ type }) => type === 'server_tool_use')?.text]);
      assert.deepEqual(kept, tries.map(() => [[said], given]));
      rmSync(join(bench.home, 'answers'), { recursive: true });
    }
  }));

test('the published prices: each model that an entrant has is in the file, with the page that says so and the day it was read', () => {
  const prices = readPrices();
  for (const { model } of MODELS) {
    assert.deepEqual(prices[model], {
      inputPerMillion: 4, outputPerMillion: 20, perThousandSearches: 10, page: 'https://platform.claude.com/docs/en/about-claude/pricing', read: '2026-12-28',
    });
  }
});

const KNOWN: Record<string, { body: string; cost: number }> = {
  'tokens in and out, and one search': { body: streamOf(GOOD), cost: COST },
  'five searches': { body: counted({ server_tool_use: { web_search_requests: 5, web_fetch_requests: 0 } }), cost: 0.066276 },
  'a search that is not billed': { body: counted({ server_tool_use: { web_search_requests: 0 } }), cost: 0.016276 },
  'the least that there is': { body: counted({ input_tokens: 1, output_tokens: 1, server_tool_use: { web_search_requests: 0 } }), cost: 0.000024 },
  'a million of each': { body: counted({ input_tokens: 1_000_000, output_tokens: 1_000_000, server_tool_use: { web_search_requests: 0 } }), cost: 24 },
  'a count of later that is not one of those with a price': { body: counted({ a_count_of_later: 3 }), cost: COST },
};
for (const [name, { body, cost }] of Object.entries(KNOWN)) {
  test(`what a try cost, in dollars at the published price that stands beside it: ${name}`, () =>
    Bench.use(async (bench) => {
      const costs = await costsOf(bench, [body]);
      assert.deepEqual([costs.cost, costs.tries.map((each) => [each.cost, each.price])], [cost, [[cost, readPrices()['claude-opus-5-6']]]]);
    }));
}

const UNKNOWN: Record<string, string> = {
  'no tokens out, as after a refusal': counted({ output_tokens: 0 }),
  'no tokens in': counted({ input_tokens: 0 }),
  'tokens in that the last count does not give': counted({ input_tokens: null }),
  'tokens that are a text': counted({ output_tokens: '567' }),
  'a part of a token': counted({ output_tokens: 0.5 }),
  'less than none': counted({ output_tokens: -567 }),
  'tokens written to a cache': counted({ cache_creation_input_tokens: 7345 }),
  'tokens read from a cache': counted({ cache_read_input_tokens: 7123 }),
  'a page that was fetched': counted({ server_tool_use: { web_search_requests: 1, web_fetch_requests: 1 } }),
  'another tier of service': counted({ service_tier: 'priority' }),
  'another region': counted({ inference_geo: 'us' }),
  'a region that is not told': counted({ inference_geo: null }),
  'another speed': counted({ speed: 'fast' }),
  'a speed in words that the record does not keep': counted({ speed: 'A speed of later.' }),
  'a search, and no count of searches': without('server_tool_use'),
  'no count at all': BROKEN,
};
for (const [name, body] of Object.entries(UNKNOWN)) {
  test(`never a cost of 0, or a wrong one, for what is not known: ${name}`, () =>
    Bench.use(async (bench) => {
      const costs = await costsOf(bench, [body]);
      assert.deepEqual([costs.cost, new Set(costs.tries.map((each) => each.cost))], [NOT_KNOWN, new Set([NOT_KNOWN])]);
    }));
}

test('never a cost by a guessed price: a model that is not in the file costs what is not known, and the ask goes on', () =>
  Bench.use(async (bench) => {
    const { 'claude-opus-5-6': price } = readPrices();
    assert.ok(price);
    const others: Prices = { 'claude-opus-5': price };
    for (const [prices, body] of [[others, streamOf(GOOD)], [readPrices(), streamOf(GOOD).replace('"model":"claude-opus-5-6"', '"model":"toString"')]] as const) {
      const { cost, tries } = await costsOf(bench, [body], { prices, clock: () => Date.parse('2026-12-27T18:32:47Z') }, prices === others ? SEARCH : PLAIN);
      assert.deepEqual([cost, tries.map((each) => [each.cost, each.price])], [NOT_KNOWN, [[NOT_KNOWN, null]]]);
    }
  }));

const REFUSED = GOOD.replace('"news":5', '"news":6');
const BOTH: Record<string, { bodies: string[]; each: unknown[]; cost: unknown }> = {
  'an answer with a fault, then a good one': { bodies: [streamOf(REFUSED), streamOf(GOOD)], each: [COST, COST], cost: COST_OF_TWO },
  'two answers with faults': { bodies: [streamOf(REFUSED), streamOf(REFUSED)], each: [COST, COST], cost: COST_OF_TWO },
  'a turn that was cut off at the most tokens, then a good one': { bodies: [streamOf(GOOD, 'max_tokens'), streamOf(GOOD)], each: [COST, COST], cost: COST_OF_TWO },
  'a call that broke off, then a good answer': { bodies: [BROKEN, streamOf(GOOD)], each: [NOT_KNOWN, COST], cost: NOT_KNOWN },
  'an answer with a fault, then a call that broke off': { bodies: [streamOf(REFUSED), BROKEN], each: [COST, NOT_KNOWN], cost: NOT_KNOWN },
};
for (const [name, { bodies, each, cost }] of Object.entries(BOTH)) {
  test(`never a try left out of what an ask cost, and one that is not known makes the whole not known: ${name}`, () =>
    Bench.use(async (bench) => {
      const costs = await costsOf(bench, bodies);
      assert.deepEqual([costs.tries.map((one) => one.cost), costs.cost], [each, cost]);
    }));
}

/** A stream with the block of its search's result as it is given here, or with none. */
const withResult = (result: unknown): string =>
  streamOf(GOOD).replace(/\{"type":"web_search_tool_result".*?\}\]\}/, () => JSON.stringify(result === undefined ? { type: 'text', text: '' } : { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_made_up', content: result }));
const NO_RESULT = 'no result that can be read';
const page = (at: string, more: object = {}): object => ({ type: 'web_search_result', url: `https://example.com/${at}`, encrypted_content: 'bWFkZSB1cA==', page_age: null, ...more });

const SEARCHES: Record<string, { body: string; searches: unknown[] }> = {
  'one search': { body: streamOf(GOOD), searches: [SEARCHED] },
  'two pages, one with no title': {
    body: withResult([page('a', { title: 'A "made-up" page' }), page('b')]),
    searches: [{ ...SEARCHED, found: [{ url: 'https://example.com/a', title: 'A "made-up" page' }, { url: 'https://example.com/b', title: null }] }],
  },
  'a search that found nothing': { body: withResult([]), searches: [{ ...SEARCHED, found: [] }] },
  'a search that failed': { body: withResult({ type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' }), searches: [{ ...SEARCHED, found: [], failed: 'max_uses_exceeded' }] },
  'a result of another form': { body: withResult('later'), searches: [{ ...SEARCHED, found: [], failed: NO_RESULT }] },
  'a search with no result, as when a turn is paused': { body: withResult(undefined), searches: [{ ...SEARCHED, found: [], failed: NO_RESULT }] },
  'a query in two pieces': {
    body: streamOf(GOOD).replace(/event: content_block_delta\ndata: (\{[^\n]*)\{\\"query\\":\\"a made-up query\\"\}("\}\})\n\n/, (_, before: string, after: string) =>
      ['{\\"query\\":\\"a made-', 'up query\\"}'].map((piece) => `event: content_block_delta\ndata: ${before}${piece}${after}\n\n`).join('')),
    searches: [SEARCHED],
  },
  'a query of another form': { body: streamOf(GOOD).replace('{\\"query\\":', '{\\"asks\\":'), searches: [{ ...SEARCHED, query: '{"asks":"a made-up query"}' }] },
  'another tool of the provider': { body: streamOf(GOOD).replace('"name":"web_search"', '"name":"web_fetch"'), searches: [] },
};
for (const [name, { body, searches }] of Object.entries(SEARCHES)) {
  test(`what a search found is kept: its query as it was sent, and each address and title as the provider gives them: ${name}`, () =>
    Bench.use(async (bench) => {
      assert.ok(name === 'one search' || body !== streamOf(GOOD));
      const { tries } = await costsOf(bench, [body]);
      assert.deepEqual(tries.map((each) => each.searches), [searches]);
    }));
}
