import { statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { agentsHome, answersFolder, HOME_NOT_THERE } from './agentsHome.js';
import { BASELINE_RULES_LEAGUES, sideMarketOf } from './baselineRules.js';
import { DEFAULT_OSPEX_API_URL, describeErrorWithStack, envValue } from './config.js';
import { printError, printLine } from './console.js';
import { gameInput, NotAsked, type AskedMarket } from './gameInput.js';
import { MODELS, type ModelEntrant } from './modelEntrants.js';
import { GAME_ID, pickPath } from './pickName.js';
import { readPrompt, type PromptFile } from './promptFile.js';
import { offerOf, readGame, type BoardBlock, type BoardGame } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** What an ask gets from outside: its two outputs, the time now in milliseconds, the models' entrants and the folder of the prompts. */
export interface AskWorld {
  out: (line: string) => void;
  err: (line: string) => void;
  clock: () => number;
  models: readonly ModelEntrant[];
  prompts: string;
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

/** All that is sent for one game to the model of one entrant, and what it was made from. */
interface Ask {
  prompt: PromptFile;
  input: string;
}

/** One ask. With `--show` it prints what would be sent, and writes nothing. Its exit code is 0 when it did. */
export async function runAsk(argv: readonly string[], world: AskWorld): Promise<number> {
  try {
    const args = readArguments(argv, world.models);
    if (!args.show) throw new NotAsked(CALLS_NOBODY);
    const { prompt, input } = await makeAsk(args, world);
    world.out(`prompt ${prompt.file}, version ${prompt.version}, SHA-256 ${prompt.sha256}`);
    world.out(input);
    return DONE;
  } catch (error) {
    if (!(error instanceof NotAsked)) throw error;
    world.err(error.message);
    return NOT_DONE;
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

async function makeAsk({ game: id, entrant, trial }: Arguments, world: AskWorld): Promise<Ask> {
  const prompt = readPrompt(world.prompts, entrant.prompt);
  const answers = trial || prompt.isDraft ? null : answersFolder(homeFolder());
  const { game, block } = await readBoard(id);
  const asked = marketsToAsk(game, entrant.entrant, answers, world.err);
  return { prompt, input: gameInput(game, block, asked, world.clock()) };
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

/** The league's two markets, without those that are not offered whole and those that have a kept answer in `answers`. */
function marketsToAsk(game: BoardGame, entrant: string, answers: string | null, say: (line: string) => void): AskedMarket[] {
  const asked: AskedMarket[] = [];
  const markets: MarketKey[] = [sideMarketOf(game.league), 'total'];
  for (const market of markets) {
    const offer = offerOf(game, market);
    if (!offer.offered) say(`The ${market} is not asked: ${offer.reason}.`);
    else if (answers !== null && isThere(pickPath(answers, { entrant, game: game.gameId, market }))) say(`The ${market} is not asked: it has a kept answer.`);
    else asked.push({ market, line: offer.line });
  }
  if (asked.length === 0) throw new NotAsked(`No market of game ${game.gameId} is left to ask.`);
  return asked;
}

const isThere = (path: string): boolean => statSync(path, { throwIfNoEntry: false }) !== undefined;

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runAsk(process.argv.slice(2), { out: printLine, err: printError, clock: Date.now, models: MODELS, prompts: PROMPTS }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      printError(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
