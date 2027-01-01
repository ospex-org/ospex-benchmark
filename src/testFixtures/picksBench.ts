import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BASELINE_RULES_PARTICIPANTS } from '../baselineRules.js';
import { PROVIDER_KEY_VARS } from '../config.js';
import { DAY_CAP_FILE } from '../dayCap.js';
import type { EntrantRow } from '../entrants.js';
import type { FileLock } from '../kernelGuard.js';
import { runPicks } from '../picksMain.js';
import type { PickFile } from '../pickFile.js';
import type { BoardBlock, BoardGame } from '../publicBoard.js';

/** A game's entry as the board lists it, with its start in seconds. */
export type ListedGame = BoardGame;

/** The parts of a listing of the public board that the cases read or change. */
export interface Listing {
  block: BoardBlock;
  games: ListedGame[];
  stopped?: string;
  next?: string;
}

/** What the made-up board answers to one request. */
export interface PageAnswer {
  status: number;
  body: unknown;
  next?: string | undefined;
}

/** How the stand-in for `take` answers one run: fields of the result's line, one to leave out, or a text in its place. */
export interface StandInAnswer {
  result?: Record<string, unknown>;
  without?: string;
  text?: string;
  code?: number;
  words?: string;
  holds?: boolean;
}

/** What the stand-in wrote down as it started: node's own options, its arguments, its environment, and the pick's file at that moment. */
export interface Call {
  execArgv: string[];
  argv: string[];
  env: Record<string, string>;
  kept: PickFile | null;
}

/** How one pass ended, and what it wrote. */
export interface PassEnd {
  code: number;
  out: Record<string, unknown>[];
  err: string[];
}

export type League = 'nba' | 'nhl';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const WORKER = join(REPO, 'src', 'testFixtures', 'picksPassWorker.ts');
const ASK_WORKER = join(REPO, 'src', 'testFixtures', 'askWorker.ts');
const LONG_LIMIT_MS = 60_000;
const POLL_MS = 20;
const WAIT_MS = 30_000;
const BET = '--bet';
const NO_PROVIDER_KEY = Object.fromEntries(PROVIDER_KEY_VARS.map((name) => [name, undefined]));
const CLEANUP = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;

const STAND_IN = `
const fs = require('node:fs');
const path = require('node:path');
const argv = process.argv.slice(2);
const flag = (name) => (argv.includes('--' + name) ? argv[argv.indexOf('--' + name) + 1] : null);
const folder = path.join(__dirname, 'calls');
const { from, answers } = JSON.parse(fs.readFileSync(path.join(__dirname, 'answers.json'), 'utf8'));
const number = fs.readdirSync(folder).length;
const answer = answers[Math.min(number - from, answers.length - 1)];
const file = path.join(path.dirname(flag('keystores')), 'picks', flag('decision') + '.json');
const kept = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
const asked = new Date().toISOString();
const beside = path.join(__dirname, 'call.new');
fs.writeFileSync(beside, JSON.stringify({ execArgv: process.execArgv, argv, env: process.env, kept }));
fs.renameSync(beside, path.join(folder, String(number).padStart(4, '0') + '.json'));
if (answer.words !== undefined) process.stderr.write(answer.words + '\\n');
const EXIT = { filled: 0, refused: 1, 'not filled': 1, 'no quote': 1, started: 1, 'not known': 2 };
function end() {
  const result = {
    state: 'no quote', refusal: null, short: [], decision: flag('decision'),
    account: '0x' + '11'.repeat(20), game: flag('game'), market: flag('market'), side: flag('side'),
    lineTicks: Number(flag('line-ticks') ?? 0), stake: '10000', order: null, quote: null, filled: null,
    wins: null, odds: null, crosses: [], final: null, start: null,
    times: { asked, ended: new Date().toISOString() }, ...answer.result,
  };
  delete result[answer.without];
  process.exitCode = answer.code ?? EXIT[result.state];
  process.stdout.write((answer.text ?? JSON.stringify(result)) + '\\n');
}
function wait() {
  if (fs.existsSync(path.join(__dirname, 'release'))) end();
  else setTimeout(wait, ${POLL_MS});
}
if (answer.holds) {
  setTimeout(() => process.exit(9), ${LONG_LIMIT_MS}).unref();
  wait();
} else end();
`;

const LIMITS_FILE = 'limits.txt';
const LIMIT_RECORDER = `
import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const { spawn } = childProcess;
childProcess.spawn = (program, argv, options) => {
  if (argv.includes('take')) appendFileSync(new URL('${LIMITS_FILE}', import.meta.url), options.timeout + '\\n');
  return spawn(program, argv, options);
};
syncBuiltinESMExports();
`;

const captured = (league: League): Listing =>
  (JSON.parse(readFileSync(join(REPO, 'fixtures', `public-board-${league}.json`), 'utf8')) as { value: Listing }).value;

/** An answer that is shown, with the listing in it. */
export const page = (listing: Listing): PageAnswer => ({ status: 200, body: { shown: true, value: listing }, next: listing.next });

/** The captured first page of a league, with a change made to it. */
export function changed(league: League, change: (listing: Listing) => void): Listing {
  const listing = captured(league);
  change(listing);
  return listing;
}

/** The most characters that a time of the board may have, and the most digits of a block's number. */
export const MOST_OF_A_TIME = 40;
const mostDigits = (text: string): string => text.padStart(MOST_OF_A_TIME, '0');
const oneTooMany = (text: string): string => `0${mostDigits(text)}`;

/** A block whose number and time have the most digits that the board's form takes. */
export const withMostDigits = ({ number, hash, time }: BoardBlock): BoardBlock => ({ number: mostDigits(number), hash, time: mostDigits(time) });

/** Changes to a block that give it another form than the chain's. */
export const OTHER_BLOCKS: Record<string, (block: BoardBlock) => BoardBlock> = {
  'a time of 41 digits': (block) => ({ ...block, time: oneTooMany(block.time) }),
  'a time that is not digits alone': (block) => ({ ...block, time: '2026-12-27T18:32:47Z' }),
  'a number of 41 digits': (block) => ({ ...block, number: oneTooMany(block.number) }),
  'a number that is not digits alone': (block) => ({ ...block, number: '0x5f2b9a2' }),
  'a hash with a digit less': (block) => ({ ...block, hash: block.hash.slice(0, -1) }),
  'a hash with a digit more': (block) => ({ ...block, hash: `${block.hash}0` }),
  'a hash with a line break after it': (block) => ({ ...block, hash: `${block.hash}\n` }),
  'a hash in capitals': (block) => ({ ...block, hash: block.hash.toUpperCase().replace('0X', '0x') }),
};

/** The last page of a league: no game, and no further page. */
export const lastPage = (league: League): Listing =>
  changed(league, (listing) => {
    listing.games = [];
    delete listing.next;
  });

/** The board as it was captured, with an end put to the league whose second page was not captured. */
export const capturedBoard = (): Record<League, PageAnswer[]> => ({
  nba: [page(captured('nba')), page(lastPage('nba'))],
  nhl: [page(captured('nhl'))],
});

/** The market's number for each market of a listed game, as the board wrote it. */
export const numbersOf = ({ reference }: ListedGame): Record<string, Record<string, unknown>> =>
  (reference as { value: Record<string, Record<string, unknown>> }).value;

/** Changes to a number after which the board last fetched it at a time, in milliseconds. */
export const fetchedAt = (ms: number): { pollCapturedAt: string } => ({ pollCapturedAt: new Date(ms).toISOString() });

/** Has the board last fetch every number of a game at a time, in milliseconds. */
export function fetchGameAt(game: ListedGame, ms: number): void {
  for (const number of Object.values(numbersOf(game))) Object.assign(number, fetchedAt(ms));
}

/** The captured board, with every number of every game last fetched at a time, in milliseconds. */
export function boardFetchedAt(ms: number): Record<League, PageAnswer[]> {
  const board = capturedBoard();
  for (const league of ['nba', 'nhl'] as const) {
    board[league][0] = page(changed(league, ({ games }) => games.forEach((game) => fetchGameAt(game, ms))));
  }
  return board;
}

/** Lengths of time, in milliseconds. */
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** The time of the capture's first block, in milliseconds: before the start of every game in it. */
export const CAPTURED_AT_MS = Number(captured('nba').block.time) * SECOND;

/** The address of the author in the formats' own examples. Its key is published for tests. */
export const TEST_AUTHOR = '0xf02b60da7631b1ed43d7d98220265e1212fb3321';

const ADDRESS_DIGITS = 40;

/** A made-up address for each of the rules: the digits of its place in their order, from 1. */
export const RULE_ADDRESSES: Readonly<Record<string, string>> = Object.fromEntries(
  BASELINE_RULES_PARTICIPANTS.map((entrant, index) => [entrant, `0x${String(index + 1).repeat(ADDRESS_DIGITS)}`]),
);

/** The name under which a made-up person stands in the tests' list of entrants. */
export const PERSON = 'made-up-person';

/** A list of entrants with the six rules and that person, whose addresses count from the first block on. */
export const EVERY_ROW: readonly EntrantRow[] = [
  ...Object.entries(RULE_ADDRESSES).map(([entrant, address]) => ({ entrant, address, first: 1, last: null })),
  { entrant: PERSON, address: TEST_AUTHOR, first: 1, last: null },
];

/** Made-up addresses for the two settings that a pass hands on to `take`. */
export const ENDPOINTS = {
  POLYGON_RPC_URL: 'https://node.invalid/v2/a-made-up-node-key',
  OSPEX_COURIER_URL: 'https://courier.invalid/a-made-up-courier-path',
};

/** One game of a listing, which must be there. */
export function gameOf(listing: Listing, id: string): ListedGame {
  const game = listing.games.find(({ gameId }) => gameId === id);
  if (game === undefined) throw new Error(`game ${id} is not in the capture`);
  return game;
}

/** The tests' own lock: a file that is there while the lock is held. A process that is killed leaves it. */
export function fileLock(path: string): FileLock {
  const held = `${path}.held`;
  let fd: number;
  try {
    fd = openSync(held, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'busy';
    throw error;
  }
  return {
    release: () => {
      closeSync(fd);
      unlinkSync(held);
    },
  };
}

/** One game as a bench's board lists it now. */
export function listedGame(bench: Pick<Bench, 'board'>, id: string): ListedGame {
  const games = Object.values(bench.board).flatMap((pages) => pages.flatMap(({ body }) => (body as { value?: Listing }).value?.games ?? []));
  const game = games.find(({ gameId }) => gameId === id);
  if (game === undefined) throw new Error(`game ${id} is not on the bench's board`);
  return game;
}

/** Changes the market's number for some markets of a game, on a bench's board as it is now. */
export function changeNumbers(bench: Pick<Bench, 'board'>, game: string, markets: readonly string[], fields: Record<string, unknown>): void {
  const numbers = numbersOf(listedGame(bench, game));
  for (const market of markets) {
    const number = numbers[market];
    if (number === undefined) throw new Error(`game ${game} has no ${market}`);
    Object.assign(number, fields);
  }
}

/** Waits until something is so, and fails after half a minute. */
export async function until(what: string, isSo: () => boolean): Promise<void> {
  for (const end = Date.now() + WAIT_MS; !isSo(); ) {
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** The files and folders of a bench are written by their owner alone, as a home folder's are, whatever the umask of whoever runs the cases. */
const OWNER_ALONE_WRITES = 0o022;
process.umask(OWNER_ALONE_WRITES);

/** A made-up home folder, a made-up board and a stand-in for `take`, for one case. */
export class Bench {
  readonly root = mkdtempSync(join(tmpdir(), 'picks-'));
  readonly home = join(this.root, 'home');
  readonly picks = join(this.home, 'picks');
  /** The stand-in's program. Its ending has it run as it is written wherever the folder for temporary files is, also under a package of modules. */
  readonly main = join(this.root, 'main.cjs');
  /** The file of this bench's list of entrants. */
  readonly entrants = join(this.root, 'addresses.json');
  /** What the board answers, by league and in the order of its pages. */
  board = capturedBoard();
  /** The requests that the board got: the league, and the cursor of a page that is not the first. */
  readonly requests: string[] = [];
  /** More of the environment for the passes of this bench. */
  environment: Record<string, string | undefined> = {};
  /** The time for a pass in this process, in milliseconds. */
  clock = (): number => CAPTURED_AT_MS;
  private url = '';
  private readonly server = createServer((request, response) => {
    const query = new URL(request.url ?? '', 'http://127.0.0.1').searchParams;
    const league = query.get('sport') as League;
    const cursor = query.get('cursor');
    this.requests.push([league, ...(cursor === null ? [] : [cursor])].join(' '));
    const pages = this.board[league];
    const { status, body } = pages[cursor === null ? 0 : pages.findIndex(({ next }) => next === cursor) + 1] ?? { status: 500, body: {} };
    response.writeHead(status, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify(body));
  });

  /** Runs a case on a bench of its own, and takes the bench away after it. */
  static async use(body: (bench: Bench) => Promise<void>): Promise<void> {
    const bench = new Bench();
    mkdirSync(join(bench.root, 'calls'));
    mkdirSync(bench.picks, { recursive: true });
    writeFileSync(bench.main, STAND_IN);
    bench.lists(EVERY_ROW);
    bench.answers({});
    await new Promise<void>((resolve) => bench.server.listen(0, '127.0.0.1', resolve));
    bench.url = `http://127.0.0.1:${(bench.server.address() as AddressInfo).port}`;
    try {
      await body(bench);
    } finally {
      bench.release();
      bench.server.close();
      rmSync(bench.root, CLEANUP);
    }
  }

  /** The stand-in's next answers, in order. The last one is given for every run after it. */
  answers(...answers: StandInAnswer[]): void {
    writeFileSync(join(this.root, 'answers.json'), JSON.stringify({ from: this.calls().length, answers }));
  }

  /** Puts these rows in the list of entrants, whatever they are. */
  lists(rows: unknown): void {
    writeFileSync(this.entrants, JSON.stringify(rows));
  }

  /** Every entry that is kept, by its file's name in that order. */
  entries(): Record<string, string> {
    const names = this.answerFiles().filter((name) => name.endsWith('.entry'));
    return Object.fromEntries(names.map((name) => [name, readFileSync(join(this.home, 'answers', name), 'utf8')]));
  }

  /** The names in the folder of the entries, also of a file that is whole and has not got its own name yet. */
  answerFiles(): string[] {
    const folder = join(this.home, 'answers');
    return existsSync(folder) ? readdirSync(folder).sort() : [];
  }

  /** Every run of the stand-in so far. */
  calls(): Call[] {
    const folder = join(this.root, 'calls');
    return readdirSync(folder).sort().map((name) => JSON.parse(readFileSync(join(folder, name), 'utf8')) as Call);
  }

  /** Lets a run that holds go on. */
  release(): void {
    writeFileSync(join(this.root, 'release'), '');
  }

  pickText(decision: string): string {
    return readFileSync(join(this.picks, `${decision}.json`), 'utf8');
  }

  pick(decision: string): PickFile {
    return JSON.parse(this.pickText(decision)) as PickFile;
  }

  /** The environment that a pass of this bench gets, over the one that the tests run in: with no provider's key. */
  settings(): Record<string, string | undefined> {
    const own = { OSPEX_AGENTS_HOME: this.home, OSPEX_TAKE_MAIN: this.main, OSPEX_API_URL: this.url };
    return { ...NO_PROVIDER_KEY, ...own, ...this.environment };
  }

  /** Runs something in this process with this bench's environment, and puts the tests' own back after it. */
  async within<T>(run: () => Promise<T>): Promise<T> {
    const settings = this.settings();
    const before = Object.keys(settings).map((name) => [name, process.env[name]] as const);
    setEnvironment(Object.entries(settings));
    try {
      return await run();
    } finally {
      setEnvironment(before);
    }
  }

  /** One pass in this process that places bets. */
  async pass(argv: string[], over: { lock?: (path: string) => FileLock; runLimitMs?: number } = {}): Promise<PassEnd> {
    const { code, out, err } = await this.run([BET, ...argv], over);
    return { code, out: out.map((line) => JSON.parse(line) as Record<string, unknown>), err };
  }

  /** One run of the command in this process with these arguments alone: it writes entries unless they say otherwise. */
  async run(argv: string[], over: { lock?: (path: string) => FileLock; runLimitMs?: number } = {}): Promise<{ code: number; out: string[]; err: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await this.within(() =>
      runPicks(argv, {
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        lock: over.lock ?? fileLock,
        runLimitMs: over.runLimitMs ?? LONG_LIMIT_MS,
        clock: () => this.clock(),
        entrants: this.entrants,
      }),
    );
    return { code, out, err };
  }

  /** One pass that places bets, in a process of its own, with the tests' lock. */
  passInItsOwnProcess(argv: string[]): ChildProcess {
    return this.start(WORKER, [BET, ...argv]);
  }

  /** The command itself, to place bets, in a process of its own, with the system's lock. */
  command(argv: string[]): ChildProcess {
    return this.start(join(REPO, 'src', 'picksMain.ts'), [BET, ...argv]);
  }

  /** The command that writes a person's entry, in a process of its own, with lines that are typed to it. */
  writeEntryCommand(argv: string[], typed: string): ChildProcess {
    const child = this.start(join(REPO, 'src', 'writeEntryMain.ts'), argv, 'pipe');
    child.stdin?.end(typed);
    return child;
  }

  /** The command `ask`, in a process of its own. It has the call to the provider itself, so it is started with `--show` or with no key. */
  askCommand(argv: string[]): ChildProcess {
    const settings = this.settings();
    if (!argv.includes('--show') && PROVIDER_KEY_VARS.some((name) => settings[name] !== undefined)) throw new Error('this would call a model');
    return this.start(join(REPO, 'src', 'askMain.ts'), argv);
  }

  /** An ask in a process of its own whose model never answers. A file in this bench's folder says that it was called. */
  askWithNoEnd(argv: string[], called = 'called', dayCap = DAY_CAP_FILE): ChildProcess {
    return this.start(ASK_WORKER, [join(this.root, called), dayCap, ...argv]);
  }

  /** The command itself, or on a system without its lock a pass in a process of its own. Both hand on the real limit. */
  realRun(argv: string[]): ChildProcess {
    return process.platform === 'linux' ? this.command(argv) : this.passInItsOwnProcess(argv);
  }

  /** Makes each later process of a pass write down the time limit, in milliseconds, with which it starts take. */
  recordLimits(): void {
    const recorder = join(this.root, 'recorder.mjs');
    writeFileSync(recorder, LIMIT_RECORDER);
    this.environment = { ...this.environment, NODE_OPTIONS: `--import=${pathToFileURL(recorder).href}` };
  }

  /** The limits that were written down, one for each run. */
  limits(): string[] {
    return readFileSync(join(this.root, LIMITS_FILE), 'utf8').trimEnd().split('\n');
  }

  /** A program of this repo in a process of its own, with this bench's environment and time. */
  start(script: string, argv: string[], stdin: 'ignore' | 'pipe' = 'ignore'): ChildProcess {
    return spawn(process.execPath, ['--import', 'tsx', script, ...argv], {
      cwd: REPO,
      env: { ...process.env, PICKS_CLOCK_MS: String(this.clock()), ...this.settings() },
      stdio: [stdin, 'pipe', 'pipe'],
    });
  }
}

/** Waits for a process to end: its exit code, and all that it wrote. */
export async function ended(child: ChildProcess): Promise<{ code: number | null; out: string; err: string }> {
  let out = '';
  let err = '';
  child.stdout?.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { code, out, err };
}

function setEnvironment(values: Iterable<readonly [string, string | undefined]>): void {
  for (const [name, value] of values) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
