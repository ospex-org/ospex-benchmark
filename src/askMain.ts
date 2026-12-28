import { statSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { agentsHome, answersFolder, HOME_NOT_THERE } from './agentsHome.js';
import { requestOf, type Ask, type Send } from './ask.js';
import { keepAsk } from './askKeep.js';
import { BASELINE_RULES_LEAGUES } from './baselineRules.js';
import { DEFAULT_OSPEX_API_URL, describeErrorWithStack, envValue, redactSecretsInJson } from './config.js';
import { printError, printLine } from './console.js';
import { gameInput, NotAsked, type AskedMarket } from './gameInput.js';
import { marketNumber } from './marketNumber.js';
import { checkAnswer } from './modelAnswer.js';
import { MODELS, type ModelEntrant } from './modelEntrants.js';
import { GAME_ID, marketsOf, pickPath } from './pickName.js';
import { readPrompt } from './promptFile.js';
import { readGame, type BoardBlock, type BoardGame } from './publicBoard.js';

/**
 * What an ask gets from outside: its two outputs, the time now in milliseconds, the models' entrants, the folder of
 * the prompts, and the call to a model, or null where there is none.
 */
export interface AskWorld {
  out: (line: string) => void;
  err: (line: string) => void;
  clock: () => number;
  models: readonly ModelEntrant[];
  prompts: string;
  send: Send | null;
}

const PROMPTS = fileURLToPath(new URL('../prompts/', import.meta.url));
const USAGE = 'usage: yarn -s ask --game <id> --entrant <entrant> [--trial] --show';
const CALLS_NOBODY = 'This version of ask calls no model. With --show it prints what would be sent.';
const DONE = 0;
const NOT_DONE = 1;

interface Arguments {
  game: string;
  entrant: ModelEntrant;
  trial: boolean;
  show: boolean;
}

/**
 * One ask. With `--show` it prints what would be sent, and writes nothing. Without it the model is asked, and what it
 * answered is kept. Its exit code is 0 when that was shown, or when each market that was asked got its kept answer.
 */
export async function runAsk(argv: readonly string[], world: AskWorld): Promise<number> {
  try {
    const args = readArguments(argv, world.models);
    if (args.show) return show(await makeAsk(args, world), world);
    if (world.send === null) throw new NotAsked(CALLS_NOBODY);
    const home = homeFolder();
    return await sendAndKeep(home, await makeAsk(args, world), world.send, world);
  } catch (error) {
    if (!(error instanceof NotAsked)) throw error;
    world.err(error.message);
    return NOT_DONE;
  }
}

function show({ prompt, input }: Ask, world: AskWorld): number {
  world.out(`prompt ${prompt.file}, version ${prompt.version}, SHA-256 ${prompt.sha256}`);
  world.out(input);
  return DONE;
}

async function sendAndKeep(home: string, ask: Ask, send: Send, world: AskWorld): Promise<number> {
  const body = await send(requestOf(ask));
  const checked = checkAnswer(body, ask.league, ask.asked.map(({ market }) => market));
  const { record, answers, answeredBefore } = keepAsk(home, ask, body, checked);
  for (const file of [record, ...answers]) world.out(relative(home, file));
  for (const fault of checked.faults) world.err(`The answer is not used: ${fault}.`);
  for (const market of answeredBefore) world.err(`The ${market} got a kept answer from another ask, which stays.`);
  return answers.length === ask.asked.length ? DONE : NOT_DONE;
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

async function makeAsk(args: Arguments, world: AskWorld): Promise<Ask> {
  const { entrant } = args;
  const prompt = readPrompt(world.prompts, entrant.prompt);
  const trial = args.trial || prompt.isDraft;
  const answers = trial ? null : answersFolder(homeFolder());
  const { game, block } = await readBoard(args.game);
  const asked = marketsToAsk(game, entrant.entrant, answers, world.err);
  const at = world.clock();
  return { entrant, game: game.gameId, league: game.league, block, asked, prompt, input: gameInput(game, block, asked, at), at, trial };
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
  runAsk(process.argv.slice(2), { out, err, clock: Date.now, models: MODELS, prompts: PROMPTS, send: null }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      err(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
