import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { canonicalize, sha256Hex } from './canonical.js';
import { checkEntry } from './entryCheck.js';
import type { Came } from './modelCall.js';
import { MODELS } from './modelEntrants.js';
import { readPrompt } from './promptFile.js';
import { entryOf, keptAnswerOf, picksIn, publicName, readPublicRecord } from './publicRecord.js';
import { timeUp } from './runClock.js';
import {
  argvOf,
  ask,
  CANADIENS,
  CANADIENS_ANSWER,
  COST,
  KEYS,
  marketsAsked,
  MODEL_ROWS,
  OLD_ASKS,
  PART_OF_A_KEY,
  PISTONS,
  PISTONS_ANSWER,
  PROMPTS,
  provider,
  publicIn,
  readJson,
  scored,
  SEARCH,
  SPREAD_PICK,
  streamOf,
  type AskEnd,
  type Sent,
} from './testFixtures/askBench.js';
import {
  Bench,
  CAPTURED_AT_MS,
  capturedBoard,
  changeNumbers,
  fetchedAt,
  fetchGameAt,
  HOUR,
  listedGame,
  MINUTE,
  numbersOf,
  SECOND,
  type Listing,
} from './testFixtures/picksBench.js';
import { stoppedAt } from './testFixtures/stoppedAt.js';
import type { MarketKey } from './types.js';

const BLOCK_TIME = 2 * SECOND;
const CALL_TIME = MINUTE;
const MOST_CALLS = 2;
const RECORD = 'public-ask-v2';
const OLD_RECORD = 'public-ask-v1';

type Fields = Record<string, unknown>;
type Board = Bench['board'];

/** A market's number as a public record holds it. */
interface Shown {
  line?: unknown;
  price?: unknown;
}

/** What a public record says of the read after one call. */
interface Again extends Shown {
  end: string;
  why: string | null;
  late: boolean;
  read: { block: number; hash: string; time: number } | null;
  taken?: number;
  changed?: number;
}

/** The parts of a public record that the cases read, with the SHA-256 in its name. */
interface OpenRecord {
  sha256: string;
  version: string;
  after: string | null;
  at: number;
  read: Fields;
  markets: (Shown & { market: string })[];
  tries: { at: number; seconds: number; sent: string; end: string; searched: { query: string | null; found: Fields[]; failed: string | null }[]; again: Again }[];
  notAgain: string | null;
  stoppedBefore: number[];
  answer: { said: { picks: Fields } | null };
  cost: { usd: number };
}

/** One call of a run: its number, counted from 1, and the markets that it asks. */
interface Turn {
  number: number;
  markets: string[];
}

/** What happens while the stand-in for a model thinks, and what it then gives. It gives a good answer unless `gives` has another. */
interface Model {
  thinks?: (turn: Turn) => void;
  gives?: (turn: Turn) => string | Partial<Came> | undefined;
}

type Run = AskEnd & { sent: Sent[] };
type Entry = Fields & Shown & { asked: { record: string } };

const GAMES: Record<string, { facts: object; picks: Fields }> = { [PISTONS]: PISTONS_ANSWER, [CANADIENS]: CANADIENS_ANSWER };
const EVERY_MARKET: readonly (readonly [string, MarketKey])[] = [[PISTONS, 'spread'], [PISTONS, 'total'], [CANADIENS, 'moneyline'], [CANADIENS, 'total']];

/** An answer for the markets that were asked, with a change to each pick. */
function answerTo(game: string, markets: readonly string[], change: Fields = {}): string {
  const { facts, picks } = GAMES[game] ?? assert.fail(game);
  return JSON.stringify({ facts, picks: Object.fromEntries(markets.map((market) => [market, { ...(picks[market] as object), ...change }])) });
}

/** A change to a pick that the check of an answer refuses. */
const FAULT = { news: 6 };

const faulted = (game: string) => ({ markets }: Turn): string => answerTo(game, markets, FAULT);

const NO_NUMBER = { awayOddsAmerican: null, homeOddsAmerican: null, overOddsAmerican: null, underOddsAmerican: null };

/** One case: a bench whose clock and board go on while a model thinks. */
class Scene {
  /** The true time, in milliseconds. */
  now = CAPTURED_AT_MS;
  /** How far this machine's clock is from it. */
  skew = 0;
  /** What stands between the board and its reader for now, or null. */
  blocked: ((board: Board) => Board) | null = null;
  /** What is done at each look at the board. */
  atRead = (): void => undefined;
  private readonly board = capturedBoard();
  private readonly world: ReturnType<typeof scored>;

  constructor(readonly bench: Bench) {
    this.world = scored(bench);
    bench.clock = () => this.now + this.skew;
    Object.defineProperty(bench, 'board', {
      get: () => {
        this.atRead();
        return this.blocked === null ? this.board : this.blocked(structuredClone(this.board));
      },
    });
  }

  /** Runs a case. The system is up for all the time that passes in it, and this process counts next to none of that, as when the machine is asleep. */
  static use(body: (scene: Scene) => Promise<void>): Promise<void> {
    return Bench.use(async (bench) => {
      const scene = new Scene(bench);
      const { uptime } = os;
      Object.assign(os, { uptime: () => scene.now / SECOND });
      syncBuiltinESMExports();
      try {
        await body(scene);
      } finally {
        Object.assign(os, { uptime });
        syncBuiltinESMExports();
      }
    });
  }

  /** Lets time pass. The board then has a block of that time, with every number fetched at it. */
  passes(ms: number): void {
    this.now += ms;
    for (const { body } of Object.values(this.board).flat()) {
      const { value: listing } = body as { value: Listing };
      const { number, hash } = listing.block;
      listing.block = { number: String(Number(number) + Math.ceil(ms / BLOCK_TIME)), hash, time: String(this.now / SECOND) };
      for (const game of listing.games) fetchGameAt(game, this.now);
    }
  }

  change(game: string, market: string, fields: Fields): void {
    changeNumbers({ board: this.board }, game, [market], fields);
  }

  /** Leaves a game with one market that can be asked. */
  only(game: string, market: string): void {
    for (const other of Object.keys(numbersOf(this.listed(game)))) if (other !== market) this.change(game, other, NO_NUMBER);
  }

  listed(game: string): ReturnType<typeof listedGame> {
    return listedGame({ board: this.board }, game);
  }

  /** Moves a market's number now. */
  moves(game: string, market: MarketKey, how = 'the price of its second side'): void {
    const move = MOVES[market][how] ?? assert.fail(how);
    const number = numbersOf(this.listed(game))[market] as Record<string, number>;
    this.change(game, market, { ...move(number), changedAt: new Date(this.now).toISOString() });
  }

  /** A market's number as a public record holds the one that the board has now. */
  shown(game: string, market: MarketKey): Shown {
    const number = numbersOf(this.listed(game))[market] ?? assert.fail(market);
    if (market === 'total') return { line: number.line, price: { over: number.overOddsAmerican, under: number.underOddsAmerican } };
    const price = { away: number.awayOddsAmerican, home: number.homeOddsAmerican };
    return market === 'moneyline' ? { price } : { line: { away: number.awayLine, home: number.homeLine }, price };
  }

  /** One run of `ask`, whose every call takes a minute. */
  async ask(game: string, { thinks, gives }: Model = {}, ...extra: string[]): Promise<Run> {
    const { call, sent } = provider('');
    const end = await ask(this.bench, argvOf(game, SEARCH, ...extra), {
      ...this.world,
      clock: () => this.bench.clock(),
      count: timeUp,
      call: async (text, key) => {
        await call(text, key);
        const turn = { number: sent.length, markets: marketsAsked(sent.at(-1)) };
        this.passes(CALL_TIME);
        thinks?.(turn);
        return provider(gives?.(turn) ?? answerTo(game, turn.markets)).call(text, key);
      },
    });
    return { ...end, sent };
  }

  /** Every public record, in the order of their asks. */
  records(folder = 'answers'): OpenRecord[] {
    const whole = publicIn(this.bench, folder).filter((path) => path.endsWith('.json'));
    const records = whole.map((path) => ({ ...readJson(join(this.bench.home, path)), sha256: basename(path).split('.').at(-2) }) as unknown as OpenRecord);
    return records.sort((one, other) => one.at - other.at);
  }

  entry(game: string, market: string): Entry | null {
    const text = this.bench.entries()[`${SEARCH}.${game}.${market}.entry`];
    return text === undefined ? null : JSON.parse(text);
  }

  /** What is kept of a market's ask that has no end yet, or null. */
  waiting(game: string, market: string): string | null {
    const path = join(this.bench.home, 'answers', 'locks', `${SEARCH}.${game}.${market}.open.json`);
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
  }
}

type Move = (number: Record<string, number>) => Fields;
const more = (name: string, by = 1): Move => ({ [name]: was = 0 }) => ({ [name]: was + by });
const TEAM_PRICES = { 'the price of its first side': more('awayOddsAmerican'), 'the price of its second side': more('homeOddsAmerican') };

/** Each part of a market's number that can move alone, by what it is. */
const MOVES: Record<MarketKey, Record<string, Move>> = {
  moneyline: TEAM_PRICES,
  spread: { ...TEAM_PRICES, 'its line': ({ homeLine = 0 }) => ({ homeLine: homeLine - 0.5, awayLine: 0.5 - homeLine }) },
  total: { 'the price of its first side': more('overOddsAmerican'), 'the price of its second side': more('underOddsAmerican'), 'its line': more('line', 0.5) },
};

/** The read after the last call of a record. */
const lastRead = (record: OpenRecord | undefined): Again => record?.tries.at(-1)?.again ?? assert.fail('no read after the last call');

const numberIn = ({ line, price }: Shown): Shown => ({ ...(line === undefined ? {} : { line }), price });

const callsOn = ({ sent }: Run, market: string): number => sent.filter((each) => marketsAsked(each).includes(market)).length;

test('a model is asked one market in each call: each one shows that number alone, and has a record and an entry of its own', async () => {
  for (const [game, markets] of [[PISTONS, ['spread', 'total']], [CANADIENS, ['moneyline', 'total']]] as const) {
    await Scene.use(async (scene) => {
      const { code, sent } = await scene.ask(game);
      assert.deepEqual([code, sent.map(marketsAsked)], [0, markets.map((market) => [market])]);
      const schemas = sent.map(({ body }) => JSON.stringify(body.output_config.format.schema));
      for (const [index, market] of markets.entries()) {
        const others = markets.filter((other) => other !== market);
        assert.ok(others.every((other) => !schemas[index]?.includes(`"${other}"`)), schemas[index]);
      }
      const records = scene.records();
      assert.deepEqual(records.map(({ version, markets: asked }) => [version, asked.map(({ market }) => market)]), markets.map((market) => [RECORD, [market]]));
      for (const [index, market] of markets.entries()) {
        assert.deepEqual(Object.keys(records[index]?.answer.said?.picks ?? {}), [market]);
        assert.equal(scene.entry(game, market)?.asked.record, records[index]?.sha256);
      }
    });
  }
});

test('--show prints what each call would send, one market in each, and writes nothing', () =>
  Scene.use(async (scene) => {
    const { out } = await scene.ask(PISTONS, {}, '--show');
    const shown = out.filter((line) => line.startsWith('{'));
    assert.deepEqual(shown.map((text) => Object.keys((JSON.parse(text) as { markets: object }).markets)), [['spread'], ['total']]);
    const { sent } = await scene.ask(PISTONS);
    assert.equal(sent[0]?.body.messages[0]?.content.at(-1)?.text, shown[0]);
  }));

test('each prompt speaks of one market', () => {
  for (const { prompt } of MODELS) {
    const { text } = readPrompt(PROMPTS, prompt);
    assert.match(text, /with one market\. Pick a side in it\./, prompt);
    assert.doesNotMatch(text, /two markets|each one/, prompt);
  }
});

/** What can go wrong with one market while the other one has nothing wrong. */
const TROUBLES: Record<string, (scene: Scene, market: MarketKey) => Model> = {
  'its answers have faults': () => ({ gives: faulted(PISTONS) }),
  'its number moves each time': (scene, market) => ({ thinks: () => scene.moves(PISTONS, market) }),
  'it has no number when the answer comes': (scene, market) => ({ thinks: () => scene.change(PISTONS, market, NO_NUMBER) }),
  'its calls give no answer': () => ({ gives: () => ({ body: '', broken: 'a made-up end' }) }),
  'its call throws': () => ({
    gives: () => {
      throw new Error('made up');
    },
  }),
};
for (const [name, trouble] of Object.entries(TROUBLES)) {
  test(`never a market held back by the other one of its game: ${name}`, async () => {
    for (const [market, other] of [['spread', 'total'], ['total', 'spread']] as const) {
      await Scene.use(async (scene) => {
        const { thinks, gives } = trouble(scene, market);
        const isIts = ({ markets }: Turn): boolean => markets.includes(market);
        const { code } = await scene.ask(PISTONS, {
          thinks: (turn) => (isIts(turn) ? thinks?.(turn) : undefined),
          gives: (turn) => (isIts(turn) ? gives?.(turn) : undefined),
        });
        assert.deepEqual([code, Object.keys(scene.bench.entries())], [1, [`${SEARCH}.${PISTONS}.${other}.entry`]], market);
      });
    }
  });
}

test('an answer whose number stands is a pick, and the board was read again after it', async () => {
  for (const [game, market] of EVERY_MARKET) {
    await Scene.use(async (scene) => {
      scene.only(game, market);
      const shown = scene.shown(game, market);
      let readsBefore = 0;
      const { code, sent } = await scene.ask(game, { thinks: () => (readsBefore = scene.bench.requests.length) });
      const [record, ...others] = scene.records();
      assert.deepEqual([code, sent.length, others], [0, 1, []], market);
      assert.ok(scene.bench.requests.length > readsBefore, market);
      const { end, why, late, ...read } = lastRead(record);
      assert.deepEqual([end, why, late, numberIn(read)], ['stood', null, false, shown], market);
      assert.deepEqual(numberIn(scene.entry(game, market) ?? {}), shown, market);
    });
  }
});

test('never a pick at a number that moved while the model answered: the answer is kept as none, and the market is asked once more at the number that then stands', async () => {
  for (const [game, market] of EVERY_MARKET) {
    for (const how of Object.keys(MOVES[market])) {
      await Scene.use(async (scene) => {
        scene.only(game, market);
        const before = scene.shown(game, market);
        const { code, sent } = await scene.ask(game, { thinks: ({ number }) => (number === 1 ? scene.moves(game, market, how) : undefined) });
        const after = scene.shown(game, market);
        const place = `${game} ${market}: ${how}`;
        assert.notDeepEqual(after, before, place);
        const [voided, next, ...others] = scene.records();
        assert.deepEqual([code, sent.length, others], [0, MOST_CALLS, []], place);
        assert.deepEqual([lastRead(voided).end, voided?.after, numberIn(voided?.markets[0] ?? {}), numberIn(lastRead(voided))], ['moved', null, before, after], place);
        assert.ok(voided?.answer.said?.picks[market] !== undefined, place);
        assert.deepEqual([lastRead(next).end, next?.after, numberIn(next?.markets[0] ?? {})], ['stood', voided.sha256, after], place);
        assert.deepEqual([next?.tries.map((each) => each.sent), sent[1]?.body.messages.length], [['first'], 1], place);
        const entry = scene.entry(game, market);
        assert.deepEqual([numberIn(entry ?? {}), entry?.asked.record], [after, next?.sha256], place);
      });
    }
  }
});

test('what the public record keeps of an answer that did not stand: all that is kept of any answer, and the second read with its block, its line, its two prices and its two times', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    await scene.ask(PISTONS, { thinks: ({ number }) => (number === 1 ? scene.moves(PISTONS, 'total', 'its line') : undefined) });
    const [voided] = scene.records();
    const at = CAPTURED_AT_MS / SECOND;
    const answeredAt = at + CALL_TIME / SECOND;
    const hash = '0x8683df3c2494251b5fb80adc5ef64e8f156a114e29f6cfb903355baf2772fc95';
    assert.deepEqual(voided?.read, { block: 99793890, hash, time: at });
    assert.deepEqual(voided?.markets, [{ market: 'total', line: 218, price: { over: -110, under: -110 }, taken: 1798396310, changed: 1798385385 }]);
    assert.deepEqual([voided?.at, voided?.tries.length, voided?.tries[0]?.at, voided?.tries[0]?.seconds, voided?.tries[0]?.end], [at, 1, at, CALL_TIME / SECOND, 'kept']);
    assert.deepEqual(lastRead(voided), {
      end: 'moved',
      why: null,
      late: false,
      read: { block: 99793890 + CALL_TIME / BLOCK_TIME, hash, time: answeredAt },
      line: 218.5,
      price: { over: -110, under: -110 },
      taken: answeredAt,
      changed: answeredAt,
    });
    assert.deepEqual([voided?.answer.said, voided?.cost], [JSON.parse(answerTo(PISTONS, ['total'])), { usd: COST }]);
  }));

test('a number that moved away and was back by the answer stands', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'spread');
    const { code } = await scene.ask(PISTONS, { thinks: () => scene.change(PISTONS, 'spread', { changedAt: new Date(scene.now).toISOString() }) });
    assert.deepEqual([code, lastRead(scene.records()[0]).end], [0, 'stood']);
  }));

test('never a pick where the board has another team at the second read', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'spread');
    const { value: teams } = scene.listed(PISTONS).identity as { value: { away: string } };
    await scene.ask(PISTONS, { thinks: () => (teams.away = 'Another Team'), gives: ({ number }) => (number === 1 ? undefined : answerTo(PISTONS, ['spread'], FAULT)) });
    assert.deepEqual([lastRead(scene.records()[0]).end, scene.bench.entries()], ['moved', {}]);
  }));

test('a trial is held to the same: a moved number gives no kept answer, and the next ask at the number that stands gives one', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'spread');
    const keptIn = (): string[] => readdirSync(join(scene.bench.home, 'trials')).filter((name) => name.includes('.spread.'));
    await scene.ask(PISTONS, { thinks: () => scene.moves(PISTONS, 'spread') }, '--trial');
    assert.deepEqual([scene.records('trials').map((record) => lastRead(record).end), keptIn()], [['moved', 'moved'], []]);
    await scene.ask(PISTONS, {}, '--trial');
    assert.deepEqual([keptIn().length, scene.bench.entries()], [1, {}]);
  }));

/** What comes of a call: the number moves or not, and the answer passes the check, has faults, or is none. */
const TURNS: Record<string, { isMoved: boolean; gives: ((turn: Turn) => string | Partial<Came>) | null }> = {
  'moved': { isMoved: true, gives: null },
  'faults': { isMoved: false, gives: faulted(PISTONS) },
  'faults and moved': { isMoved: true, gives: faulted(PISTONS) },
  'no answer': { isMoved: false, gives: () => ({ body: '', broken: 'a made-up end' }) },
  'no answer and moved': { isMoved: true, gives: () => ({ body: '', broken: 'a made-up end' }) },
};
for (const [first, one] of Object.entries(TURNS)) {
  test(`never more than two calls for a market in one run, whatever comes of them, and the second is at the number that stands: first ${first}`, async () => {
    for (const [second, other] of Object.entries(TURNS)) {
      await Scene.use(async (scene) => {
        scene.only(PISTONS, 'total');
        const turnOf = ({ number }: Turn) => (number === 1 ? one : other);
        const run = await scene.ask(PISTONS, {
          thinks: (turn) => (turnOf(turn).isMoved ? scene.moves(PISTONS, 'total') : undefined),
          gives: (turn) => turnOf(turn).gives?.(turn),
        });
        const records = scene.records();
        assert.deepEqual([run.code, callsOn(run, 'total'), scene.bench.entries()], [1, MOST_CALLS, {}], second);
        assert.deepEqual(records.flatMap(({ tries }) => tries.map(({ again }) => again.end)), [one, other].map(({ isMoved }) => (isMoved ? 'moved' : 'stood')), second);
        assert.equal(records.length, one.isMoved ? 2 : 1, second);
        if (one.isMoved) assert.equal(records[1]?.after, records[0]?.sha256, second);
        const sentAs = one.isMoved || first === 'no answer' ? 'first' : 'correction';
        assert.equal(records.at(-1)?.tries.at(-1)?.sent, sentAs, second);
      });
    }
  });
}

test('an answer with faults whose number stands is corrected, and the correction is a pick where the number stands then too', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'spread');
    const { code } = await scene.ask(PISTONS, { gives: (turn) => (turn.number === 1 ? faulted(PISTONS)(turn) : undefined) });
    const [record, ...others] = scene.records();
    assert.deepEqual([code, others, record?.tries.map(({ sent, again }) => [sent, again.end])], [0, [], [['first', 'stood'], ['correction', 'stood']]]);
    assert.equal(scene.entry(PISTONS, 'spread')?.asked.record, record?.sha256);
  }));

/** Leaves of an ask nothing but its public records. */
function onlyRecordsLeft({ bench }: Scene): void {
  const answers = join(bench.home, 'answers');
  for (const name of readdirSync(answers)) if (name !== 'public') rmSync(join(answers, name), { recursive: true });
}

test('never an entry made later from the record of an answer that did not stand, also where the board shows its number again; one that stood gets its entry back', async () => {
  for (const isMoved of [true, false]) {
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'spread');
      const was = structuredClone(numbersOf(scene.listed(PISTONS))['spread']);
      const move = (): void => (isMoved ? scene.moves(PISTONS, 'spread') : undefined);
      await scene.ask(PISTONS, { thinks: move });
      const before = scene.bench.entries();
      onlyRecordsLeft(scene);
      scene.change(PISTONS, 'spread', was ?? assert.fail());
      scene.passes(MINUTE);
      const { sent } = await scene.ask(PISTONS, { gives: faulted(PISTONS) });
      assert.deepEqual([sent.length, scene.bench.entries()], isMoved ? [MOST_CALLS, {}] : [0, before]);
      assert.equal(Object.keys(before).length, isMoved ? 0 : 1);
    });
  }
});

/** Every end of a second read but the one that makes a pick. */
const NO_PICK = ['moved', 'started', 'not settled'];

test('never a pick read from a record that says its number did not stand: no entry and no kept answer comes of it, and the recording pass refuses an entry that names it', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'spread');
    await scene.ask(PISTONS);
    const { home } = scene.bench;
    const file = `${SEARCH}.${PISTONS}.spread.entry`;
    const entry = scene.entry(PISTONS, 'spread');
    const [path = ''] = publicIn(scene.bench);
    const record = readJson(join(home, path)) as { at: number; tries: { again: Again }[] };
    const faultAfter = (change: (record: { at: number; tries: { again: Again }[] }) => void): [string[], string | null] => {
      const other = structuredClone(record);
      change(other);
      const bytes = Buffer.from(canonicalize(other));
      const sha256 = sha256Hex(bytes);
      writeFileSync(join(home, 'answers', 'public', publicName(SEARCH, PISTONS, sha256)), bytes);
      writeFileSync(join(home, 'answers', file), canonicalize({ ...entry, asked: { ...entry?.asked, record: sha256 } }));
      return [picksIn(readPublicRecord(bytes)), checkEntry({ home, rows: MODEL_ROWS }, file).fault];
    };
    assert.deepEqual(faultAfter((other) => (other.at -= 1)), [['spread'], null]);
    for (const end of NO_PICK) {
      const mark = (other: { tries: { again: Again }[] }): void => {
        for (const { again } of other.tries) Object.assign(again, { end, why: end === 'not settled' ? 'not read' : null });
      };
      assert.deepEqual(faultAfter(mark), [[], 'NOT_FROM_ITS_RECORD'], end);
      const marked = structuredClone(record);
      mark(marked);
      const open = readPublicRecord(Buffer.from(canonicalize(marked)));
      assert.throws(() => entryOf(open, 'spread'), end);
      assert.throws(() => keptAnswerOf(open, 'a file', SEARCH, 'spread'), end);
    }
  }));

/** What can keep a read from settling an answer, by its name, with the word that a record has for it. */
const BLOCKS: Record<string, { why: string; put: (scene: Scene, board: Board) => Board }> = {
  'the board does not answer': { why: 'not read', put: () => ({ nba: [{ status: 500, body: {} }], nhl: [{ status: 500, body: {} }] }) },
  'the game is not listed': {
    why: 'not read',
    put: (_, board) => {
      const { value: listing } = board.nba[0]?.body as { value: Listing };
      listing.games = listing.games.filter(({ gameId }) => gameId !== PISTONS);
      return board;
    },
  },
  'the market has no number': { why: 'no number', put: (_, board) => changedOn(board, NO_NUMBER) },
  'its number was taken 187 seconds ago': { why: 'too old', put: ({ now }, board) => changedOn(board, fetchedAt(now - 187 * SECOND)) },
};

/** A board with other fields in the market's number for the total of the Pistons' game. */
function changedOn(board: Board, fields: Fields): Board {
  changeNumbers({ board }, PISTONS, ['total'], fields);
  return board;
}

/** Has a model answer on the total of the Pistons' game while the board cannot settle it, and leaves the answer waiting. */
async function leftWaiting(scene: Scene, put: (scene: Scene, board: Board) => Board): Promise<Shown> {
  scene.only(PISTONS, 'total');
  const shown = scene.shown(PISTONS, 'total');
  const { code, sent } = await scene.ask(PISTONS, { thinks: () => (scene.blocked = (board) => put(scene, board)) });
  assert.deepEqual([code, sent.length, scene.records(), scene.bench.entries()], [1, 1, [], {}]);
  assert.ok(scene.waiting(PISTONS, 'total')?.includes(SPREAD_PICK.expects), 'the answer is not on the disk');
  return shown;
}

/** What the board can show once it is read again, and whether the answer that waited then is a pick. */
const LATER: Record<string, { stands: boolean; does: (scene: Scene) => void }> = {
  'the same number, not changed since': { stands: true, does: () => undefined },
  'another line': { stands: false, does: (scene) => scene.moves(PISTONS, 'total', 'its line') },
  'another price of the first side': { stands: false, does: (scene) => scene.moves(PISTONS, 'total', 'the price of its first side') },
  'another price of the second side': { stands: false, does: (scene) => scene.moves(PISTONS, 'total') },
  'the same number, back from another one': { stands: false, does: (scene) => scene.change(PISTONS, 'total', { changedAt: new Date(scene.now - SECOND).toISOString() }) },
  'the same number, back from another one before the answer came': { stands: false, does: (scene) => scene.change(PISTONS, 'total', { changedAt: new Date(CAPTURED_AT_MS + CALL_TIME / 2).toISOString() }) },
};

for (const [name, { why, put }] of Object.entries(BLOCKS)) {
  test(`an answer that no read can settle waits, and a later run settles it with no call for it: ${name}`, async () => {
    for (const [later, { stands, does }] of Object.entries(LATER)) {
      await Scene.use(async (scene) => {
        const shown = await leftWaiting(scene, put);
        const kept = scene.waiting(PISTONS, 'total');
        const again = await scene.ask(PISTONS);
        assert.deepEqual([again.code, again.sent, scene.records(), scene.waiting(PISTONS, 'total')], [1, [], [], kept], later);
        scene.blocked = null;
        scene.passes(MINUTE);
        does(scene);
        const { code, sent } = await scene.ask(PISTONS, { gives: faulted(PISTONS) });
        const [settled, ...others] = scene.records();
        const { end, late } = lastRead(settled);
        assert.deepEqual([end, late, scene.waiting(PISTONS, 'total')], [stands ? 'stood' : 'moved', true, null], later);
        assert.deepEqual([code, sent.length, others.map(({ after }) => after)], stands ? [0, 0, []] : [1, 1, [settled?.sha256]], later);
        assert.ok(settled?.answer.said !== null, later);
        assert.deepEqual(scene.entry(PISTONS, 'total') === null ? null : numberIn(scene.entry(PISTONS, 'total') ?? {}), stands ? shown : null, later);
      });
    }
  });

  test(`never a pick from an answer that no read settled before the start, and the record says why: ${name}`, async () => {
    for (const isBlocked of [true, false]) {
      await Scene.use(async (scene) => {
        await leftWaiting(scene, put);
        scene.passes(Number(scene.listed(PISTONS).start) * SECOND - scene.now);
        if (!isBlocked) scene.blocked = null;
        const { code, sent } = await scene.ask(PISTONS);
        const [record, ...others] = scene.records();
        assert.deepEqual([code, sent, others, scene.bench.entries(), scene.waiting(PISTONS, 'total')], [1, [], [], {}, null]);
        const isRead = !isBlocked || why !== 'not read';
        assert.deepEqual([lastRead(record).end, lastRead(record).why], isRead ? ['started', null] : ['not settled', why]);
        assert.ok(record?.answer.said !== null, 'the record has no answer');
      });
    }
  });

  test(`an answer with faults has no pick to wait for: its record is kept at once, and there is no second call: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      const { sent } = await scene.ask(PISTONS, { thinks: () => (scene.blocked = (board) => put(scene, board)), gives: faulted(PISTONS) });
      const [record] = scene.records();
      assert.deepEqual([sent.length, lastRead(record).end, lastRead(record).why, scene.waiting(PISTONS, 'total')], [1, 'not settled', why, null]);
    }));
}

test('a number that was taken at most 186 seconds before the read settles an answer at once', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const { code } = await scene.ask(PISTONS, { thinks: () => scene.change(PISTONS, 'total', fetchedAt(scene.now - 186 * SECOND)) });
    assert.deepEqual([code, lastRead(scene.records()[0]).end], [0, 'stood']);
  }));

/** Ways in which this machine's clock can be wrong when the answer comes. */
const CLOCKS: Record<string, { before: number; after: number }> = {
  'an hour behind all along': { before: -HOUR, after: -HOUR },
  'an hour ahead from the answer on': { before: 0, after: HOUR },
};
for (const [name, { before, after }] of Object.entries(CLOCKS)) {
  test(`never a moved number that passes by a clock that runs wrong: ${name}`, async () => {
    for (const [how, does] of Object.entries({ 'it moved': (scene: Scene) => scene.moves(PISTONS, 'total'), 'it moved and came back': LATER['the same number, back from another one']?.does ?? assert.fail() })) {
      for (const isLate of [true, false]) {
        await Scene.use(async (scene) => {
          scene.skew = before;
          scene.only(PISTONS, 'total');
          const thinks = (): void => {
            scene.skew = after;
            if (isLate) scene.blocked = BLOCKS['the board does not answer']?.put.bind(null, scene) ?? null;
            else does(scene);
          };
          await scene.ask(PISTONS, { thinks, gives: (turn) => (turn.number === 1 ? undefined : faulted(PISTONS)(turn)) });
          if (isLate) {
            assert.deepEqual([scene.records(), scene.bench.entries()], [[], {}], how);
            scene.blocked = null;
            scene.passes(MINUTE);
            does(scene);
            await scene.ask(PISTONS, { gives: faulted(PISTONS) });
          }
          const isAwayAndBackByTheAnswer = !isLate && how === 'it moved and came back';
          if (!isAwayAndBackByTheAnswer) assert.deepEqual(scene.bench.entries(), {}, `${how}, late: ${isLate}`);
          assert.equal(scene.records().some((record) => lastRead(record).end === 'stood' && record.answer.said !== null && !isAwayAndBackByTheAnswer), false, how);
        });
      }
    }
  });
}

/** How far a clock is set while the model answers, and how that run ends. A clock that is ahead makes every copy of the board look old, so the next run keeps the pick. */
const STEPS = { 'set back an hour': { step: -HOUR, code: 0 }, 'set forward an hour': { step: HOUR, code: 1 } };
for (const [name, { step, code }] of Object.entries(STEPS)) {
  test(`never a paid answer lost over a clock that is ${name} while the model answers: its pick is kept, and the seconds of its call are the true ones`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      const first = await scene.ask(PISTONS, { thinks: () => (scene.skew = step) });
      scene.skew = 0;
      const second = await scene.ask(PISTONS);
      assert.deepEqual([first.code, first.err.filter((line) => line.startsWith('No '))], [code, []]);
      const ends = scene.records().map((record) => [record.tries[0]?.seconds, lastRead(record).end]);
      assert.deepEqual([first.sent.length, second.sent.length, ends, scene.entry(PISTONS, 'total') === null], [1, 0, [[CALL_TIME / SECOND, 'stood']], false]);
    }));
}

/** How far this machine's clock is from the true time: when a run starts, after its first read of the board, and when the model has answered. */
const CLOCKS_OF_A_RUN: Record<string, readonly [number, number, number]> = {
  'a clock that is right': [0, 0, 0],
  'a clock an hour behind': [-HOUR, -HOUR, -HOUR],
  'a clock that is set back an hour while the model answers and the machine is asleep': [0, 0, -HOUR],
  'a clock that is set back an hour between the read and the call': [0, -HOUR, -HOUR],
};
for (const [name, [atTheStart, afterTheRead, afterTheAnswer]] of Object.entries(CLOCKS_OF_A_RUN)) {
  test(`never a moved number that passes by an old copy of the board, in this run or a later one: the answer waits until the board is read as it is: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.skew = atTheStart;
      scene.only(PISTONS, 'total');
      let copy: Board | undefined;
      scene.blocked = (board) => (copy ??= board);
      scene.atRead = () => (scene.skew = afterTheRead);
      const thinks = (): void => {
        scene.atRead = () => undefined;
        scene.skew = afterTheAnswer;
        scene.passes(3 * MINUTE);
        scene.moves(PISTONS, 'total');
      };
      const first = await scene.ask(PISTONS, { thinks });
      const second = await scene.ask(PISTONS);
      assert.deepEqual([first.code, first.sent.length, second.code, second.sent.length, scene.records(), scene.bench.entries()], [1, 1, 1, 0, [], {}]);
      scene.blocked = null;
      const { code, sent } = await scene.ask(PISTONS);
      assert.deepEqual([code, sent.length, scene.records().map((record) => lastRead(record).end)], [0, 1, ['moved', 'stood']]);
      assert.deepEqual(numberIn(scene.entry(PISTONS, 'total') ?? {}), scene.shown(PISTONS, 'total'));
    }));
}

test("never a call on an old copy of the board for a game's second market, where the clock is set back while the model answers on the first", () =>
  Scene.use(async (scene) => {
    let copy: Board | undefined;
    scene.blocked = (board) => (copy ??= board);
    const thinks = (): void => {
      scene.passes(3 * MINUTE);
      scene.skew = -HOUR;
    };
    const { code, sent, err } = await scene.ask(PISTONS, { thinks });
    assert.deepEqual([code, sent.map(marketsAsked), err.filter((line) => line.startsWith('The total is not asked: ')).length], [1, [['spread']], 1], err.join('\n'));
  }));

test('never an entry where the board has the game started at the second read, though its first start had not come; one that starts later than it did gets its entry', async () => {
  for (const [startsIn, becomes, end] of [[HOUR, -SECOND, 'started'], [30 * SECOND, HOUR, 'stood'], [30 * SECOND, null, 'started']] as const) {
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'spread');
      const starts = (ms: number): void => void Object.assign(scene.listed(PISTONS), { start: String((scene.now + ms) / SECOND) });
      starts(startsIn);
      const { code, sent } = await scene.ask(PISTONS, { thinks: () => (becomes === null ? undefined : starts(becomes)) });
      const [record, ...others] = scene.records();
      const isPick = end === 'stood';
      assert.deepEqual([code, sent.length, others, lastRead(record).end], [isPick ? 0 : 1, 1, [], end], `${startsIn} ${becomes}`);
      assert.equal(scene.entry(PISTONS, 'spread') !== null, isPick, `${startsIn} ${becomes}`);
    });
  }
});

test('never a correction where the read after an answer with faults settled nothing, or has the game started: one call, no pick, and a line that says why', async () => {
  const why = "For the spread the market's number is not whole (awayOddsAmerican: Expected number, received null; homeOddsAmerican: Expected number, received null).";
  const reads: [string, (scene: Scene) => void, string, string | null][] = [
    ['not settled', (scene) => scene.change(PISTONS, 'spread', NO_NUMBER), why, null],
    ['started', (scene) => void Object.assign(scene.listed(PISTONS), { start: String(scene.now / SECOND) }), `Game ${PISTONS} has started.`, 'started'],
  ];
  for (const [end, thinks, words, notAgain] of reads) {
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'spread');
      const { code, sent, err } = await scene.ask(PISTONS, { thinks: () => thinks(scene), gives: faulted(PISTONS) });
      const [record, ...others] = scene.records();
      assert.deepEqual([code, sent.length, others, lastRead(record).end, record?.notAgain], [1, 1, [], end, notAgain]);
      assert.equal(err.filter((line) => line === `There was no other try: ${words}`).length, 1, err.join('\n'));
      assert.equal(scene.waiting(PISTONS, 'spread'), null, end);
    });
  }
});

test('never a word of an error where the comparing of the read after an answer throws: the answer waits, and a later read settles it with no call', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'spread');
    const { clock } = scene.bench;
    const throwsOnce = (): number => {
      scene.bench.clock = clock;
      throw new TypeError('MadeUpMark');
    };
    const first = await scene.ask(PISTONS, { thinks: () => (scene.bench.clock = throwsOnce) });
    const said = 'The answer on the spread waits for a read of the board that settles whether its number stood. The reading of the board failed (TypeError).';
    assert.deepEqual([first.code, first.sent.length, first.err.filter((line) => line.includes('spread')), scene.records()], [1, 1, [said], []]);
    assert.doesNotMatch(first.err.join('\n'), /MadeUpMark/);
    const second = await scene.ask(PISTONS);
    assert.deepEqual([second.code, second.sent.length, scene.records().map((record) => lastRead(record).end)], [0, 0, ['stood']]);
    assert.ok(scene.entry(PISTONS, 'spread') !== null, second.err.join('\n'));
  }));

test('what came of a call is on the disk before the board is read again', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'spread');
    const kept: (string | null)[] = [];
    await scene.ask(PISTONS, { thinks: () => (scene.atRead = () => kept.push(scene.waiting(PISTONS, 'spread'))) });
    const [atTheSecondRead] = kept;
    assert.ok(atTheSecondRead?.includes(SPREAD_PICK.expects), String(atTheSecondRead));
    assert.equal(scene.waiting(PISTONS, 'spread'), null);
  }));

/** What an ask for the total of the Pistons' game has on the disk: the answer that has no end yet, its public record, its entry and its kept answer. */
const onDisk = (scene: Scene): Record<'waiting' | 'record' | 'entry' | 'kept', boolean> => ({
  waiting: scene.waiting(PISTONS, 'total')?.includes(SPREAD_PICK.expects) ?? false,
  record: publicIn(scene.bench).some((path) => path.endsWith('.json')),
  entry: scene.entry(PISTONS, 'total') !== null,
  kept: existsSync(join(scene.bench.home, 'answers', `${SEARCH}.${PISTONS}.total.json`)),
});

const withoutRecord = (entry: Entry | null): Fields => ({ ...entry, asked: { ...entry?.asked, record: null } });

/** Stops a run at each step in turn, with a new bench for each, and hands on what the stopped run left. The first run that is not stopped ends it. */
async function atEachStop(model: (scene: Scene) => Model, then: (scene: Scene, stop: { place: string; calls: number }) => Promise<void>): Promise<number> {
  let isStopped = true;
  let steps = 0;
  while (isStopped) {
    steps += 1;
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      const { thinks, gives } = model(scene);
      let calls = 0;
      const counted: Model = {
        thinks: (turn) => {
          calls = turn.number;
          thinks?.(turn);
        },
        ...(gives === undefined ? {} : { gives }),
      };
      isStopped = await stoppedAt(steps, () => scene.ask(PISTONS, counted));
      await then(scene, { place: `stopped at step ${steps}`, calls });
    });
  }
  return steps;
}

test('never a second call for an answer that is on the disk: after a stop at any step the next run goes on from it, and one answer has one record', async () => {
  let whole: Fields = {};
  await Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    await scene.ask(PISTONS);
    whole = withoutRecord(scene.entry(PISTONS, 'total'));
  });
  const seen = new Set<string>();
  const steps = await atEachStop(() => ({}), async (scene, { place, calls }) => {
    const disk = onDisk(scene);
    if (calls > 0) seen.add(JSON.stringify(disk));
    const hasAnswer = disk.waiting || disk.record;
    scene.passes(MINUTE);
    const { sent } = await scene.ask(PISTONS);
    assert.equal(sent.length, hasAnswer ? 0 : 1, place);
    const [record, ...others] = scene.records();
    assert.deepEqual([others, lastRead(record).end, onDisk(scene)], [[], 'stood', { waiting: false, record: true, entry: true, kept: true }], place);
    if (hasAnswer) assert.deepEqual(withoutRecord(scene.entry(PISTONS, 'total')), whole, place);
    if (calls > 0) assert.deepEqual(record?.stoppedBefore, hasAnswer ? [] : [CAPTURED_AT_MS / SECOND], place);
  });
  assert.ok(steps > 20, String(steps));
  const places = [
    { waiting: false, record: false, entry: false, kept: false },
    { waiting: true, record: false, entry: false, kept: false },
    { waiting: true, record: true, entry: false, kept: false },
    { waiting: true, record: true, entry: true, kept: false },
    { waiting: true, record: true, entry: true, kept: true },
  ];
  for (const place of places) assert.ok(seen.has(JSON.stringify(place)), `${JSON.stringify(place)} in ${[...seen].join(' ')}`);
});

test('never an entry from an answer that did not stand, over a stop at any step and by any later run, and it is still kept in public as none', async () => {
  const model = (scene: Scene): Model => ({
    thinks: ({ number }) => (number === 1 ? scene.moves(PISTONS, 'total') : undefined),
    gives: (turn) => (turn.number === 1 ? undefined : faulted(PISTONS)(turn)),
  });
  let voided = 0;
  await atEachStop(model, async (scene, { place }) => {
    const { waiting, record } = onDisk(scene);
    for (let run = 0; run < 2; run += 1) {
      scene.passes(MINUTE);
      await scene.ask(PISTONS, { gives: faulted(PISTONS) });
      assert.deepEqual(scene.bench.entries(), {}, place);
    }
    if (!waiting && !record) return;
    voided += 1;
    const ofTheAnswer = scene.records().filter(({ answer }) => answer.said !== null);
    assert.deepEqual(ofTheAnswer.map((each) => lastRead(each).end), ['moved'], place);
  });
  assert.ok(voided > 0, 'no stop left an answer on the disk');
});

/** The body of a turn whose one search found a page with this address and title. */
const bodyThatFound = (answer: string, page: { url?: string; title?: string }): string => {
  const found = { url: 'https://example.com/a', title: 'A made-up page', ...page };
  const was = '"url":"https://example.com/a","title":"A made-up page"';
  const body = streamOf(answer);
  assert.ok(body.includes(was), was);
  return body.replace(was, () => JSON.stringify(found).slice(1, -1));
};

test("a public record says each search's words, and each result's address and title as the provider gives them, and no page's text", () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'spread');
    await scene.ask(PISTONS);
    const [record] = scene.records();
    assert.deepEqual(record?.tries[0]?.searched, [{ query: 'a made-up query', found: [{ url: 'https://example.com/a', title: 'A made-up page' }], failed: null }]);
    const [path = ''] = publicIn(scene.bench);
    assert.equal(readFileSync(join(scene.bench.home, path), 'utf8').includes('bWFkZSB1cA=='), false);
  }));

const MOST_OF_A_TITLE = 300;
const MOST_OF_AN_ADDRESS = 2048;
const ADDRESS = 'https://example.com/';
const [A_KEY = ''] = Object.values(KEYS);

/** What a page can be called, and whether a public record holds it as it is. One that it does not hold is null there. */
const TITLES: Record<string, { title: string; isHeld: boolean }> = {
  'markup, which stays a text': { title: '<script>alert(1)</script>', isHeld: true },
  'as long as one can be': { title: 'a'.repeat(MOST_OF_A_TITLE), isHeld: true },
  'one character longer': { title: 'a'.repeat(MOST_OF_A_TITLE + 1), isHeld: false },
  'half of a pair': { title: 'a \ud83d b', isHeld: false },
  'a character that turns the line around': { title: 'a \u202e b', isHeld: false },
  'a line break': { title: 'a\nb', isHeld: false },
  'more layers of escapes than are read': { title: `\\u005c${'u005c'.repeat(9)}`, isHeld: false },
  'a key of this program': { title: `a ${A_KEY} b`, isHeld: false },
};

const ADDRESSES: Record<string, { url: string; isHeld: boolean }> = {
  'with no lock': { url: 'http://example.com/', isHeld: true },
  'as long as one can be': { url: ADDRESS.padEnd(MOST_OF_AN_ADDRESS, 'a'), isHeld: true },
  'one character longer': { url: ADDRESS.padEnd(MOST_OF_AN_ADDRESS + 1, 'a'), isHeld: false },
  'a script': { url: 'javascript:alert(1)', isHeld: false },
  'a file': { url: 'file:///etc/passwd', isHeld: false },
  'no address': { url: 'a made-up text', isHeld: false },
  'a key of this program': { url: `${ADDRESS}?k=${A_KEY}`, isHeld: false },
};

const PAGES = [
  ...Object.entries(TITLES).map(([name, { title, isHeld }]) => ({ name: `a title: ${name}`, page: { title }, held: { url: 'https://example.com/a', title: isHeld ? title : null } })),
  ...Object.entries(ADDRESSES).map(([name, { url, isHeld }]) => ({ name: `an address: ${name}`, page: { url }, held: { url: isHeld ? url : null, title: 'A made-up page' } })),
];
for (const { name, page, held } of PAGES) {
  test(`never a paid answer lost to what a page that it found is called, and never in public what does not fit: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.bench.environment = KEYS;
      scene.only(PISTONS, 'spread');
      const { code } = await scene.ask(PISTONS, { gives: ({ markets }) => ({ body: bodyThatFound(answerTo(PISTONS, markets), page) }) });
      assert.deepEqual([code, scene.records()[0]?.tries[0]?.searched[0]?.found], [0, [held]]);
      assert.ok(scene.entry(PISTONS, 'spread') !== null, 'there is no entry');
    }));
}

/** How many escapes lie in one another in a title. With the two layers that a record adds, the first two make the most that are read for a key, or less. */
const ESCAPES_ABOUT_THE_MOST = [5, 6, 7, 8];

test('never a paid answer lost to the escapes in a title: at each number of them about the most that are read the record is there, and only a title that it can hold is in it', async () => {
  const held = new Map<number, boolean>();
  for (const layers of ESCAPES_ABOUT_THE_MOST) {
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'spread');
      const title = `\\${'u005c'.repeat(layers)}`;
      const { code } = await scene.ask(PISTONS, { gives: ({ markets }) => ({ body: bodyThatFound(answerTo(PISTONS, markets), { title }) }) });
      const found = scene.records()[0]?.tries[0]?.searched[0]?.found[0];
      assert.deepEqual([code, found], [0, { url: 'https://example.com/a', title: found?.title === null ? null : title }], String(layers));
      assert.ok(scene.entry(PISTONS, 'spread') !== null, String(layers));
      held.set(layers, found?.title === title);
    });
  }
  assert.deepEqual([...held.values()], [true, true, false, false]);
});

test('never a key of this program in the file of an answer that waits: each text with one is struck out or left out, and the answer is settled from it as any other', () =>
  Scene.use(async (scene) => {
    scene.bench.environment = KEYS;
    scene.only(PISTONS, 'spread');
    const page = { url: `${ADDRESS}?k=${A_KEY}`, title: `a ${A_KEY} b` };
    const { code } = await scene.ask(PISTONS, { thinks: () => scene.change(PISTONS, 'spread', NO_NUMBER), gives: ({ markets }) => ({ body: bodyThatFound(answerTo(PISTONS, markets), page) }) });
    const text = scene.waiting(PISTONS, 'spread');
    assert.deepEqual([code, text?.includes(SPREAD_PICK.expects), text !== null && PART_OF_A_KEY.test(text)], [1, true, false]);
  }));

test('never one form of a record taken for the other: each is read under its own version alone, and one of the new form is of one market', async () => {
  const isRead = (record: Fields): boolean => {
    try {
      return readPublicRecord(Buffer.from(canonicalize(record))).text.length > 0;
    } catch {
      return false;
    }
  };
  const old = readdirSync(OLD_ASKS).filter((name) => name.endsWith('.json')).map((name) => readJson(join(OLD_ASKS, name)));
  assert.ok(old.length > 0, 'there is no old record');
  for (const record of old) {
    assert.deepEqual([record.version, isRead(record), picksIn(readPublicRecord(Buffer.from(canonicalize(record)))).length], [OLD_RECORD, true, 2]);
    assert.deepEqual([isRead({ ...record, version: RECORD }), isRead({ ...record, after: null })], [false, false]);
  }
  await Scene.use(async (scene) => {
    await scene.ask(PISTONS);
    const [spread, total] = publicIn(scene.bench).map((path) => readJson(join(scene.bench.home, path)) as Fields & { tries: Fields[]; markets: unknown[] });
    assert.ok(spread !== undefined && total !== undefined, 'a market has no record');
    const withoutRead = spread.tries.map(({ again: _, ...rest }) => rest);
    const { after: _, ...withoutAfter } = spread;
    assert.deepEqual([spread.version, isRead(spread), isRead(total)], [RECORD, true, true]);
    assert.deepEqual([isRead({ ...spread, version: OLD_RECORD }), isRead({ ...spread, tries: withoutRead }), isRead(withoutAfter)], [false, false, false]);
    assert.deepEqual([isRead({ ...spread, markets: [...spread.markets, ...total.markets] }), isRead({ ...spread, markets: [] })], [false, false]);
  });
});

/** Puts the old record of the Pistons' game among a scene's own, and gives what it says. */
function putOldRecord(scene: Scene): ReturnType<typeof readPublicRecord> {
  const [name = ''] = readdirSync(OLD_ASKS).filter((each) => each.includes(`.${PISTONS}.`) && each.endsWith('.json'));
  const bytes = readFileSync(join(OLD_ASKS, name));
  const folder = join(scene.bench.home, 'answers', 'public');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, publicName(SEARCH, PISTONS, sha256Hex(bytes))), bytes);
  return readPublicRecord(bytes);
}

test('never a later entry of an old record once the game has started: the one that was written before is told of, and both kept answers are there', () =>
  Scene.use(async (scene) => {
    putOldRecord(scene);
    const start = Number(scene.listed(PISTONS).start) * SECOND;
    scene.bench.clock = () => (Object.keys(scene.bench.entries()).length > 0 ? start : scene.now);
    const { code, sent, out, err } = await scene.ask(PISTONS);
    assert.deepEqual([code, sent, err[0]], [1, [], `No other entry was written: Game ${PISTONS} has started.`]);
    assert.deepEqual(Object.keys(scene.bench.entries()), [`${SEARCH}.${PISTONS}.spread.entry`]);
    assert.deepEqual(out.map((line) => line.split(',')[0]), ['spread: entry', `spread: ${SPREAD_PICK.side}`, 'total: under']);
  }));

test('an old record that lies there gives its entries as before, with no call', () =>
  Scene.use(async (scene) => {
    const open = putOldRecord(scene);
    const { sent } = await scene.ask(PISTONS);
    assert.deepEqual([sent, Object.values(scene.bench.entries())], [[], picksIn(open).map((market) => entryOf(open, market))]);
  }));
