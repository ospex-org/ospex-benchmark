import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setImmediate as aTurn } from 'node:timers/promises';
import type { ModelRequest } from '../ask.js';
import type { PassWorld } from '../askPass.js';
import { runAskPass } from '../askPassMain.js';
import { PROVIDER_KEY_VARS } from '../config.js';
import type { EntrantRow } from '../entrants.js';
import type { FileLock } from '../kernelGuard.js';
import { PROVIDER, type Call, type Came } from '../modelCall.js';
import { readPrices } from '../modelCost.js';
import { MODELS } from '../modelEntrants.js';
import { timeUp } from '../runClock.js';
import { argvOf, ask, CANADIENS, KEYS, marketsAsked, MODEL_ROWS, PISTONS, PLAIN, PROMPTS, provider, scored, SEARCH, type AskEnd, type Sent } from './askBench.js';
import { answerTo, Scene } from './askScene.js';
import { capturedBoard, ENDPOINTS, fetchGameAt, MINUTE, SECOND, type League, type ListedGame, type Listing, type PageAnswer } from './picksBench.js';

/** The lab that is called today, and a made-up second one. */
export const LAB = PROVIDER.host;
export const OTHER_LAB = 'lab.example';
export const OTHER_KEY = PROVIDER_KEY_VARS.find((name) => name !== PROVIDER.keyName) ?? assert.fail('there is one key alone');

const LEAGUES = ['nba', 'nhl'] as const;
/** The settings of the chain that the bench of the picks has, none of which the pass gets. */
const OF_THE_CHAIN = Object.fromEntries([...Object.keys(ENDPOINTS), 'OSPEX_TAKE_MAIN'].map((name) => [name, undefined]));
const PASS_LOCK = join('asking', 'pass.lock');
/** A draft of this repo for each entrant, and a made-up prompt that is none. */
const DRAFTS: Record<string, string> = { [SEARCH]: 'full-draft-3.txt', [PLAIN]: 'plain-draft-3.txt' };
const OWN_PROMPTS: Record<string, string> = { [SEARCH]: 'search-v1.txt', [PLAIN]: 'plain-v1.txt' };

/** How many turns of the event loop go by with no read of the board before a pass counts as waiting for time alone. */
const QUIET_TURNS = 20;

/** What comes back of a call, with the time that a refusal names, as its header has it. */
export type Back = Partial<Came>;

/** What a lab does with a call: how long it takes, and what then comes back, which is a good answer where `gives` is left out. */
export interface Answer {
  after: number;
  gives?: string | Back;
}

/** One call that a lab got. */
export interface Asked {
  lab: string;
  entrant: string;
  game: string;
  market: string;
  /** Its number among the calls for its entrant and market, from 1. */
  number: number;
  startsAt: number;
  /** When it ended, or null while it is out. */
  endsAt: number | null;
}

/** One run of the pass. Its code is null until it ends. */
export interface PassRun {
  code: number | null;
  isStopped: boolean;
}

interface Event {
  at: number;
  does: () => void;
  /** The run whose pause it ends, or null for the end of a call. */
  run: PassRun | null;
}

/** What a case has unless it says otherwise: the calls that each lab gets at once, the cap of a day in dollars, and a good answer after ten seconds. */
const CALLS_AT_ONCE = 4;
export const CAP = 200;
const A_CALL = 10 * SECOND;
export const GOOD: Answer = { after: A_CALL };

const teamsOf = ({ identity }: ListedGame): string => {
  const { away, home } = (identity as { value: { away: string; home: string } }).value;
  return `${away} at ${home}`;
};

/** The listing on the first page of a league, which has every captured game of it. */
const listingOf = ([first]: readonly PageAnswer[]): Listing => (first?.body as { value: Listing }).value;

const gamesOf = (league: League): ListedGame[] => capturedBoard()[league].flatMap(({ body }) => (body as { value: Listing }).value.games);

/** Each captured game's number by its teams, and the games of the league whose sides are asked by their moneyline. */
const GAME_BY_TEAMS = new Map(LEAGUES.flatMap(gamesOf).map((game) => [teamsOf(game), game.gameId]));
const MONEYLINE_GAMES = new Set(gamesOf('nhl').map(({ gameId }) => gameId));

/** Every captured game. */
export const EVERY_GAME: readonly string[] = [...GAME_BY_TEAMS.values()];

/** The most of these calls that were out at one time. */
export const mostAtOnce = (calls: readonly Asked[]): number =>
  Math.max(0, ...calls.map(({ startsAt }) => calls.filter((other) => other.startsAt <= startsAt && (other.endsAt ?? Infinity) > startsAt).length));

/**
 * One case of the pass: a board and two labs, and a time that goes on only when the case lets it. A run is started each
 * minute where none works, as the timer does. No call, pause or read of it takes any time but the case's own.
 */
export class PassScene {
  /** Every call that a lab got, in their order. */
  readonly asked: Asked[] = [];
  /** Every line that a run wrote, with its time. */
  readonly lines: { at: number; text: string }[] = [];
  /** What each lab does with a call. Null is a call that never ends by itself. */
  readonly does: Record<string, (asked: Asked) => Answer | null> = { [LAB]: () => GOOD, [OTHER_LAB]: () => GOOD };
  /** The entrants of each lab. */
  entrants: Record<string, readonly string[]> = { [LAB]: [SEARCH], [OTHER_LAB]: [PLAIN] };
  /** Whether the entrants have prompts that are drafts. */
  hasDrafts = false;
  /** How long a read of a page of the board takes that begins now, in milliseconds. */
  readTakes: () => number = () => 0;
  /** How many runs were started. */
  started = 0;
  /** What no case may ever see: two calls at once for one entrant and market, a third one, another lab's key, or a pause that outlives its run. */
  readonly faults: string[] = [];
  private readonly held = new Set<string>();
  private readonly running = new Set<PassRun>();
  private readonly ends = new Map<Asked, () => void>();
  private readonly world: ReturnType<typeof scored>;
  private readonly listings: Record<League, Listing>;
  private readonly games: Record<League, readonly ListedGame[]>;
  private events: Event[] = [];
  private reads = 0;
  private crash: { error: unknown } | null = null;

  private constructor(readonly scene: Scene) {
    this.world = withOwnPrompts(scored(scene.bench));
    const { nba, nhl } = scene.bench.board;
    this.listings = { nba: listingOf(nba), nhl: listingOf(nhl) };
    this.games = { nba: [...this.listings.nba.games], nhl: [...this.listings.nhl.games] };
    this.allows({ [LAB]: CALLS_AT_ONCE, [OTHER_LAB]: CALLS_AT_ONCE });
    this.caps(CAP);
  }

  /** Runs a case. Its environment has the settings of the pass and a made-up key for each lab, and what `environment` changes of that. */
  static async use(body: (pass: PassScene) => Promise<void>, environment: Record<string, string | undefined> = {}): Promise<void> {
    await Scene.use(async (scene) => {
      const keys = Object.fromEntries([PROVIDER.keyName, OTHER_KEY].map((name) => [name, KEYS[name]]));
      scene.bench.environment = { ...OF_THE_CHAIN, ...keys, ...environment };
      scene.passes(MINUTE);
      const pass = new PassScene(scene);
      const { fetch } = globalThis;
      globalThis.fetch = pass.counting(fetch);
      try {
        await scene.bench.within(() => body(pass));
      } finally {
        globalThis.fetch = fetch;
        pass.stops();
      }
      assert.deepEqual(pass.faults, []);
    });
  }

  get now(): number {
    return this.scene.now;
  }

  /** The number of the block that the board has now. */
  get block(): number {
    return Number(this.listings.nba.block.number);
  }

  /** The names of the locks that are held now. */
  get locks(): string[] {
    return [...this.held].map((path) => basename(path)).sort();
  }

  /** Whether a run works now. */
  get isRunning(): boolean {
    return this.running.size > 0;
  }

  /** Writes how many calls each lab gets at once. */
  allows(atOnce: Record<string, number>): void {
    writeFileSync(this.path('calls-at-once.json'), JSON.stringify(atOnce));
  }

  /** Writes the cap of a day, in dollars. */
  caps(usd: number): void {
    writeFileSync(this.path('day-cap.json'), JSON.stringify({ usd }));
  }

  /** Changes an entrant's row in the list of entrants from one that counts at every block, or takes it away. A second row may stand beside it. */
  hasRow(entrant: string, row: Partial<EntrantRow> | null, second: Partial<EntrantRow> | null = null): void {
    const changes = [row, second].filter((change) => change !== null);
    const rows = MODEL_ROWS.flatMap((each) => (each.entrant !== entrant ? [each] : changes.map((change) => ({ ...each, ...change }))));
    writeFileSync(this.world.entrants, JSON.stringify(rows));
  }

  /** Has the board list these games alone, each with its numbers fetched now. */
  lists(...games: readonly string[]): void {
    for (const league of LEAGUES) {
      const listed = this.games[league].filter(({ gameId }) => games.includes(gameId));
      for (const game of listed) fetchGameAt(game, this.now);
      this.listings[league].games = listed;
    }
  }

  /** Has a game start at this time from now. */
  startsIn(game: string, ms: number): void {
    Object.assign(this.scene.listed(game), { start: String((this.now + ms) / SECOND) });
  }

  /** One run of the command `ask` for the searching entrant, as a person starts it with no flag. Its calls take no time, and no lab of the pass gets them. */
  asksByHand(game: string): Promise<AskEnd> {
    const call: Call = (text, key) => provider(answerTo(game, marketsAsked({ text, key, body: JSON.parse(text) as ModelRequest }))).call(text, key);
    return ask(this.scene.bench, argvOf(game, SEARCH), { ...this.world, clock: () => this.scene.bench.clock(), count: timeUp, call });
  }

  /** Starts a run now, whether or not another one works. The timer gives it no argument. */
  start(argv: readonly string[] = []): PassRun {
    const run: PassRun = { code: null, isStopped: false };
    this.started += 1;
    this.running.add(run);
    void this.ending(run, argv);
    return run;
  }

  /** Lets time pass: each call and each pause ends at its own time, and what follows from it is done before the next. */
  async passes(ms: number): Promise<void> {
    const end = this.now + ms;
    await this.isQuiet();
    for (let next = this.nextBy(end); next !== undefined; next = this.nextBy(end)) {
      this.events = this.events.filter((event) => event !== next);
      this.goesTo(next.at);
      next.does();
      await this.isQuiet();
    }
    this.goesTo(end);
  }

  /** Lets minutes pass. At the start of each one a run is started, unless one works. */
  async minutes(count: number): Promise<void> {
    for (let minute = 0; minute < count; minute += 1) {
      if (!this.isRunning) this.start();
      await this.passes(MINUTE);
    }
  }

  /** Has a call that is out end now with a good answer. */
  async answers(asked: Asked): Promise<void> {
    (this.ends.get(asked) ?? assert.fail('that call is not out'))();
    await this.isQuiet();
  }

  /** Ends every run as the end of its process does: what it waits for never comes, and its locks are given back. */
  stops(): void {
    for (const run of this.running) run.isStopped = true;
    for (const asked of this.asked) asked.endsAt ??= this.now;
    this.events = [];
    this.running.clear();
    this.ends.clear();
    this.held.clear();
    this.crash = null;
  }

  /** Takes the lock of an entrant and a game, as an ask by hand does, and gives back what lets it go. */
  holds(entrant: string, game: string): () => void {
    return this.locksAt(join('answers', 'locks', `${entrant}.${game}.lock`));
  }

  /** Takes the lock of the day's sum, as another run does that has a call to count, and gives back what lets it go. */
  holdsTheSum(): () => void {
    return this.locksAt('days');
  }

  /** The calls that a lab got. */
  callsTo(lab: string): Asked[] {
    return this.asked.filter((asked) => asked.lab === lab);
  }

  /** The names of the entries that are kept, without their ending. */
  entries(): string[] {
    return Object.keys(this.scene.bench.entries()).map((name) => basename(name, '.entry'));
  }

  /** The lines that match, in their order. */
  said(words: RegExp): string[] {
    return this.lines.map(({ text }) => text).filter((text) => words.test(text));
  }

  /** Every file under the home folder by its path, with its text and the time of its last change. */
  files(): Record<string, string> {
    const { home } = this.scene.bench;
    const paths = readdirSync(home, { recursive: true }).map((path) => join(home, String(path)));
    return Object.fromEntries(paths.filter((path) => statSync(path).isFile()).map((path) => [path, `${statSync(path).mtimeMs} ${readFileSync(path, 'utf8')}`]));
  }

  /** The file in which the pass keeps what it knows of a lab. */
  fileOfLab(lab: string): string {
    return this.fileOfPass(`${lab}.json`);
  }

  /** The file in which the pass keeps the time up to which it read the files of the markets. */
  get fileOfReads(): string {
    return this.fileOfPass('markets-read.json');
  }

  private locksAt(name: string): () => void {
    const path = join(this.scene.bench.home, name);
    this.held.add(path);
    return () => this.held.delete(path);
  }

  private fileOfPass(name: string): string {
    const path = join(this.scene.bench.home, dirname(PASS_LOCK), name);
    mkdirSync(dirname(path), { recursive: true });
    return path;
  }

  private path(name: string): string {
    return join(this.scene.bench.root, name);
  }

  private nextBy(end: number): Event | undefined {
    return this.events.filter(({ at }) => at <= end).sort((one, other) => one.at - other.at)[0];
  }

  private goesTo(time: number): void {
    if (time > this.now) this.scene.passes(time - this.now);
  }

  private later(ms: number, does: () => void, run: PassRun | null = null): Event {
    const event = { at: this.now + Math.ceil(ms / SECOND) * SECOND, does, run };
    this.events.push(event);
    return event;
  }

  private pausing(run: PassRun): PassWorld['pause'] {
    return (ms, _, options) =>
      new Promise((resolve, reject) => {
        const event = this.later(ms, resolve, run);
        options?.signal.addEventListener('abort', () => {
          this.events = this.events.filter((each) => each !== event);
          reject(new Error('the pause was ended'));
        });
      });
  }

  private async isQuiet(): Promise<void> {
    for (let turns = 0; turns < QUIET_TURNS; turns += 1) {
      await aTurn();
      if (this.reads > 0) turns = 0;
    }
    if (this.crash !== null) throw this.crash.error;
  }

  private counting(get: typeof fetch): typeof fetch {
    return async (...request) => {
      const ms = this.readTakes();
      if (ms > 0) await new Promise<void>((resolve) => this.later(ms, resolve));
      this.reads += 1;
      try {
        const response = await get(...request);
        return new Response(await response.text(), { status: response.status, headers: response.headers });
      } finally {
        this.reads -= 1;
      }
    };
  }

  private async ending(run: PassRun, argv: readonly string[]): Promise<void> {
    const mine = new Set<string>();
    try {
      run.code = await runAskPass(argv, this.worldOf(run, mine));
    } catch (error) {
      if (!run.isStopped) this.crash = { error };
    }
    if (run.isStopped) return;
    if (this.events.some((event) => event.run === run)) this.faults.push('a pause outlives its run');
    for (const path of mine) this.held.delete(path);
    this.running.delete(run);
  }

  private worldOf(run: PassRun, mine: Set<string>): PassWorld {
    const says = (text: string): void => {
      if (!run.isStopped) this.lines.push({ at: this.now, text });
    };
    const lock = (path: string): FileLock => {
      if (this.held.has(path)) return 'busy';
      this.held.add(path);
      mine.add(path);
      return {
        release: () => {
          mine.delete(path);
          if (!run.isStopped) this.held.delete(path);
        },
      };
    };
    return {
      ...this.world,
      ...this.prompted,
      out: says,
      err: says,
      tell: async (lines) => lines.forEach(says),
      clock: () => this.scene.bench.clock(),
      count: timeUp,
      prices: readPrices(),
      dayCap: this.path('day-cap.json'),
      callsAtOnce: this.path('calls-at-once.json'),
      lock,
      pause: this.pausing(run),
      labs: [
        { host: LAB, keyName: PROVIDER.keyName, entrants: this.entrants[LAB] ?? [], call: this.callOf(LAB) },
        { host: OTHER_LAB, keyName: OTHER_KEY, entrants: this.entrants[OTHER_LAB] ?? [], call: this.callOf(OTHER_LAB) },
      ],
    };
  }

  private callOf(lab: string): Call {
    return async (text, key) => {
      const asked = this.noted(lab, { text, key, body: JSON.parse(text) as ModelRequest });
      const answer = this.does[lab]?.(asked);
      const good = answerTo(MONEYLINE_GAMES.has(asked.game) ? CANADIENS : PISTONS, [asked.market]);
      const came = await provider(answer?.gives ?? good).call(text, key);
      return new Promise<Came>((resolve) => {
        const ends = (): void => {
          asked.endsAt = this.now;
          this.ends.delete(asked);
          resolve(came);
        };
        this.ends.set(asked, ends);
        if (answer) this.later(answer.after, ends);
      });
    };
  }

  /** The entrants with the prompts that a run has now, and the folder of these. */
  private get prompted(): Pick<PassWorld, 'models' | 'prompts'> {
    return this.hasDrafts ? { models: withPrompts(MODELS, DRAFTS), prompts: PROMPTS } : this.world;
  }

  private entrantOf(prompt: string | undefined): string {
    const { models, prompts } = this.prompted;
    return models.find((model) => readFileSync(join(prompts, model.prompt), 'utf8') === prompt)?.entrant ?? assert.fail('the prompt of a call is no entrant\'s');
  }

  private noted(lab: string, request: Sent): Asked {
    const [message] = request.body.messages;
    const { away, home } = JSON.parse(message?.content.at(-1)?.text ?? '{}') as { away: string; home: string };
    const game = GAME_BY_TEAMS.get(`${away} at ${home}`) ?? assert.fail(`${away} at ${home} is no captured game`);
    const entrant = this.entrantOf(message?.content[0]?.text);
    const [market = ''] = marketsAsked(request);
    const before = this.asked.filter((each) => each.entrant === entrant && each.game === game && each.market === market);
    const asked: Asked = { lab, entrant, game, market, number: before.length + 1, startsAt: this.now, endsAt: null };
    const what = `${entrant}, game ${game}, ${market}`;
    if (before.some(({ endsAt }) => endsAt === null)) this.faults.push(`two calls are out for ${what}`);
    if (before.length > 1) this.faults.push(`a third call for ${what}`);
    if (request.key !== KEYS[lab === LAB ? PROVIDER.keyName : OTHER_KEY]) this.faults.push(`another key than its own went to ${lab}`);
    this.asked.push(asked);
    return asked;
  }
}

/** The same with a made-up prompt of its own for each entrant, by which a call tells whose it is. */
function withOwnPrompts(world: ReturnType<typeof scored>): ReturnType<typeof scored> {
  const models = withPrompts(world.models, OWN_PROMPTS);
  for (const { entrant, prompt } of models) writeFileSync(join(world.prompts, prompt), `A made-up prompt for ${entrant}.\n`);
  return { ...world, models };
}

const withPrompts = (models: PassWorld['models'], prompts: Record<string, string>): PassWorld['models'] =>
  models.map((model) => ({ ...model, prompt: prompts[model.entrant] ?? assert.fail(`${model.entrant} has no prompt`) }));
