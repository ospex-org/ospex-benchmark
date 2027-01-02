import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { answersFolder, ASKING_FOLDER } from './agentsHome.js';
import { AnotherAsk, marketFileOf, takeLock, type AskLock } from './askLock.js';
import { askWhileLeft, authorOf, mend, numberToAsk, plannedNow, type AskWorld, type Plan, type RunWorld } from './askMain.js';
import { endEarlier, type AskedPlace } from './askMarket.js';
import { describeErrorWithStack, envValue, redactSecretsInJson } from './config.js';
import { capOf, countOf, standingCap, stopOf } from './dayCap.js';
import { dayFile, dayOf, whyNoSum } from './dayFile.js';
import { mostOfCalls } from './dayMost.js';
import { dayPurse, type Purse } from './dayPurse.js';
import { bytesAt } from './durableFile.js';
import { hasEntry } from './entry.js';
import { NotAsked } from './gameInput.js';
import { callsAtOnce, LabGate, NoPlace, Passage, type InLine, type Lab } from './labs.js';
import { callsLeft, callsNotMade, type MarketState } from './marketFile.js';
import { marketsToRead } from './marketsToRead.js';
import type { Call } from './modelCall.js';
import type { ModelEntrant } from './modelEntrants.js';
import { parsedJson } from './parsedJson.js';
import { PassFailures } from './passFailures.js';
import { GAME_ID, marketsOf, pickPath, type PickName } from './pickName.js';
import { hasStarted, type PlannedGame, type WholeBoard } from './plannedGame.js';
import { readPrompt, type PromptFile } from './promptFile.js';
import { sideSchema, type EntryOfGame } from './publicBoard.js';
import { runClock, type BoardClock } from './runClock.js';
import type { MarketKey } from './types.js';

/** What the pass gets from outside: what an ask gets, with the labs in the place of its one call, the file of how many calls each lab gets at once, and a pause that a signal ends. */
export interface PassWorld extends Omit<AskWorld, 'call' | 'pause'> {
  labs: readonly Lab[];
  callsAtOnce: string;
  pause: (ms: number, value?: undefined, options?: { signal: AbortSignal }) => Promise<void>;
}

/** A game that has not started, by one look at the board. */
interface OpenEntry {
  entry: EntryOfGame;
  planned: PlannedGame;
}

/** An entrant that can be asked, with its prompt. */
interface Askable {
  entrant: ModelEntrant;
  prompt: PromptFile;
}

/** The lock of an entrant and a game, and the markets that are at work under it. */
interface Pair {
  lock: AskLock;
  markets: Set<MarketKey>;
}

/** The lines that a step on one market wrote, those on files and the others. */
interface Lines {
  out: string[];
  err: string[];
}

/** A market that this run works on: its place, and what ends the work. */
interface Held {
  place: AskedPlace;
  givesBack: () => void;
}

const keptSideForm = z.object({ side: sideSchema });

const noCall: Call = () => Promise.reject(new Error('A step that makes no call wanted to make one.'));

const pairOf = ({ entrant, game }: PickName): string => `${entrant}.${game}`;
const nameOf = ({ entrant, game, market }: PickName): string => `game ${game}, ${market}, ${entrant}`;
const asLine = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
const whyOf = (error: unknown): string => (error instanceof NotAsked ? error.message : describeErrorWithStack(error));

/** The same list, of which the one at a place by this number is the first. */
const turned = <Each>(list: readonly Each[], number: number): Each[] => {
  const first = list.length === 0 ? 0 : number % list.length;
  return [...list.slice(first), ...list.slice(0, first)];
};

/**
 * One run of the pass, for one home folder whose pass lock it has. Each look at the board does what is owed without a
 * call, and then lets the asks go that are due. They go on between the looks.
 */
export class AskPass {
  readonly #gates: readonly LabGate[];
  readonly #pairs = new Map<string, Pair>();
  readonly #time: BoardClock;
  #purse: Purse;
  #said: PassFailures;
  #isCapReached: boolean | null = null;
  #lastTurn: Promise<unknown> = Promise.resolve();
  #atWork = 0;
  #rested: () => void = () => undefined;

  constructor(
    private readonly home: string,
    private readonly world: PassWorld,
  ) {
    this.#gates = world.labs.map((lab) => new LabGate(lab, home, { clock: () => this.#time.clock(), says: (line) => world.err(asLine(line)) }));
    this.#time = runClock(world);
    this.#purse = this.#newPurse();
    this.#said = this.#newSaid();
  }

  /** Whether an ask of this run is at work. */
  get isAtWork(): boolean {
    return this.#atWork > 0;
  }

  /** Ends once no ask of this run is at work. */
  rests(): Promise<void> {
    return this.isAtWork ? new Promise((resolve) => (this.#rested = resolve)) : Promise.resolve();
  }

  /** One look at the board: what is owed, and then what is due. It says whether it ran to its end. */
  async look(): Promise<boolean> {
    try {
      const startedAt = this.world.clock();
      const board = await this.#time.readBoard();
      this.#isCapReached = null;
      for (const gap of board.gaps) this.#lasts(gap);
      this.#endsWhatIsOwed(board, startedAt);
      this.#letsGo(board);
      return true;
    } catch (error) {
      this.#lasts(whyOf(error));
      return false;
    }
  }

  /** Ends what a look began to tell: what the cap of the day held since the last time, and what fails, which the next look then does not say again. */
  async tells(): Promise<void> {
    try {
      const before = this.#purse;
      this.#purse = this.#newPurse();
      await this.#inTurn(async () => undefined);
      await before.end();
    } catch (error) {
      this.#lasts(whyOf(error));
    }
    try {
      this.#said.keep();
    } catch (error) {
      this.world.err(asLine(`What is said once could not be kept, so the next look says it again: ${whyOf(error)}`));
    }
    this.#said = this.#newSaid();
  }

  /** Says what lasts from one look to the next, when it is new. What has the same key is the same. */
  #lasts(line: string, key = line): void {
    if (this.#said.note(redactSecretsInJson(asLine(key)))) this.world.err(asLine(line));
  }

  #newSaid(): PassFailures {
    return new PassFailures(join(this.home, ASKING_FOLDER));
  }

  #newPurse(): Purse {
    return dayPurse(this.home, { ...this.world, clock: () => this.#time.clock(), err: (line) => this.#lasts(line) });
  }

  /** Does one step on the sum of the day after the other, so that no ask of this run waits for the lock of another one. */
  #inTurn<Done>(step: () => Promise<Done>): Promise<Done> {
    const done = this.#lastTurn.then(step);
    this.#lastTurn = done.catch(() => undefined);
    return done;
  }

  #endsWhatIsOwed(board: WholeBoard, startedAt: number): void {
    const games = new Map(board.games.map((entry) => [entry.game.gameId, entry]));
    const { markets, areRead } = marketsToRead(this.home, (game) => games.has(game), startedAt);
    const open = markets.filter((market) => !this.#hasEnded(market, board, games.get(market.game) ?? null));
    if (board.gaps.length === 0) areRead(open);
  }

  /** Does what is owed for one market without a call, and says whether nothing of it is open any more. */
  #hasEnded(pick: PickName, board: WholeBoard, entry: EntryOfGame | null): boolean {
    if (this.#isWorkedOn(pick)) return false;
    try {
      const before = marketFileOf(this.home, answersFolder(this.home), pick).find();
      const isOpen = entry !== null && !hasStarted(entry.startsAt, this.#time.clock());
      if (!this.#isOwed(pick, before, { isOpen, isStarted: entry !== null && !isOpen })) return true;
      const held = this.#takes(pick);
      try {
        return this.#endsMarket(held.place, before, board, isOpen ? entry : null);
      } finally {
        held.givesBack();
      }
    } catch (error) {
      if (!(error instanceof AnotherAsk)) this.#lasts(`${nameOf(pick)}: ${whyOf(error)}`);
      return false;
    }
  }

  #isOwed(pick: PickName, state: MarketState | null, { isOpen, isStarted }: { isOpen: boolean; isStarted: boolean }): boolean {
    if (state === null || state.came !== null) return true;
    const { closed, calls, held } = state;
    if (closed === null) return (calls.length > 0 || held !== null) && (isStarted || callsNotMade(calls) === 0);
    return closed.how === 'pick' && isOpen && !this.#hasItsFiles(pick);
  }

  #hasItsFiles(pick: PickName): boolean {
    return hasEntry(this.home, pick) && existsSync(pickPath(answersFolder(this.home), pick));
  }

  #endsMarket(place: AskedPlace, before: MarketState | null, board: WholeBoard, open: EntryOfGame | null): boolean {
    const { game, file } = place;
    const lines: Lines = { out: [], err: [] };
    endEarlier(place, board.listed(game), this.#worldOf(noCall, this.#purse, lines));
    if (open !== null && file.read().closed?.how === 'pick' && !this.#hasItsFiles(place)) this.#mends(place, open);
    this.#tellsOf(place, before, lines);
    return file.read().came === null;
  }

  #mends(place: AskedPlace, entry: EntryOfGame): void {
    const lines: Lines = { out: [], err: [] };
    const world = this.#worldOf(noCall, this.#purse, lines);
    const planned = plannedNow(entry, world);
    if (this.#authorOf(this.#planOf(place), planned) === null) return;
    mend(this.home, place.entrant, planned, world);
    if (lines.out.length > 0) this.world.out(asLine(`${nameOf(place)}: what was not there of its pick is made again from its public record: ${lines.out.join('; ')}.`));
    for (const line of lines.err) this.#lasts(`${nameOf(place)}: ${line}`);
  }

  /** @throws {NotAsked} for an entrant that is none of the models'. */
  #planOf({ entrant: name, game }: PickName): Plan {
    const entrant = this.world.models.find((model) => model.entrant === name);
    if (entrant === undefined) throw new NotAsked(`${name} is no entrant whose picks a model decides.`);
    return { entrant, prompt: readPrompt(this.world.prompts, entrant.prompt), game, trial: false, show: false };
  }

  #letsGo(board: WholeBoard): void {
    const open = board.games.flatMap((entry) => this.#openEntry(entry));
    for (const gate of this.#gates) {
      const { lab } = gate;
      const most = callsAtOnce(this.world.callsAtOnce, lab);
      const key = envValue(lab.keyName);
      const askable = this.#askableOf(lab);
      if (typeof most === 'string') this.#lasts(most);
      if (key === undefined) this.#lasts(`${lab.keyName} is not set, and the lab whose key it holds is not called without it.`);
      if (typeof most === 'string' || key === undefined) gate.looks(0, []);
      else gate.looks(most, open.flatMap((game) => this.#dueIn(game, askable, { gate, key })));
    }
  }

  #openEntry(entry: EntryOfGame): OpenEntry[] {
    const { game: { gameId }, startsAt } = entry;
    if (hasStarted(startsAt, this.#time.clock())) return [];
    try {
      if (!GAME_ID.test(gameId)) throw new NotAsked('its number on the board is no number of a game, and no file is named by it.');
      return [{ entry, planned: plannedNow(entry, this.#quiet) }];
    } catch (error) {
      this.#lasts(`game ${gameId} is not asked: ${whyOf(error)}`);
      return [];
    }
  }

  #askableOf({ entrants }: Lab): Askable[] {
    return this.world.models
      .filter(({ entrant }) => entrants.includes(entrant))
      .flatMap((entrant) => {
        try {
          const prompt = readPrompt(this.world.prompts, entrant.prompt);
          if (!prompt.isDraft) return [{ entrant, prompt }];
          this.#lasts(`${entrant.entrant} is not asked: its prompt ${prompt.file} is a draft.`);
        } catch (error) {
          this.#lasts(`${entrant.entrant} is not asked: ${whyOf(error)}`);
        }
        return [];
      });
  }

  /** The asks that are due in one game at one lab. Its entrants take turns at being the first one, by the game's number and by market. */
  #dueIn({ entry, planned }: OpenEntry, askable: readonly Askable[], { gate, key }: { gate: LabGate; key: string }): InLine[] {
    const { gameId: game, league, startsAt: start } = planned;
    return marketsOf(league).flatMap((market, index) =>
      turned(askable, Number(game) + index).flatMap((asked) => {
        const plan: Plan = { ...asked, game, trial: false, show: false };
        const pick: PickName = { entrant: asked.entrant.entrant, game, market };
        const left = this.#callsDue(plan, pick, { entry, planned });
        return left === 0 ? [] : [{ start, callsLeft: left, goes: (place) => this.#works(this.#ask(new Passage(gate, place), plan, pick, key)) }];
      }),
    );
  }

  /** How many calls are left for a market that is due, and 0 for one that is not. */
  #callsDue(plan: Plan, pick: PickName, { entry, planned }: OpenEntry): number {
    if (this.#isWorkedOn(pick)) return 0;
    try {
      const state = marketFileOf(this.home, answersFolder(this.home), pick).read();
      const left = callsLeft(state);
      if (left === 0 || (state.held !== null && this.#isNoRoom())) return 0;
      const author = this.#authorOf(plan, planned);
      if (author === null) return 0;
      const { entrant, market } = pick;
      return typeof numberToAsk(entry.game, planned, market, { entrant, author, home: this.home }) === 'string' ? 0 : left;
    } catch (error) {
      this.#lasts(`${nameOf(pick)}: ${whyOf(error)}`);
      return 0;
    }
  }

  #authorOf(plan: Plan, planned: PlannedGame): string | null {
    try {
      return authorOf(plan, planned, this.#quiet);
    } catch (error) {
      if (!(error instanceof NotAsked)) throw error;
      this.#lasts(error.message, `${plan.entrant.entrant} has no address`);
      return null;
    }
  }

  /** Whether the cap of this day is reached, so that what it held waits on. Where that cannot be read, the purse is asked, and says why. */
  #isNoRoom(): boolean {
    this.#isCapReached ??= this.#readsTheCap();
    return this.#isCapReached;
  }

  #readsTheCap(): boolean {
    const { home, world: { models, prices, dayCap } } = this;
    try {
      const state = dayFile(home, dayOf(this.#time.clock()), mostOfCalls(home, models, prices).read).read();
      return stopOf(state, capOf(state, standingCap(dayCap))) !== null;
    } catch (error) {
      if (whyNoSum(home, error) === null) throw error;
      return false;
    }
  }

  #works(ask: Promise<void>): void {
    this.#atWork += 1;
    void ask.then(() => {
      this.#atWork -= 1;
      if (!this.isAtWork) this.#rested();
    });
  }

  /** Asks one market, whose ask has a place at its lab, with a read of the board of its own. What goes wrong with it is said, and ends nothing else. */
  async #ask(passage: Passage, plan: Plan, pick: PickName, key: string): Promise<void> {
    let held: Held | null = null;
    try {
      held = this.#takes(pick);
      const { place } = held;
      const { file } = place;
      const before = file.read();
      const lines: Lines = { out: [], err: [] };
      let payer = this.#purse;
      const pays: Pick<Purse, 'leave'> = {
        leave: (wanted) =>
          this.#inTurn(() => {
            payer = this.#purse;
            return payer.leave(wanted);
          }),
      };
      const purse: Purse = {
        leave: (wanted) => passage.leave(wanted, pays, file.read()),
        pays: (paid) => this.#inTurn(() => payer.pays(paid)),
        end: async () => undefined,
      };
      const world = this.#worldOf((body, with_) => passage.call(body, with_), purse, lines);
      try {
        await askWhileLeft(plan, place, await this.#time.read(pick.game), key, world);
      } catch (error) {
        if (!(error instanceof NoPlace)) this.#failed(pick, before, file.read(), error, lines);
      }
      this.#tellsOf(place, before, lines);
    } catch (error) {
      if (!(error instanceof AnotherAsk)) this.#lasts(`${nameOf(pick)}: ${whyOf(error)}`, whyOf(error));
    } finally {
      passage.ends();
      held?.givesBack();
    }
  }

  #failed(pick: PickName, before: MarketState, after: MarketState, error: unknown, lines: Lines): void {
    if (isNews(before, after)) lines.err.push(whyOf(error));
    else this.#lasts(`${nameOf(pick)}: ${whyOf(error)}`, whyOf(error));
  }

  /** Says in one line how a market ended, where something came of it, and once of an answer that waits. */
  #tellsOf(place: AskedPlace, before: MarketState | null, { err }: Lines): void {
    const after = place.file.read();
    const line = [`${nameOf(place)}: ${this.#endWords(place, after)}.`, ...err].join(' ');
    if (after.came !== null) this.#lasts(line, `${nameOf(place)}: waits`);
    else if (isNews(before, after)) this.world.out(asLine(line));
  }

  #endWords(pick: PickName, { calls, came, closed }: MarketState): string {
    const after = `after ${countOf(calls.length, 'call')}`;
    if (came !== null) return `its answer waits, ${after}`;
    if (closed === null) return `no pick yet, ${after}, and ${countOf(callsNotMade(calls), 'call')} left`;
    return closed.how === 'pick' ? `${this.#sideOf(pick)}, with ${hasEntry(this.home, pick) ? 'its' : 'no'} entry, ${after}` : `no pick, ${after}`;
  }

  #sideOf(pick: PickName): string {
    const answer = keptSideForm.safeParse(parsedJson(String(bytesAt(pickPath(answersFolder(this.home), pick)))));
    return answer.data?.side ?? 'a pick with no kept answer';
  }

  /** What a step gets that reads, makes no call and has nothing to say. */
  get #quiet(): RunWorld {
    return this.#worldOf(noCall, this.#purse, { out: [], err: [] });
  }

  #worldOf(call: Call, purse: Purse, lines: Lines): RunWorld {
    return {
      ...this.world,
      clock: () => this.#time.clock(),
      read: (game) => this.#time.read(game),
      call,
      purse,
      out: (line) => lines.out.push(line),
      err: (line) => lines.err.push(line),
    };
  }

  #isWorkedOn(pick: PickName): boolean {
    return this.#pairs.get(pairOf(pick))?.markets.has(pick.market) ?? false;
  }

  /**
   * Takes one market for this run, under the one lock of its entrant and its game.
   *
   * @throws {NotAsked} as `takeLock` does.
   */
  #takes(pick: PickName): Held {
    const { entrant, game, market } = pick;
    const name = pairOf(pick);
    const pair = this.#pairs.get(name) ?? { lock: takeLock(this.home, answersFolder(this.home), pick, this.world), markets: new Set() };
    this.#pairs.set(name, pair);
    pair.markets.add(market);
    return {
      place: { home: this.home, trial: false, entrant, game, market, file: pair.lock.fileOf(market) },
      givesBack: () => {
        pair.markets.delete(market);
        if (pair.markets.size > 0) return;
        this.#pairs.delete(name);
        pair.lock.release();
      },
    };
  }
}

/** Whether something came of a market between two readings of its file. */
const isNews = (before: MarketState | null, after: MarketState): boolean =>
  before === null || after.calls.length > before.calls.length || (before.came === null) !== (after.came === null) || (before.closed === null) !== (after.closed === null);
