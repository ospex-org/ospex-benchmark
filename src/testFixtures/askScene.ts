import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { basename, dirname, join } from 'node:path';
import { type Came } from '../modelCall.js';
import { timeUp } from '../runClock.js';
import { type MarketKey } from '../types.js';
import { argvOf, CANADIENS, CANADIENS_ANSWER, countFile, filesUnder, marketsAsked, PISTONS, PISTONS_ANSWER, provider, publicIn, readJson, scored, SEARCH, startBy, type AskEnd, type Sent } from './askBench.js';
import { Bench, CAPTURED_AT_MS, capturedBoard, changeNumbers, fetchGameAt, listedGame, MINUTE, numbersOf, SECOND, type Listing } from './picksBench.js';
import { stoppedAt } from './stoppedAt.js';

export const BLOCK_TIME = 2 * SECOND;
export const CALL_TIME = MINUTE;

export type Fields = Record<string, unknown>;
export type Board = Bench['board'];

/** A market's number as a public record holds it. */
export interface Shown {
  line?: unknown;
  price?: unknown;
}

/** What a public record says of the read after one call. */
export interface Again extends Shown {
  end: string;
  why: string | null;
  late: boolean;
  read: { block: number; hash: string; time: number } | null;
  taken?: number;
  changed?: number;
}

/** The parts of a public record that the cases read, with the SHA-256 in its name. */
export interface OpenRecord {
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
export interface Turn {
  number: number;
  markets: string[];
}

/** What happens while the stand-in for a model thinks, and what it then gives. It gives a good answer unless `gives` has another. */
export interface Model {
  thinks?: (turn: Turn) => void;
  gives?: (turn: Turn) => string | Partial<Came> | undefined;
}

export type Run = AskEnd & { sent: Sent[] };
export type Entry = Fields & Shown & { asked: { record: string } };

export const GAMES: Record<string, { facts: object; picks: Fields }> = { [PISTONS]: PISTONS_ANSWER, [CANADIENS]: CANADIENS_ANSWER };
export const EVERY_MARKET: readonly (readonly [string, MarketKey])[] = [[PISTONS, 'spread'], [PISTONS, 'total'], [CANADIENS, 'moneyline'], [CANADIENS, 'total']];

/** An answer for the markets that were asked, with a change to each pick. */
export function answerTo(game: string, markets: readonly string[], change: Fields = {}): string {
  const { facts, picks } = GAMES[game] ?? assert.fail(game);
  return JSON.stringify({ facts, picks: Object.fromEntries(markets.map((market) => [market, { ...(picks[market] as object), ...change }])) });
}

/** A change to a pick that the check of an answer refuses. */
export const FAULT = { news: 6 };

export const faulted = (game: string) => ({ markets }: Turn): string => answerTo(game, markets, FAULT);

export const NO_NUMBER = { awayOddsAmerican: null, homeOddsAmerican: null, overOddsAmerican: null, underOddsAmerican: null };

/** One case: a bench whose clock and board go on while a model thinks. */
export class Scene {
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

  /** One run whose every call takes a minute: of `ask` with the flags that are given, and with none a run that is no trial. */
  async ask(game: string, { thinks, gives }: Model = {}, ...extra: string[]): Promise<Run> {
    const { call, sent } = provider('');
    const end = await startBy(extra)(this.bench, argvOf(game, SEARCH, ...extra), {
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

  /** The markets of the one game that was asked that have a kept answer in a folder. */
  keptMarkets(folder: string): string[] {
    const names = filesUnder(this.bench).filter((path) => dirname(path) === folder && path.endsWith('.json')).map((path) => basename(path));
    return names.map((name) => name.split('.')[2] ?? assert.fail(name));
  }

  /** The file of a market's calls while an answer in it has no end yet, or null. */
  waiting(game: string, market: string, folder = 'answers'): string | null {
    const path = countFile(this.bench, market, { game, folder });
    return existsSync(path) && readJson(path)['came'] !== null ? readFileSync(path, 'utf8') : null;
  }
}

/** The two ways in which a run starts, by the flags of a case and the folder that the run keeps its files in: one that is no trial, and the command, whose run is one. */
export const STARTS = [{ folder: 'answers', extra: [] }, { folder: 'trials', extra: ['--trial'] }] as const;

export type Move = (number: Record<string, number>) => Fields;
export const more = (name: string, by = 1): Move => ({ [name]: was = 0 }) => ({ [name]: was + by });
export const TEAM_PRICES = { 'the price of its first side': more('awayOddsAmerican'), 'the price of its second side': more('homeOddsAmerican') };

/** Each part of a market's number that can move alone, by what it is. */
export const MOVES: Record<MarketKey, Record<string, Move>> = {
  moneyline: TEAM_PRICES,
  spread: { ...TEAM_PRICES, 'its line': ({ homeLine = 0 }) => ({ homeLine: homeLine - 0.5, awayLine: 0.5 - homeLine }) },
  total: { 'the price of its first side': more('overOddsAmerican'), 'the price of its second side': more('underOddsAmerican'), 'its line': more('line', 0.5) },
};

/** The read after the last call of a record. */
export const lastRead = (record: OpenRecord | undefined): Again => record?.tries.at(-1)?.again ?? assert.fail('no read after the last call');

export const numberIn = ({ line, price }: Shown): Shown => ({ ...(line === undefined ? {} : { line }), price });

export const callsOn = ({ sent }: Run, market: string): number => sent.filter((each) => marketsAsked(each).includes(market)).length;

/** Stops a run at each step in turn, with a new bench for each, and hands on what the stopped run left. The first run that is not stopped ends it. */
export async function atEachStop(model: (scene: Scene) => Model, then: (scene: Scene, stop: { place: string; calls: number }) => Promise<void>, extra: readonly string[] = []): Promise<number> {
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
      isStopped = await stoppedAt(steps, () => scene.ask(PISTONS, counted, ...extra));
      await then(scene, { place: `stopped at step ${steps}`, calls });
    });
  }
  return steps;
}
