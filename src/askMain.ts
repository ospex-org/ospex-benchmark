import { statSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { agentsHome, answersFolder, askFolder, HOME_NOT_THERE } from './agentsHome.js';
import type { Ask } from './ask.js';
import { keepAsk, type KeptFiles } from './askKeep.js';
import { takeLock } from './askLock.js';
import { askTwice, type Tried, type TryWorld } from './askTries.js';
import { BASELINE_RULES_LEAGUES } from './baselineRules.js';
import { DEFAULT_OSPEX_API_URL, describeErrorWithStack, envValue, redactSecretsInJson } from './config.js';
import { printError, printLine } from './console.js';
import { gameInput, NotAsked, type AskedMarket } from './gameInput.js';
import { kernelLock, type FileLock } from './kernelGuard.js';
import { marketNumber } from './marketNumber.js';
import { callProvider, PROVIDER } from './modelCall.js';
import { readPrices } from './modelCost.js';
import { MODELS, type ModelEntrant } from './modelEntrants.js';
import { GAME_ID, marketsOf, pickPath } from './pickName.js';
import { readPrompt, type PromptFile } from './promptFile.js';
import { readGame, type BoardBlock, type BoardGame } from './publicBoard.js';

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
 * answered is kept. Its exit code is 0 when that was shown, or when each market that was asked got its kept answer.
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
    const kept = keepAsk(home, ask, { ...tried, stoppedBefore: lock.stoppedBefore });
    lock.told();
    tell(home, tried, kept, world);
    return kept.answers.length === ask.asked.length ? DONE : NOT_DONE;
  } catch (error) {
    if (error instanceof NotAsked) lock.notAsked();
    throw error;
  }
}

function tell(home: string, { tries, notAgain }: Tried, { record, answers, answeredBefore }: KeptFiles, { out, err }: AskWorld): void {
  out(`record: ${relative(home, record)}`);
  for (const { market, side, file } of answers) out(`${market}: ${side}, ${relative(home, file)}`);
  for (const [index, { turn, checked }] of tries.entries()) {
    if (turn.why !== null) err(`Try ${index + 1} gave no answer: ${turn.why}.`);
    for (const fault of checked?.faults ?? []) err(`The answer of try ${index + 1} is not used: ${fault}.`);
  }
  if (notAgain !== null) err(`There was no other try: ${notAgain}`);
  for (const market of answeredBefore) err(`The ${market} got a kept answer from another ask, which stays.`);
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

async function makeAsk({ entrant, prompt, trial, game: id }: Plan, world: AskWorld): Promise<Ask> {
  const answers = trial ? null : answersFolder(homeFolder());
  const { game, block } = await readBoard(id);
  const asked = marketsToAsk(game, entrant.entrant, answers, world.err);
  const at = world.clock();
  return { entrant, game: game.gameId, league: game.league, block, asked, prompt, ...gameInput(game, block, asked, at), at, trial };
}

function homeFolder(): string {
  const home = agentsHome();
  if (home === null) throw new NotAsked(HOME_NOT_THERE);
  return home;
}

async function readBoard(id: string): Promise<{ game: BoardGame; block: BoardBlock }> {
  const read = await readGame(envValue('OSPEX_API_URL') ?? DEFAULT_OSPEX_API_URL, id, BASELINE_RULES_LEAGUES);
  if (read.kind === 'listed') return read;
  if (read.kind === 'not read') throw new NotAsked(`The board was not read: ${read.why}.`);
  throw new NotAsked(`Game ${id} is not on the board, which was read to its end for ${BASELINE_RULES_LEAGUES.join(' and ')}.`);
}

/** The league's two markets, without those whose number is not whole and those that have a kept answer in `answers`. */
function marketsToAsk(game: BoardGame, entrant: string, answers: string | null, say: (line: string) => void): AskedMarket[] {
  const asked: AskedMarket[] = [];
  for (const market of marketsOf(game.league)) {
    const number = marketNumber(game, market);
    if (typeof number === 'string') say(`The ${market} is not asked: ${number}.`);
    else if (answers !== null && isThere(pickPath(answers, { entrant, game: game.gameId, market }))) say(`The ${market} is not asked: it has a kept answer.`);
    else asked.push({ market, number });
  }
  if (asked.length === 0) throw new NotAsked(`No market of game ${game.gameId} is left to ask.`);
  return asked;
}

const isThere = (path: string): boolean => statSync(path, { throwIfNoEntry: false }) !== undefined;

const out = (line: string): void => printLine(redactSecretsInJson(line));
const err = (line: string): void => printError(redactSecretsInJson(line));

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runAsk(process.argv.slice(2), { out, err, clock: Date.now, models: MODELS, prompts: PROMPTS, prices: readPrices(), call: callProvider, lock: kernelLock }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      err(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
