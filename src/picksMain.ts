import { mkdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { agentsHome, answersFolder, HOME_NOT_THERE, isFolder } from './agentsHome.js';
import { decideBaselines } from './baselinePicks.js';
import { BASELINE_RULES_LEAGUES, BASELINE_RULES_PARTICIPANTS, BaselineRulesError } from './baselineRules.js';
import { DEFAULT_OSPEX_API_URL, describeError, describeErrorWithStack, envValue, PROVIDER_KEY_VARS } from './config.js';
import { printError, printLine } from './console.js';
import { OWNER_ONLY_FOLDER } from './durableFile.js';
import { ENTRANTS_FILE, readEntrants } from './entrants.js';
import { entryName } from './entry.js';
import { decideFromAnswers } from './keptAnswer.js';
import { kernelLock, type FileLock } from './kernelGuard.js';
import { MODEL_ENTRANTS } from './modelEntrants.js';
import { PassFailures } from './passFailures.js';
import { decisionOf, isNewEnding, newPick, readPick, withNoBet, type Ask, type Decision, type PickFile, type PickName } from './pickFile.js';
import { GAME_ID } from './pickName.js';
import { now, placePick, saves, standingBeside, type Placement } from './pickPlacement.js';
import { failureOf, hasChanged, jsonLine, plainLines, type PickReport } from './picksReport.js';
import { readListed } from './plannedGame.js';
import { gameName, marketSchema, readGame, readOpenGame, readOpenGames, type GameRead, type OpenGame } from './publicBoard.js';
import { allWritten, writeRuleEntries, type RuleEntries } from './ruleEntries.js';
import { HANDED_ON, RUN_LIMIT_MS } from './takeRun.js';

/**
 * What a pass gets from outside: its two outputs, its lock on a file, how long one run of `take` may last, the time now
 * in milliseconds, and the file of the list of entrants.
 */
export interface PicksWorld {
  out: (line: string) => void;
  err: (line: string) => void;
  lock: (path: string) => FileLock;
  runLimitMs: number;
  clock: () => number;
  entrants: string;
}

const EVERY_OPEN_GAME = 'every-open-game';
const USAGE = `usage: yarn -s picks [--bet] --game <id> [--entrant <entrant>], or yarn -s picks [--bet] --${EVERY_OPEN_GAME}`;
const SETTING_NAMES = ['OSPEX_AGENTS_HOME', 'OSPEX_TAKE_MAIN', 'OSPEX_API_URL', ...HANDED_ON];
const NOTHING_RUN = 'Nothing was run.';
const PICKS_FOLDER = 'picks';
const LOCK_FILE = 'pass.lock';
const DONE = 0;
const NOT_DONE = 1;

const NAMED_ENTRANTS: readonly string[] = [...BASELINE_RULES_PARTICIPANTS, ...MODEL_ENTRANTS];

/** The form of a decision's name that `take` reads. */
const DECISION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const LOCK_REFUSED = {
  busy: `Another pass is running under this OSPEX_AGENTS_HOME. ${NOTHING_RUN}`,
  unsupported: `This system gives no kernel lock through /usr/bin/flock. ${NOTHING_RUN}`,
} as const;

interface OneGame {
  game: string;
  entrants: readonly string[];
}

/** What a pass is asked for: its games, and whether it bets. Without that it writes the rules' entries and never runs `take`. */
interface Asked {
  games: OneGame | typeof EVERY_OPEN_GAME;
  bet: boolean;
}

interface Settings {
  home: string;
  picks: string;
  main: string;
}

/** A pass that cannot go on: what it says, once everything before it was said. */
class PassStopped extends Error {}

/** A pick whose file could not be written: what was left undone for it. */
class PickStopped extends Error {}

/** How a pass takes the picks of a game: what it says and tells, and what goes around the work for one pick. */
interface Manner {
  say: (line: string) => void;
  tell: (report: PickReport) => void;
  attempt: (pick: PickName, work: () => Promise<void>) => Promise<void>;
}

/**
 * One pass, for one game or for every open game: it writes the rules' entries or, with `--bet` alone, places bets. Its
 * exit code is 0 when it ran to its end.
 */
export async function runPicks(argv: readonly string[], given: PicksWorld): Promise<number> {
  let world = given;
  let lock: FileLock | null = null;
  try {
    refuseProviderKeys();
    const { games, bet } = readArguments(argv);
    if (games === EVERY_OPEN_GAME) world = withoutValues(given);
    if (!bet) {
      await writeEntries(games, world);
      return DONE;
    }
    const settings = readSettings();
    lock = openLock(world, settings.picks);
    await (games === EVERY_OPEN_GAME ? passOverEveryGame(settings, world) : passOverOneGame(games, settings, world));
    return DONE;
  } catch (error) {
    if (error instanceof PassStopped) world.err(error.message);
    else if (world === given) throw error;
    else world.err(describeErrorWithStack(error));
    return NOT_DONE;
  } finally {
    if (lock !== null && typeof lock === 'object') lock.release();
  }
}

function refuseProviderKeys(): void {
  const held = PROVIDER_KEY_VARS.filter((name) => envValue(name) !== undefined);
  if (held.length === 0) return;
  throw new PassStopped(
    `picks does not run with a provider's key in its environment. Run it from one without ${held.join(', ')}. ${NOTHING_RUN}`,
  );
}

/** The same world, in whose lines each setting's name stands in the place of its value. */
function withoutValues(world: PicksWorld): PicksWorld {
  return { ...world, out: (line) => world.out(namingSettings(line)), err: (line) => world.err(namingSettings(line)) };
}

/**
 * A line with each setting's name in the place of its value, as the value is or as JSON writes it. The longest
 * goes first: one may hold another.
 */
function namingSettings(line: string): string {
  const values = SETTING_NAMES.flatMap((name) => {
    const value = envValue(name);
    return value === undefined ? [] : [value, JSON.stringify(value).slice(1, -1)].map((text) => ({ name, text }));
  });
  values.sort((a, b) => b.text.length - a.text.length);
  return values.reduce((named, { name, text }) => named.replaceAll(text, `[${name}]`), line);
}

function readArguments(argv: readonly string[]): Asked {
  const { flags, bet } = readFlags(argv);
  if (flags === EVERY_OPEN_GAME) return { games: flags, bet };
  const { game, entrant } = flags;
  const named = bet ? NAMED_ENTRANTS : BASELINE_RULES_PARTICIPANTS;
  const entrants = entrant === undefined ? BASELINE_RULES_PARTICIPANTS : named.filter((id) => id === entrant);
  if (entrants.length === 0) {
    throw new PassStopped(`--entrant must be one of: ${named.join(', ')}. ${NOTHING_RUN}`);
  }
  if (!canBeNamed({ game, entrants })) {
    throw new PassStopped(`--game must be a game's number: digits with no leading zero, and short enough for a decision's name. ${NOTHING_RUN}`);
  }
  return { games: { game, entrants }, bet };
}

const canBeNamed = ({ game, entrants }: OneGame): boolean =>
  GAME_ID.test(game) && picksOf(game, entrants).every((pick) => DECISION.test(decisionOf(pick)));

function readFlags(argv: readonly string[]): { flags: { game: string; entrant: string | undefined } | typeof EVERY_OPEN_GAME; bet: boolean } {
  const named = { type: 'string', multiple: true } as const;
  const flag = { type: 'boolean' } as const;
  let read: { game?: string[] | undefined; entrant?: string[] | undefined; [EVERY_OPEN_GAME]?: boolean | undefined; bet?: boolean | undefined };
  try {
    read = parseArgs({ args: [...argv], options: { game: named, entrant: named, [EVERY_OPEN_GAME]: flag, bet: flag }, strict: true }).values;
  } catch {
    read = {};
  }
  const [game, ...otherGames] = read.game ?? [];
  const [entrant, ...otherEntrants] = read.entrant ?? [];
  const every = read[EVERY_OPEN_GAME] === true;
  const bet = read.bet === true;
  if (every && game === undefined && entrant === undefined) return { flags: EVERY_OPEN_GAME, bet };
  if (every || game === undefined || otherGames.length + otherEntrants.length > 0) throw new PassStopped(`${USAGE}\n${NOTHING_RUN}`);
  return { flags: { game, entrant }, bet };
}

function homeFolder(): string {
  const home = agentsHome();
  if (home === null) throw new PassStopped(`${HOME_NOT_THERE} ${NOTHING_RUN}`);
  return home;
}

function readSettings(): Settings {
  const home = homeFolder();
  const main = envValue('OSPEX_TAKE_MAIN');
  if (main === undefined || !isAbsolute(main) || !isFile(main)) {
    throw new PassStopped(`OSPEX_TAKE_MAIN must be the full path of by-hand's built main.js. ${NOTHING_RUN}`);
  }
  const picks = join(home, PICKS_FOLDER);
  if (!isFolder(picks)) {
    throw new PassStopped(`The folder ${PICKS_FOLDER} is missing under OSPEX_AGENTS_HOME. This program does not make it. ${NOTHING_RUN}`);
  }
  return { home, picks, main };
}

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

function openLock(world: PicksWorld, picks: string): FileLock {
  let lock: FileLock;
  try {
    lock = world.lock(join(picks, LOCK_FILE));
  } catch {
    throw new PassStopped(`The file ${LOCK_FILE} in the folder ${PICKS_FOLDER} cannot be opened. ${NOTHING_RUN}`);
  }
  if (typeof lock === 'string') throw new PassStopped(LOCK_REFUSED[lock]);
  return lock;
}

const picksOf = (game: string, entrants: readonly string[]): PickName[] =>
  entrants.flatMap((entrant) => marketSchema.options.map((market) => ({ entrant, game, market })));

const boardUrl = (): string => envValue('OSPEX_API_URL') ?? DEFAULT_OSPEX_API_URL;

/**
 * Writes the rules' entries that are not there yet. For one game it says all that it does. For every open game it reads
 * the game anew at its turn, asks nothing of one whose entries are all there, and says what is new.
 */
async function writeEntries(games: Asked['games'], world: PicksWorld): Promise<void> {
  const home = homeFolder();
  const rows = readEntrants(world.entrants);
  if (typeof rows === 'string') throw new PassStopped(`${rows} ${NOTHING_RUN}`);
  const to = (own: Pick<RuleEntries, 'fails' | 'stands'>): RuleEntries => ({
    home,
    rows,
    clock: world.clock,
    wrote: (pick, side) => world.out(`${entryName(pick)}: ${side}`),
    ...own,
  });
  if (games !== EVERY_OPEN_GAME) {
    const read = await readListed(games.game);
    if (typeof read === 'string') throw new PassStopped(`${read} No entry was written.`);
    const fails = (what: string, why: string): void => world.err(`${what}: ${why}`);
    return writeRuleEntries(read.game, read.block, games.entrants, to({ fails, stands: (pick) => world.err(`${entryName(pick)} is there already, and stays.`) }));
  }
  const folder = answersFolder(home);
  mkdirSync(folder, { recursive: true, mode: OWNER_ONLY_FOLDER });
  await overOpenGames(folder, world, async (game, { fail }) => {
    if (allWritten(home, BASELINE_RULES_PARTICIPANTS, game)) return;
    const read = await readOpenGame(boardUrl(), game);
    if (read.kind === 'not read') throw new PassStopped(`The board was not read: ${read.why}.`);
    writeRuleEntries(read.game, read.block, BASELINE_RULES_PARTICIPANTS, to({ fails: fail, stands: () => undefined }));
  });
}

/** One pass for one game. It says all that it does, and a pick's file that cannot be written ends it. */
async function passOverOneGame(args: OneGame, settings: Settings, world: PicksWorld): Promise<void> {
  const manner: Manner = {
    say: world.err,
    tell: (report) => {
      world.out(jsonLine(report));
      for (const line of plainLines(report, settings.home, settings.picks)) world.err(line);
    },
    attempt: async (pick, work) => {
      try {
        await work();
      } catch (error) {
        if (error instanceof PickStopped) throw new PassStopped(`${decisionOf(pick)}: ${error.message}. The pass ends here.`);
        throw error;
      }
    },
  };
  await passOver(args, settings, world, manner, () => readGame(boardUrl(), args.game, BASELINE_RULES_LEAGUES));
}

/** What a pass over every open game says of a failure: `fail` prints one that is new, and `note` says whether one is. */
interface Failing {
  fail: (what: string, why: string) => void;
  note: (failure: string) => boolean;
}

/**
 * One visit to each game that the board lists and that has not started, soonest start first. A failure ends the one game
 * that it is in, and is said when the pass before did not have it.
 */
async function overOpenGames(folder: string, world: PicksWorld, visit: (game: OpenGame, failing: Failing) => Promise<void>): Promise<void> {
  const { games, gaps, pages } = await readOpenGames(boardUrl(), BASELINE_RULES_LEAGUES);
  if (pages === 0) throw new PassStopped(`The board was not read: ${gaps.map(({ what, why }) => `${what}: ${why}`).join('; ')}. ${NOTHING_RUN}`);

  const failures = new PassFailures(folder);
  const note = (failure: string): boolean => failures.note(namingSettings(failure));
  const fail = (what: string, why: string): void => {
    const line = `${what}: ${why}`.replace(/[\s\p{Cc}]+/gu, ' ');
    if (note(line)) world.err(line);
  };

  for (const { what, why } of gaps) fail(what, why);
  for (const game of games) {
    if (world.clock() >= game.startsAt) continue;
    try {
      if (!canBeNamed({ game: game.gameId, entrants: BASELINE_RULES_PARTICIPANTS })) throw new PassStopped('no pick can be named by its number');
      await visit(game, { fail, note });
    } catch (error) {
      fail(gameName(game.gameId), whyOf(error));
    }
  }
  try {
    failures.keep();
  } catch (error) {
    world.err(`What failed could not be kept, so the next pass says it again: ${describeError(error)}`);
  }
}

/**
 * The bets of every open game. The first read of the board gives the games and their order, and each game is decided
 * from a read of its own at its turn. It says what is new: a pick's status, how its run ended, its reason for no bet, or
 * a failure. A failure of one pick ends that pick alone.
 */
async function passOverEveryGame(settings: Settings, world: PicksWorld): Promise<void> {
  const missing = HANDED_ON.filter((name) => envValue(name) === undefined);
  if (missing.length > 0) throw new PassStopped(`Without ${missing.join(' and ')}, take can place nothing. ${NOTHING_RUN}`);
  await overOpenGames(settings.picks, world, async (game, { fail, note }) => {
    let { startsAt } = game;
    const readBoard = async (): Promise<GameRead> => {
      const read = await readOpenGame(boardUrl(), game);
      if (read.kind === 'listed') startsAt = read.startsAt;
      return read;
    };
    const attempt: Manner['attempt'] = async (pick, work) => {
      if (world.clock() >= startsAt) return;
      try {
        await work();
      } catch (error) {
        fail(decisionOf(pick), whyOf(error));
      }
    };
    const tell = (report: PickReport): void => {
      const failure = failureOf(report);
      const isNew = failure !== null && note(`${decisionOf(report.pick)}: ${failure}`);
      if (isNew || hasChanged(report)) world.out(jsonLine(report));
    };
    await passOver({ game: game.gameId, entrants: BASELINE_RULES_PARTICIPANTS }, settings, world, { say: () => undefined, tell, attempt }, readBoard);
  });
}

const whyOf = (error: unknown): string =>
  error instanceof PassStopped || error instanceof PickStopped ? error.message : describeError(error);

/** One game's picks: the ones that are fixed first, then what `readBoard` gives, then the free ones. */
async function passOver(
  args: OneGame,
  settings: Settings,
  world: PicksWorld,
  { say, tell, attempt }: Manner,
  readBoard: () => Promise<GameRead>,
): Promise<void> {
  const placement: Placement = {
    picks: settings.picks,
    take: { main: settings.main, home: settings.home, limitMs: world.runLimitMs },
    say,
  };
  const known = new Map<string, PickFile>();
  const settled = new Set<string>();
  for (const pick of picksOf(args.game, args.entrants)) {
    const file = readPick(settings.picks, pick);
    if (file === null) continue;
    if (file === 'unreadable') tell({ pick, done: 'for a person', file: null });
    else known.set(decisionOf(pick), file);
    if (file === 'unreadable' || file.status === 'fixed') settled.add(decisionOf(pick));
  }
  for (const file of known.values()) {
    const asked = file.asked.at(-1);
    if (file.status !== 'fixed' || asked === undefined) continue;
    await attempt(nameOf(file), () => place(placement, nameOf(file), file, asked, tell));
  }

  const read = await readBoard();
  if (read.kind === 'absent') return say(`Game ${args.game} is not on the board, which was read to its end. No free pick was decided.`);
  for (const decision of decisionsFrom(read, args.entrants, settings.home)) {
    const pick: PickName = { entrant: decision.entrant, game: args.game, market: decision.market };
    if (settled.has(decisionOf(pick))) continue;
    await attempt(pick, () => settle(placement, pick, known.get(decisionOf(pick)) ?? null, decision, tell));
  }
}

const nameOf = ({ entrant, game, market }: PickFile): PickName => ({ entrant, game, market });

function decisionsFrom(read: Exclude<GameRead, { kind: 'absent' }>, entrants: readonly string[], home: string): Decision[] {
  if (read.kind === 'not read') throw notRead(read.why);
  const { game, block } = read;
  const model = MODEL_ENTRANTS.find((entrant) => entrants.includes(entrant));
  try {
    if (model !== undefined) return decideFromAnswers(home, model, game, block);
    return decideBaselines(game, block).filter(({ entrant }) => entrants.includes(entrant));
  } catch (error) {
    if (error instanceof BaselineRulesError) throw notRead(`the rules refused its lines (${error.message})`);
    throw error;
  }
}

const notRead = (why: string): PassStopped => new PassStopped(`The board was not read: ${why}. No free pick was decided.`);

async function settle(
  placement: Placement,
  pick: PickName,
  file: PickFile | null,
  decision: Decision,
  tell: (report: PickReport) => void,
): Promise<void> {
  const standing = standingBeside(placement.picks, pick);
  if (standing !== null) return tell({ pick, done: 'for a person', file, standing });
  if (file?.status === 'final') return tell({ pick, done: 'final already', file });
  if (file?.status === 'for a person') return tell({ pick, done: 'for a person', file });
  if (decision.kind === 'bet') {
    const { side, lineTicks, rules, line, block } = decision;
    return place(placement, pick, file, { side, lineTicks, rules, board: { block, line } }, tell);
  }
  const before = file ?? newPick(pick);
  const after = withNoBet(before, decision.reason, decision.rules, decision.block, now());
  if (after !== before && !saves(placement.picks, after)) throw new PickStopped('its file could not be written');
  tell({ pick, done: 'no bet', reason: decision.reason, isNew: after !== before });
}

async function place(
  placement: Placement,
  pick: PickName,
  known: PickFile | null,
  { side, lineTicks, rules, board }: Ask,
  tell: (report: PickReport) => void,
): Promise<void> {
  const placed = await placePick(placement, pick, known, { side, lineTicks, rules, board });
  if (!placed.ran) {
    if (placed.standing !== null) return tell({ pick, done: 'for a person', file: known, standing: placed.standing });
    throw new PickStopped('its file could not be written, so take was not started');
  }
  const before = known ?? newPick(pick);
  const isNew = placed.file.status !== before.status || isNewEnding(before, placed.ending);
  tell({ pick, done: 'ran take', isNew, file: placed.file, ending: placed.ending });
  if (!placed.saved) throw new PickStopped('its ending could not be written. Its file holds it as fixed');
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runPicks(process.argv.slice(2), { out: printLine, err: printError, lock: kernelLock, runLimitMs: RUN_LIMIT_MS, clock: Date.now, entrants: ENTRANTS_FILE }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      printError(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
