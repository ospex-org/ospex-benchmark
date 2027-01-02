import { statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { agentsHome, answersFolder, askFolder, HOME_NOT_THERE } from './agentsHome.js';
import type { Ask } from './ask.js';
import { mendStopped } from './askKeep.js';
import { takeLock, type AskLock } from './askLock.js';
import { askMarket, endEarlier, endUncounted, tellPicks, type AskedPlace, type MarketEnd, type MarketWorld } from './askMarket.js';
import { describeErrorWithStack, envValue, redactSecretsInJson } from './config.js';
import { printError, printErrorsWhole, printLine } from './console.js';
import { DAY_CAP_FILE } from './dayCap.js';
import { dayPurse, type PurseWorld } from './dayPurse.js';
import { ENTRANTS_FILE, readEntrants, rowsAt } from './entrants.js';
import { boardMisfit, hasEntry, NO_AUTHOR } from './entry.js';
import { checkTeams, gameInput, NotAsked } from './gameInput.js';
import { kernelLock } from './kernelGuard.js';
import { callsLeft } from './marketFile.js';
import { marketNumber, type MarketNumber } from './marketNumber.js';
import { callProvider, PROVIDER } from './modelCall.js';
import { readPrices } from './modelCost.js';
import { MODELS, type ModelEntrant } from './modelEntrants.js';
import { GAME_ID, marketsOf, pickPath } from './pickName.js';
import { plannedGame, readListed, type Listed, type PlannedGame } from './plannedGame.js';
import { readPrompt, type PromptFile } from './promptFile.js';
import { marketSchema, type BoardGame } from './publicBoard.js';
import { runClock, timeUp, type RunClock } from './runClock.js';
import type { MarketKey } from './types.js';

/** What an ask gets from outside, beside what one market does but the run's own reads and its purse: what that purse gets, and the folder of the prompts. */
export interface AskWorld extends Omit<MarketWorld, keyof RunClock | 'purse'>, PurseWorld {
  prompts: string;
  /** The file of the list of entrants. */
  entrants: string;
}

/** The same with the clock of a run that has started, its reads of the board, and its purse. */
export type RunWorld = AskWorld & MarketWorld;

export const PROMPTS = fileURLToPath(new URL('../prompts/', import.meta.url));
const USAGE = 'usage: yarn -s ask --game <id> --entrant <entrant> [--trial] [--show]';
const DONE = 0;
const NOT_DONE = 1;

interface Arguments {
  game: string;
  entrant: ModelEntrant;
  trial: boolean;
  show: boolean;
}

/** What is asked for, with the prompt read. A plan of this command is always a trial. One that is none comes from the pass alone, and its answers are kept as picks. */
export interface Plan extends Arguments {
  prompt: PromptFile;
}

/** How a market ended for which a step threw. This run then does no more for it. */
const FAILED: MarketEnd = { isKept: false };

/**
 * One run that a person starts for one entrant and one game, each of whose markets is asked by itself. It is a trial, with
 * `--trial` or without. With `--show` it prints what would be sent, and writes nothing. Without it the model is asked, and
 * what it answered is kept with the trials. Its exit code is 0 when that was shown, or when each market that was asked got
 * its answer kept.
 */
export async function runAsk(argv: readonly string[], world: AskWorld): Promise<number> {
  try {
    const plan = planOf(readArguments(argv, world.models), world);
    return plan.show ? await show(plan, world) : await askAndKeep(plan, world);
  } catch (error) {
    if (!(error instanceof NotAsked)) throw error;
    world.err(error.message);
    return NOT_DONE;
  }
}

async function show(plan: Plan, world: AskWorld): Promise<number> {
  const { entrant, prompt, trial, game } = plan;
  const { model, effort, mostOutput, search } = entrant;
  const home = trial ? null : homeFolder();
  const listed = await readListed(game);
  const planned = plannedNow(listed, world);
  const asks = marketsOf(planned.league).flatMap((market) => makeAsk(plan, market, listed, { home, author: null }, world) ?? []);
  if (asks.length === 0) throw new NotAsked(noneLeft(game));
  world.out(`prompt ${prompt.file}, version ${prompt.version}, SHA-256 ${prompt.sha256}`);
  world.out(`model ${model}, effort ${effort}, at most ${mostOutput} tokens out, search ${search.on ? `on, at most ${search.most} times` : 'off'}`);
  for (const { input } of asks) world.out(input);
  return DONE;
}

const noneLeft = (game: string): string => `No market of game ${game} is left to ask.`;

/** Asks the model under the lock of its entrant and game. However that goes, the operator is then told what the cap of a day held. */
async function askAndKeep(plan: Plan, outside: AskWorld): Promise<number> {
  const key = envValue(PROVIDER.keyName);
  if (key === undefined) throw new NotAsked(`${PROVIDER.keyName} is not set, and no model is asked without it. With --show ask prints what would be sent.`);
  const home = homeFolder();
  const timed = { ...outside, ...runClock(outside) };
  const world: RunWorld = { ...timed, purse: dayPurse(home, timed) };
  const { trial, game, entrant: { entrant } } = plan;
  const lock = takeLock(home, askFolder(home, trial), { entrant, game }, world);
  try {
    return await askMarkets(plan, { home, key, lock }, world);
  } finally {
    await orSaid(async () => {
      await world.purse.end();
      return null;
    }, world);
  }
}

/** What a run has before it asks: the home folder, the provider's key, and the lock of its entrant and game. */
interface Held {
  home: string;
  key: string;
  lock: AskLock;
}

/**
 * Asks one market after the other. First it ends what an earlier run left open, and a market that is closed is not asked.
 * What goes wrong with one market is said, and the other one is asked all the same.
 */
async function askMarkets(plan: Plan, { home, key, lock }: Held, world: RunWorld): Promise<number> {
  const { trial, game, entrant: { entrant } } = plan;
  const placeOf = (market: MarketKey): AskedPlace => ({ home, trial, entrant, game, market, file: lock.fileOf(market) });
  const ends = new Map<MarketKey, MarketEnd>();
  const endBy = async (market: MarketKey, step: () => Promise<MarketEnd | null>): Promise<void> => {
    const end = await orSaid(step, world);
    if (end !== null) ends.set(market, end);
  };

  const listed = await world.read(game);
  for (const market of marketSchema.options) await endBy(market, async () => endEarlier(placeOf(market), listed, world));
  const planned = plannedNow(listed, world);
  authorOf(plan, planned, world);
  if (!trial) mend(home, entrant, planned, world);
  let next: Listed | null = listed;
  for (const market of marketsOf(planned.league)) {
    if (ends.get(market) === FAILED) continue;
    const place = placeOf(market);
    await endBy(market, async () => {
      if (callsLeft(place.file.read()) === 0) return null;
      const read: Listed = next ?? (await world.read(game));
      next = null;
      return askWhileLeft(plan, place, read, key, world);
    });
  }
  if (ends.size === 0) throw new NotAsked(noneLeft(game));
  return [...ends.values()].every(({ isKept }) => isKept) ? DONE : NOT_DONE;
}

/** Asks one market, and once more at the number that then stands where the answer's own did not. Null when it is not asked at all. */
export async function askWhileLeft(plan: Plan, place: AskedPlace, listed: Listed, key: string, world: RunWorld): Promise<MarketEnd | null> {
  const { home, market } = place;
  const uncounted = endUncounted(place, world);
  if (callsLeft(place.file.read()) === 0) return uncounted;
  const author = authorOf(plan, plannedNow(listed, world), world);
  const ask = makeAsk(plan, market, listed, { home: plan.trial ? null : home, author }, world);
  if (ask === null) return null;
  const { end, anew } = await askMarket(ask, place, key, world);
  return anew === null ? end : ((await askWhileLeft(plan, place, anew, key, world)) ?? end);
}

/** How a market ended by a step of a run, and what went wrong in it as a line. */
async function orSaid(step: () => Promise<MarketEnd | null>, world: AskWorld): Promise<MarketEnd | null> {
  try {
    return await step();
  } catch (error) {
    world.err(error instanceof NotAsked ? error.message : describeErrorWithStack(error));
    return FAILED;
  }
}

function readArguments(argv: readonly string[], models: readonly ModelEntrant[]): Arguments {
  const { game, entrant: name, trial, show } = readFlags(argv);
  const entrant = models.find((model) => model.entrant === name);
  if (entrant === undefined) throw new NotAsked(`--entrant must be one of: ${models.map((model) => model.entrant).join(', ')}.`);
  if (!GAME_ID.test(game)) throw new NotAsked("--game must be a game's number: digits with no leading zero.");
  return { game, entrant, trial, show };
}

function readFlags(argv: readonly string[]): { game: string; entrant: string; trial: boolean; show: boolean } {
  const named = { type: 'string', multiple: true } as const;
  const flag = { type: 'boolean', default: false } as const;
  try {
    const { values } = parseArgs({ args: [...argv], options: { game: named, entrant: named, trial: flag, show: flag }, strict: true });
    const [game, ...otherGames] = values.game ?? [];
    const [entrant, ...otherEntrants] = values.entrant ?? [];
    if (game !== undefined && entrant !== undefined && otherGames.length + otherEntrants.length === 0) {
      return { game, entrant, trial: values.trial, show: values.show };
    }
  } catch {
    throw new NotAsked(USAGE);
  }
  throw new NotAsked(USAGE);
}

function planOf(args: Arguments, { prompts }: AskWorld): Plan {
  const prompt = readPrompt(prompts, args.entrant.prompt);
  return { ...args, prompt, trial: true };
}

/** @throws {NotAsked} when the board was not read, or gives the game in another form, as started, or with a team that is not sent to a model. */
export function plannedNow(listed: Listed, { clock }: AskWorld): PlannedGame {
  const planned = typeof listed === 'string' ? listed : plannedGame(listed.game, listed.block, clock());
  if (typeof planned === 'string') throw new NotAsked(planned);
  checkTeams(planned);
  return planned;
}

/** The ask of one market at one read of the board, or null when the market is not asked. Then a line says why. */
function makeAsk({ entrant, prompt, trial }: Plan, market: MarketKey, listed: Listed, { home, author }: { home: string | null; author: string | null }, world: AskWorld): Ask | null {
  const planned = plannedNow(listed, world);
  if (typeof listed === 'string') return null;
  const { game, block } = listed;
  const at = world.clock();
  const number = numberToAsk(game, planned, market, { entrant: entrant.entrant, author, home });
  if (typeof number === 'string') {
    world.err(`The ${market} is not asked: ${number}.`);
    return null;
  }
  const asked = [{ market, number }] as const;
  const { gameId, league, away, home: homeTeam, startsAt: start } = planned;
  return { entrant, author, game: gameId, league, away, home: homeTeam, start, block, asked, prompt, input: gameInput(planned, asked), at, trial };
}

/** Makes what an ask that was stopped left out, and says so. */
export function mend(home: string, entrant: string, { gameId, startsAt }: PlannedGame, world: AskWorld): void {
  const { kept, notUsed } = mendStopped(home, entrant, gameId, startsAt, world.clock);
  for (const picks of kept) tellPicks(home, picks, world);
  for (const name of notUsed) world.err(`The public record ${name} is not used: its bytes are not those that its name says, or are no public record.`);
}

/** The address of the entrant's row that counts at the block of the read, or null for a trial, which needs none. */
export function authorOf({ entrant: { entrant }, trial }: Plan, { block }: PlannedGame, world: AskWorld): string | null {
  if (trial) return null;
  const rows = readEntrants(world.entrants);
  if (typeof rows === 'string') throw new NotAsked(rows);
  const row = rowsAt(rows, block).find((each) => each.entrant === entrant);
  if (row === undefined) throw new NotAsked(`${entrant} is not in the list of entrants at block ${block}, and an entry needs its address.`);
  return row.address;
}

function homeFolder(): string {
  const home = agentsHome();
  if (home === null) throw new NotAsked(HOME_NOT_THERE);
  return home;
}

/** The market's number, or why the market is not asked: the number is not whole, is too old or fits no entry, or the market has a kept answer or an entry under `home`. */
export function numberToAsk(
  game: BoardGame,
  planned: PlannedGame,
  market: MarketKey,
  { entrant, author, home }: { entrant: string; author: string | null; home: string | null },
): MarketNumber | string {
  const number = marketNumber(game, market, planned.now);
  const pick = { entrant, game: game.gameId, market };
  if ('why' in number) return number.why;
  const misfit = boardMisfit(author ?? NO_AUTHOR, { planned, market, number });
  if (misfit !== null) return `no entry can hold what the board says of it (${misfit})`;
  if (home !== null && isThere(pickPath(answersFolder(home), pick))) return 'it has a kept answer';
  if (home !== null && hasEntry(home, pick)) return 'it has an entry';
  return number;
}

const isThere = (path: string): boolean => statSync(path, { throwIfNoEntry: false }) !== undefined;

export const out = (line: string): void => printLine(redactSecretsInJson(line));
export const err = (line: string): void => printError(redactSecretsInJson(line));
export const tell = (lines: readonly string[]): Promise<void> => printErrorsWhole(lines.map(redactSecretsInJson));

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runAsk(process.argv.slice(2), { out, err, tell, clock: Date.now, count: timeUp, models: MODELS, prompts: PROMPTS, prices: readPrices(), call: callProvider, lock: kernelLock, pause, dayCap: DAY_CAP_FILE, entrants: ENTRANTS_FILE }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      err(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
