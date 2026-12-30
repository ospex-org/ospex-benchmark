import { statSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { agentsHome, answersFolder, askFolder, HOME_NOT_THERE } from './agentsHome.js';
import type { Ask } from './ask.js';
import { keepAsk, mendStopped, type KeptFiles, type KeptPicks } from './askKeep.js';
import { takeLock } from './askLock.js';
import { askTwice, type Tried, type TryWorld } from './askTries.js';
import { describeErrorWithStack, envValue, redactSecretsInJson } from './config.js';
import { printError, printLine } from './console.js';
import { ENTRANTS_FILE, readEntrants, rowsAt } from './entrants.js';
import { boardMisfit, hasEntry, NO_AUTHOR } from './entry.js';
import { checkTeams, gameInput, NotAsked, type AskedMarket } from './gameInput.js';
import { kernelLock, type FileLock } from './kernelGuard.js';
import { marketNumber, type MarketNumber } from './marketNumber.js';
import { callProvider, PROVIDER } from './modelCall.js';
import { readPrices } from './modelCost.js';
import { MODELS, type ModelEntrant } from './modelEntrants.js';
import { GAME_ID, marketsOf, pickPath } from './pickName.js';
import { plannedGame, readListed, type PlannedGame } from './plannedGame.js';
import { readPrompt, type PromptFile } from './promptFile.js';
import type { BoardGame } from './publicBoard.js';
import type { MarketKey } from './types.js';

/**
 * What an ask gets from outside, beside what a try does: its two outputs, its lock on a file, the models' entrants
 * and the folder of the prompts.
 */
export interface AskWorld extends TryWorld {
  out: (line: string) => void;
  err: (line: string) => void;
  lock: (path: string) => FileLock;
  models: readonly ModelEntrant[];
  prompts: string;
  /** The file of the list of entrants. */
  entrants: string;
}

const PROMPTS = fileURLToPath(new URL('../prompts/', import.meta.url));
const USAGE = 'usage: yarn -s ask --game <id> --entrant <entrant> [--trial] [--show]';
const DONE = 0;
const NOT_DONE = 1;

interface Arguments {
  game: string;
  entrant: ModelEntrant;
  trial: boolean;
  show: boolean;
}

/** What is asked for, with the prompt read. With a draft of a prompt it is a trial. */
interface Plan extends Arguments {
  prompt: PromptFile;
}

/**
 * One ask. With `--show` it prints what would be sent, and writes nothing. Without it the model is asked, and what it
 * answered is kept. Its exit code is 0 when that was shown, or when each market that was asked got its kept answer, and
 * its entry unless it is a trial.
 */
export async function runAsk(argv: readonly string[], world: AskWorld): Promise<number> {
  try {
    const plan = planOf(readArguments(argv, world.models), world);
    return plan.show ? show(await makeAsk(plan, world), world) : await askAndKeep(plan, world);
  } catch (error) {
    if (!(error instanceof NotAsked)) throw error;
    world.err(error.message);
    return NOT_DONE;
  }
}

function show({ entrant, prompt, input }: Ask, world: AskWorld): number {
  const { model, effort, mostOutput, search } = entrant;
  world.out(`prompt ${prompt.file}, version ${prompt.version}, SHA-256 ${prompt.sha256}`);
  world.out(`model ${model}, effort ${effort}, at most ${mostOutput} tokens out, search ${search.on ? `on, at most ${search.most} times` : 'off'}`);
  world.out(input);
  return DONE;
}

/** Asks the model under the lock of its entrant and game, and keeps what came before it says so. */
async function askAndKeep(plan: Plan, world: AskWorld): Promise<number> {
  const key = envValue(PROVIDER.keyName);
  if (key === undefined) throw new NotAsked(`${PROVIDER.keyName} is not set, and no model is asked without it. With --show ask prints what would be sent.`);
  const home = homeFolder();
  const lock = takeLock(home, askFolder(home, plan.trial), { entrant: plan.entrant.entrant, game: plan.game }, world);
  try {
    const ask = await makeAsk(plan, world);
    const tried = await askTwice(ask, key, world);
    const kept = keepAsk(home, ask, { ...tried, stoppedBefore: lock.stoppedBefore }, { clock: world.clock, recorded: lock.told });
    tell(home, tried, kept, world);
    return kept.answers.length === ask.asked.length && kept.noEntry === null ? DONE : NOT_DONE;
  } catch (error) {
    if (error instanceof NotAsked) lock.notAsked();
    throw error;
  }
}

function tell(home: string, { tries, notAgain }: Tried, kept: KeptFiles, world: AskWorld): void {
  const { out, err } = world;
  if (kept.public !== null) out(`public record: ${relative(home, kept.public)}`);
  out(`record: ${relative(home, kept.record)}`);
  tellPicks(home, kept, world);
  if (kept.noPublic !== null) err(`No pick is kept. ${kept.noPublic}`);
  for (const [index, { turn, checked, noCost }] of tries.entries()) {
    if (turn.why !== null) err(`Try ${index + 1} gave no answer: ${turn.why}.`);
    for (const fault of checked?.faults ?? []) err(`The answer of try ${index + 1} is not used: ${fault}.`);
    if (noCost !== null) err(`The cost of try ${index + 1} is not known: ${noCost}.`);
  }
  if (notAgain !== null) err(`There was no other try: ${notAgain.words}`);
  for (const market of kept.answeredBefore) err(`The ${market} got a kept answer from another ask, which stays.`);
}

function tellPicks(home: string, { entries, answers, noEntry }: KeptPicks, { out, err }: AskWorld): void {
  for (const { market, file } of entries) out(`${market}: entry, ${relative(home, file)}`);
  for (const { market, side, file } of answers) out(`${market}: ${side}, ${relative(home, file)}`);
  if (noEntry !== null) err(`No ${entries.length === 0 ? '' : 'other '}entry was written: ${noEntry}`);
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
  return { ...args, prompt, trial: args.trial || prompt.isDraft };
}

/** Reads the game and makes its ask. One that will be sent and is no trial first gets what an ask that was stopped left out. */
async function makeAsk({ entrant, prompt, trial, show: isShown, game: id }: Plan, world: AskWorld): Promise<Ask> {
  const home = trial ? null : homeFolder();
  const read = await readListed(id);
  if (typeof read === 'string') throw new NotAsked(read);
  const { game, block } = read;
  const at = world.clock();
  const planned = plannedGame(game, block, at);
  if (typeof planned === 'string') throw new NotAsked(planned);
  checkTeams(planned);
  const author = home === null || isShown ? null : authorOf(entrant.entrant, planned, world);
  if (home !== null && !isShown) mend(home, entrant.entrant, planned, world);
  const asked = marketsToAsk(game, planned, { entrant: entrant.entrant, author, home }, world.err);
  const { gameId, league, away, home: homeTeam, startsAt: start } = planned;
  return { entrant, author, game: gameId, league, away, home: homeTeam, start, block, asked, prompt, input: gameInput(planned, asked), at, trial };
}

/** Makes what an ask that was stopped left out, and says so. */
function mend(home: string, entrant: string, { gameId, startsAt }: PlannedGame, world: AskWorld): void {
  const { kept, notUsed } = mendStopped(home, entrant, gameId, startsAt, world.clock);
  for (const picks of kept) tellPicks(home, picks, world);
  for (const name of notUsed) world.err(`The public record ${name} is not used: its bytes are not those that its name says, or are no public record.`);
}

/** The address of the entrant's row that counts at the block of the read. */
function authorOf(entrant: string, { block }: PlannedGame, world: AskWorld): string {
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

/**
 * The league's two markets, without those whose number is not whole, is too old or fits no entry, and those that have a
 * kept answer or an entry under `home`.
 */
function marketsToAsk(
  game: BoardGame,
  planned: PlannedGame,
  { entrant, author, home }: { entrant: string; author: string | null; home: string | null },
  say: (line: string) => void,
): AskedMarket[] {
  const asked: AskedMarket[] = [];
  for (const market of marketsOf(game.league)) {
    const number = numberToAsk(game, planned, market, author ?? NO_AUTHOR);
    const pick = { entrant, game: game.gameId, market };
    if (typeof number === 'string') say(`The ${market} is not asked: ${number}.`);
    else if (home !== null && isThere(pickPath(answersFolder(home), pick))) say(`The ${market} is not asked: it has a kept answer.`);
    else if (home !== null && hasEntry(home, pick)) say(`The ${market} is not asked: it has an entry.`);
    else asked.push({ market, number });
  }
  if (asked.length === 0) throw new NotAsked(`No market of game ${game.gameId} is left to ask.`);
  return asked;
}

/** The market's number, or why the market is not asked at it. */
function numberToAsk(game: BoardGame, planned: PlannedGame, market: MarketKey, author: string): MarketNumber | string {
  const number = marketNumber(game, market, planned.now);
  if ('why' in number) return number.why;
  const misfit = boardMisfit(author, { planned, market, number });
  return misfit === null ? number : `no entry can hold what the board says of it (${misfit})`;
}

const isThere = (path: string): boolean => statSync(path, { throwIfNoEntry: false }) !== undefined;

const out = (line: string): void => printLine(redactSecretsInJson(line));
const err = (line: string): void => printError(redactSecretsInJson(line));

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runAsk(process.argv.slice(2), { out, err, clock: Date.now, models: MODELS, prompts: PROMPTS, prices: readPrices(), call: callProvider, lock: kernelLock, entrants: ENTRANTS_FILE }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      err(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
