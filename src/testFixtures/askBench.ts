import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentsHome, askFolder, HOME_NOT_THERE } from '../agentsHome.js';
import { takeLock } from '../askLock.js';
import { askWhileLeft, mend, runAsk, type AskWorld } from '../askMain.js';
import { endEarlier, type AskedPlace, type MarketEnd } from '../askMarket.js';
import { DAY_CAP_FILE } from '../dayCap.js';
import { dayPurse } from '../dayPurse.js';
import { ENTRANTS_FILE, type EntrantRow } from '../entrants.js';
import { NotAsked } from '../gameInput.js';
import type { FileLock } from '../kernelGuard.js';
import { describeErrorWithStack, envValue, PROVIDER_KEY_VARS } from '../config.js';
import type { ModelRequest } from '../ask.js';
import { callsLeft } from '../marketFile.js';
import { PROVIDER, type Call, type Came } from '../modelCall.js';
import { readPrices } from '../modelCost.js';
import { MODELS } from '../modelEntrants.js';
import type { BodyRead } from '../modelTurn.js';
import { marketsOf } from '../pickName.js';
import { plannedGame, type Listed } from '../plannedGame.js';
import { readPrompt } from '../promptFile.js';
import { marketSchema } from '../publicBoard.js';
import { runClock } from '../runClock.js';
import type { MarketKey } from '../types.js';
import { CAPTURED_AT_MS, changeNumbers, type Bench } from './picksBench.js';

export const SEARCH = 'claude-opus-5-6-search';
export const PLAIN = 'claude-opus-5-6-plain';

const KEY_MARK = 'a-made-up-key';

/** A made-up value for each variable that holds a provider's key. */
export const KEYS = Object.fromEntries(PROVIDER_KEY_VARS.map((name) => [name, `${KEY_MARK}-${name}`]));

/** What stands in the place of a secret, and of a whole text that holds one under escapes. */
export const STRUCK_OUT = '[REDACTED]';

/** A text that says each of those values, and the same text when each is struck out. */
export const EVERY_KEY = Object.values(KEYS).join(' ');
export const EACH_STRUCK_OUT = PROVIDER_KEY_VARS.map(() => STRUCK_OUT).join(' ');

/** Each character of a text as a JSON escape. */
export const escaped = (text: string): string => [...text].map((letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');

/** A text with its first character as a JSON escape, which leaves it short enough for a team's name. */
export const startEscaped = (text: string): string => escaped(text.slice(0, 1)) + text.slice(1);

/** What a text that holds a part of one of those values matches. */
export const PART_OF_A_KEY = new RegExp([KEY_MARK, ...PROVIDER_KEY_VARS].join('|'));

/** The public records, each of every market of its ask, that were written before an ask was of one market, and their entries. */
export const OLD_ASKS = fileURLToPath(new URL('../../fixtures/public-asks/', import.meta.url));

/** The folder of the prompts of this repo. */
export const PROMPTS = fileURLToPath(new URL('../../prompts/', import.meta.url));

/** How one ask ended, and what it wrote. */
export interface AskEnd {
  code: number;
  out: string[];
  err: string[];
}

export const PISTONS = '769';
export const CANADIENS = '778';
/** The time of an ask in the names of its files, on a bench whose clock is not moved: of the first game, and of each by the block of its league's capture. */
export const STAMP = '20261227T183247000Z';
export const STAMPS: Readonly<Record<string, string>> = { [PISTONS]: STAMP, [CANADIENS]: '20261227T183249000Z' };
export const BLOCK = { number: '99793890', hash: '0x8683df3c2494251b5fb80adc5ef64e8f156a114e29f6cfb903355baf2772fc95', time: '1798396367' };

export const SPREAD_PICK = {
  side: 'away',
  valuation: 2,
  trend: 1,
  consensus: 3,
  news: 5,
  softness: 1,
  driver: 'news',
  expects: 'A made-up starter is ruled out and the number falls.',
  close: 1.5,
  wins: 0.52,
  beatsClose: 0.61,
  wouldPass: false,
  reasons: 'Made up for a test.',
};
export const TOTAL_PICK = { ...SPREAD_PICK, side: 'under', driver: 'trend', close: 218, wins: 0.5, beatsClose: 0.5, wouldPass: true };
export const PLAYER = { team: 'home', name: 'Made-up Player', plays: false, note: 'Made up for a test.' };
export const FACTS = { players: [PLAYER] };
export const PISTONS_ANSWER = { facts: FACTS, picks: { spread: SPREAD_PICK, total: TOTAL_PICK } };
/** The same answer to a question on the spread alone. */
export const SPREAD_ANSWER = { facts: FACTS, picks: { spread: SPREAD_PICK } };
export const CANADIENS_ANSWER = {
  facts: { ...FACTS, goalies: { home: 'Made-up Goalie', away: null } },
  picks: { moneyline: { ...SPREAD_PICK, side: 'home', close: 106 }, total: { ...TOTAL_PICK, close: 5.5 } },
};

export const argvOf = (game: string, entrant = SEARCH, ...extra: string[]): string[] => ['--game', game, '--entrant', entrant, ...extra];

export const readJson = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

/** Every file under a bench's home folder but the picks' own, the locks of the asks and what their days cost, by its path with plain slashes. */
export const filesUnder = (bench: Bench): string[] =>
  readdirSync(bench.home, { recursive: true })
    .map((path) => String(path).replaceAll('\\', '/'))
    .filter((path) => !path.startsWith('picks') && !path.startsWith('days') && !path.includes('/locks/') && statSync(join(bench.home, path)).isFile())
    .sort();

/** The path of each public record in a folder of a bench's home, with plain slashes. */
export const publicIn = (bench: Bench, folder = 'answers'): string[] => filesUnder(bench).filter((path) => path.startsWith(`${folder}/public/`));

/** What the provider says at the start of a made-up turn, at its end, and so in all. */
const AT_START = { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, service_tier: 'standard', inference_geo: 'global' };
export const AT_END = { input_tokens: 1234, output_tokens: 567, output_tokens_details: { thinking_tokens: 400 }, server_tool_use: { web_search_requests: 1 } };
export const USED = { ...AT_START, ...AT_END };

/** What such a turn cost in dollars: 1,234 tokens in at 4 a million, 567 out at 20 a million, and one search at 10 a thousand. */
export const COST = 0.026276;

/** What two such turns cost. */
export const COST_OF_TWO = 0.052552;

/** The one search of a made-up turn, as a record keeps it. */
export const SEARCHED = { query: 'a made-up query', found: [{ url: 'https://example.com/a', title: 'A made-up page' }], failed: null };

/** What a record says in the place of a type that the provider's reference does not name. */
export const ANOTHER_TYPE = 'another type';

/** The events of a made-up stream that are not read: those with a type of the reference, and all. */
export const PASSED_OVER_BY_NAME = [
  { type: 'ping', count: 1 },
  { type: 'content_block_stop', count: 5 },
];
export const PASSED_OVER = [...PASSED_OVER_BY_NAME, { type: ANOTHER_TYPE, count: 1 }];

/** The stream of a turn, with one search before its last text. `stop` is how the turn ends. */
export function streamOf(text: string, stop = 'end_turn'): string {
  const half = Math.floor(text.length / 2);
  const events = [
    { type: 'message_start', message: { id: 'msg_made_up', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], usage: AT_START } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'ping' },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'bWFkZSB1cA==' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'A made-up text before a search.' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'server_tool_use', id: 'srvtoolu_made_up', name: 'web_search', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"query":"a made-up query"}' } },
    { type: 'content_block_stop', index: 2 },
    { type: 'content_block_start', index: 3, content_block: { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_made_up', content: [{ type: 'web_search_result', url: 'https://example.com/a', title: 'A made-up page', encrypted_content: 'bWFkZSB1cA==' }] } },
    { type: 'content_block_stop', index: 3 },
    { type: 'an_event_of_later' },
    { type: 'content_block_start', index: 4, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 4, delta: { type: 'text_delta', text: text.slice(0, half) } },
    { type: 'content_block_delta', index: 4, delta: { type: 'text_delta', text: text.slice(half) } },
    { type: 'content_block_stop', index: 4 },
    { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: AT_END },
    { type: 'message_stop' },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

/** What a record keeps of a body that was read and gave nothing, but for what `over` says that it gave. */
export const readAs = (over: Partial<BodyRead>): BodyRead => ({ blocks: [], stop: null, error: null, passedOver: [], bytes: null, ...over });

/** What a record keeps of that stream. */
export const keptOf = (text: string, over: Partial<BodyRead> = {}): BodyRead =>
  readAs({
    blocks: [
      { type: 'thinking', text: '' },
      { type: 'text', text: 'A made-up text before a search.' },
      { type: 'server_tool_use', text: '{"query":"a made-up query"}' },
      { type: 'web_search_tool_result', text: '' },
      { type: 'text', text },
    ],
    stop: 'end_turn',
    passedOver: PASSED_OVER,
    ...over,
  });

/** What a stand-in for the provider got with one call. */
export interface Sent {
  text: string;
  body: ModelRequest;
  key: string;
}

/** The markets in the input of a request, or none where there is no request. */
export function marketsAsked(request: Sent | undefined): string[] {
  const [message] = request?.body.messages ?? [];
  const input = JSON.parse(message?.content.at(-1)?.text ?? '{"markets":{}}') as { markets: object };
  return Object.keys(input.markets);
}

/** An answer with a pick for each market of a game. */
export interface WholeAnswer {
  facts: object;
  picks: object;
}

/** A whole answer as it is given to a request: with its picks on the markets that the request asks. */
const givenTo = (request: Sent | undefined, { facts, picks }: WholeAnswer): string =>
  JSON.stringify({ facts, picks: Object.fromEntries(Object.entries(picks).filter(([market]) => marketsAsked(request).includes(market))) });

const isWhole = (answer: Partial<Came> | WholeAnswer): answer is WholeAnswer => 'picks' in answer;

/**
 * A stand-in for the provider. It gives its answers in turn, and the last one again to each call after it: the text of
 * a finished turn, a whole answer of which each call gets its own part, or what else comes back of a call.
 */
export function provider(...answers: (string | Partial<Came> | WholeAnswer)[]): { call: Call; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    call: async (text, key) => {
      const answer = answers[Math.min(sent.length, answers.length - 1)] ?? '';
      sent.push({ text, body: JSON.parse(text) as ModelRequest, key });
      const given = typeof answer !== 'string' && isWhole(answer) ? givenTo(sent.at(-1), answer) : answer;
      const came = typeof given === 'string' ? { body: streamOf(given) } : given;
      return { status: 200, id: 'req_made_up', body: '', broken: null, isConnected: true, ...came };
    },
  };
}

/** Each way in which the lines of a stream can end. */
export const LINE_ENDS = { LF: '\n', 'CR and LF': '\r\n', CR: '\r' };

const FIRST_LETTER_DIGIT = 10;
const HEX = 16;
const ADDRESS_DIGITS = 40;

/** A made-up address for each of the models' entrants: a letter for its place in their order. */
export const MODEL_ADDRESSES: Readonly<Record<string, string>> = Object.fromEntries(
  MODELS.map(({ entrant }, index) => [entrant, `0x${(FIRST_LETTER_DIGIT + index).toString(HEX).repeat(ADDRESS_DIGITS)}`]),
);

/** A list of entrants with the models' own, whose addresses count from the first block on. */
export const MODEL_ROWS: readonly EntrantRow[] = Object.entries(MODEL_ADDRESSES).map(([entrant, address]) => ({ entrant, address, first: 1, last: null }));

/** Why a market is closed with no pick, as a line says it. */
export const CLOSED_BY = {
  used: 'its 2 calls are used up',
  started: 'its game has started',
  notRead: 'the count of its calls cannot be read, so they are taken as used up',
};

/** What is said where a market is closed with no pick. */
export const closing = (market: string, why = CLOSED_BY.used): string => `The ${market} is closed with no pick: ${why}.`;

/** The file that has the count of a market's calls. */
export const countFile = (bench: Bench, market: string, { game = PISTONS, entrant = SEARCH, folder = 'answers' } = {}): string =>
  join(bench.home, folder, 'locks', `${entrant}.${game}.${market}.open.json`);

/** Takes away the files that have the counts of the trials, as one does by hand to start them over. */
export const startOver = (bench: Bench): void => rmSync(join(bench.home, 'trials', 'locks'), { recursive: true, force: true });

/** Takes away all that the asks left that are no trial, for a case that asks anew. */
export const forget = (bench: Bench): void => rmSync(join(bench.home, 'answers'), { recursive: true, force: true });

/** The files that an ask in this process holds now. */
const HELD = new Set<string>();

/** One run on a bench's board, by the game and the entrant that its flags name: of `ask`, or of what keeps an answer as a pick. */
export type Start = (bench: Bench, argv: string[], over?: Partial<AskWorld>) => Promise<AskEnd>;

/**
 * One run in this process, on a bench's board, with a made-up key. A call fails the case unless `over` gives a
 * stand-in, and its count goes with its clock unless `over` has another. Its end drops the locks that it took, as the
 * end of a process does.
 */
async function started(run: (world: AskWorld) => Promise<number>, bench: Bench, over: Partial<AskWorld>): Promise<AskEnd> {
  const out: string[] = [];
  const err: string[] = [];
  const mine: string[] = [];
  const lock = (path: string): FileLock => {
    if (HELD.has(path)) return 'busy';
    HELD.add(path);
    mine.push(path);
    return { release: () => HELD.delete(path) };
  };
  const clock = over.clock ?? ((): number => CAPTURED_AT_MS);
  const world: AskWorld = {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    tell: async (lines) => {
      err.push(...lines);
    },
    clock,
    count: clock,
    models: MODELS,
    prompts: PROMPTS,
    entrants: ENTRANTS_FILE,
    prices: readPrices(),
    call: () => Promise.reject(new Error('a model was called')),
    lock,
    pause: () => Promise.reject(new Error('a run waited for a lock')),
    dayCap: DAY_CAP_FILE,
    ...over,
  };
  const { environment } = bench;
  bench.environment = { [PROVIDER.keyName]: KEYS[PROVIDER.keyName], ...environment };
  try {
    return await bench.within(async () => ({ code: await run(world), out, err }));
  } finally {
    bench.environment = environment;
    for (const path of mine) HELD.delete(path);
  }
}

/** One run of the command `ask`, which is a trial. */
export const ask: Start = (bench, argv, over = {}) => started((world) => runAsk(argv, world), bench, over);

/** One run that is no trial. It enters the path that keeps an answer as a pick where the pass does. */
export const keep: Start = (bench, argv, over = {}) => started((world) => keepMarkets(argv, world), bench, over);

/** What runs with these flags: the command `ask` where there is one, and where there is none a run that is no trial. */
export const startBy = (flags: readonly string[]): Start => (flags.length === 0 ? keep : ask);

const flagIn = (argv: readonly string[], name: string): string => argv[argv.indexOf(name) + 1] ?? assert.fail(name);

/**
 * What stands for the pass in the cases, for one entrant and one game. It ends what an earlier run left, has `mend` make
 * what is missing, and gives each market to `askWhileLeft`, with a plan that is no trial. Its exit code is 0 when each
 * market that was asked got its kept answer and its entry.
 */
async function keepMarkets(argv: readonly string[], outside: AskWorld): Promise<number> {
  const game = flagIn(argv, '--game');
  const entrant = flagIn(argv, '--entrant');
  const model = outside.models.find((each) => each.entrant === entrant) ?? assert.fail(entrant);
  const plan = { game, entrant: model, prompt: readPrompt(outside.prompts, model.prompt), trial: false, show: false };
  const home = agentsHome() ?? assert.fail(HOME_NOT_THERE);
  const key = envValue(PROVIDER.keyName) ?? assert.fail(PROVIDER.keyName);
  const timed = { ...outside, ...runClock(outside) };
  const world = { ...timed, purse: dayPurse(home, timed) };
  const ends = new Map<MarketKey, MarketEnd>();
  const failed = new Set<MarketKey>();
  const say = (error: unknown): void => world.err(error instanceof NotAsked ? error.message : describeErrorWithStack(error));
  const endBy = async (market: MarketKey, step: () => Promise<MarketEnd | null>): Promise<void> => {
    try {
      const end = await step();
      if (end !== null) ends.set(market, end);
    } catch (error) {
      say(error);
      failed.add(market);
    }
  };

  const askEach = async (placeOf: (market: MarketKey) => AskedPlace): Promise<void> => {
    const listed = await world.read(game);
    for (const market of marketSchema.options) await endBy(market, async () => endEarlier(placeOf(market), listed, world));
    const planned = typeof listed === 'string' ? listed : plannedGame(listed.game, listed.block, world.clock());
    if (typeof planned === 'string') throw new NotAsked(planned);
    mend(home, entrant, planned, world);
    let next: Listed | null = listed;
    for (const market of marketsOf(planned.league).filter((each) => !failed.has(each))) {
      const place = placeOf(market);
      await endBy(market, async () => {
        if (callsLeft(place.file.read()) === 0) return null;
        const read = next ?? (await world.read(game));
        next = null;
        return askWhileLeft(plan, place, read, key, world);
      });
    }
  };

  try {
    const lock = takeLock(home, askFolder(home, plan.trial), { entrant, game }, world);
    try {
      await askEach((market) => ({ home, trial: plan.trial, entrant, game, market, file: lock.fileOf(market) }));
    } finally {
      await world.purse.end().catch(say);
    }
  } catch (error) {
    if (!(error instanceof NotAsked)) throw error;
    world.err(error.message);
    return 1;
  }
  return failed.size === 0 && ends.size > 0 && [...ends.values()].every(({ isKept }) => isKept) ? 0 : 1;
}

/** A run of the first market of a game alone, its spread or its moneyline: the board has no number for its total. What is said of the total is left out. */
const ofTheFirst = (start: Start): Start => async (bench, argv, over) => {
  changeNumbers(bench, flagIn(argv, '--game'), ['total'], { overOddsAmerican: null });
  const { code, out, err } = await start(bench, argv, over);
  return { code, out, err: err.filter((line) => !line.startsWith('The total is not asked: ')) };
};
export const askFirst = ofTheFirst(ask);
export const keepFirst = ofTheFirst(keep);

/** The models' entrants with the last draft of each prompt, as they were before its version 1. */
export const DRAFTED: Pick<AskWorld, 'models'> = { models: MODELS.map((model) => ({ ...model, prompt: model.prompt.replace('-v1.', '-draft-3.') })) };

/** The models' entrants with a made-up prompt that is no draft, a folder that holds it, and a list that they stand in. */
export function scored(bench: Bench, rows = MODEL_ROWS): Pick<AskWorld, 'models' | 'prompts' | 'entrants'> {
  const prompts = join(bench.root, 'prompts');
  mkdirSync(prompts, { recursive: true });
  writeFileSync(join(prompts, 'full-v1.txt'), '  A made-up prompt.\r\n\n');
  const entrants = join(bench.root, 'model-entrants.json');
  writeFileSync(entrants, JSON.stringify(rows));
  return { prompts, entrants, models: MODELS.map((model) => ({ ...model, prompt: 'full-v1.txt' })) };
}
