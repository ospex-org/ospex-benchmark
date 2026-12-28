import { closeSync, openSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { decideBaselines } from './baselinePicks.js';
import { BASELINE_RULES_LEAGUES, BASELINE_RULES_PARTICIPANTS, BaselineRulesError } from './baselineRules.js';
import { DEFAULT_OSPEX_API_URL, describeError, describeErrorWithStack, envValue, PROVIDER_KEY_VARS } from './config.js';
import { printError, printLine } from './console.js';
import { decideFromAnswers } from './keptAnswer.js';
import { takeKernelGuard } from './kernelGuard.js';
import { MODEL_ENTRANTS } from './modelEntrants.js';
import { PassFailures } from './passFailures.js';
import { decisionOf, isNewEnding, newPick, readPick, withNoBet, type Ask, type Decision, type PickFile, type PickName } from './pickFile.js';
import { now, placePick, saves, standingBeside, type Placement } from './pickPlacement.js';
import { failureOf, hasChanged, jsonLine, plainLines, type PickReport } from './picksReport.js';
import { gameName, marketSchema, readGame, readOpenGame, readOpenGames, type GameRead } from './publicBoard.js';
import { HANDED_ON, RUN_LIMIT_MS } from './takeRun.js';

/** The lock of one pass, held until `release` or the end of the process; or why there is none. */
export type PassLock = { release: () => void } | 'busy' | 'unsupported';

/**
 * What a pass gets from outside: its two outputs, its lock on a file, how long one run of `take` may last, and
 * the time now in milliseconds.
 */
export interface PicksWorld {
  out: (line: string) => void;
  err: (line: string) => void;
  lock: (path: string) => PassLock;
  runLimitMs: number;
  clock: () => number;
}

const EVERY_OPEN_GAME = 'every-open-game';
const USAGE = `usage: yarn -s picks --game <id> [--entrant <entrant>], or yarn -s picks --${EVERY_OPEN_GAME}`;
const SETTING_NAMES = ['OSPEX_AGENTS_HOME', 'OSPEX_TAKE_MAIN', 'OSPEX_API_URL', ...HANDED_ON];
const NOTHING_RUN = 'Nothing was run.';
const PICKS_FOLDER = 'picks';
const LOCK_FILE = 'pass.lock';
const OWNER_ONLY = 0o600;
const DONE = 0;
const NOT_DONE = 1;

const NAMED_ENTRANTS: readonly string[] = [...BASELINE_RULES_PARTICIPANTS, ...MODEL_ENTRANTS];

const GAME_ID = /^[1-9][0-9]*$/;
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

/** One pass, for one game or for every open game. Its exit code is 0 when it ran to its end. */
export async function runPicks(argv: readonly string[], given: PicksWorld): Promise<number> {
  let world = given;
  let lock: PassLock | null = null;
  try {
    refuseProviderKeys();
    const args = readArguments(argv);
    if (args === EVERY_OPEN_GAME) world = withoutValues(given);
    const settings = readSettings();
    lock = openLock(world, settings.picks);
    await (args === EVERY_OPEN_GAME ? passOverEveryGame(settings, world) : passOverOneGame(args, settings, world));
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

function readArguments(argv: readonly string[]): OneGame | typeof EVERY_OPEN_GAME {
  const flags = readFlags(argv);
  if (flags === EVERY_OPEN_GAME) return flags;
  const { game, entrant } = flags;
  const entrants = entrant === undefined ? BASELINE_RULES_PARTICIPANTS : NAMED_ENTRANTS.filter((id) => id === entrant);
  if (entrants.length === 0) {
    throw new PassStopped(`--entrant must be one of: ${NAMED_ENTRANTS.join(', ')}. ${NOTHING_RUN}`);
  }
  if (!canBeNamed({ game, entrants })) {
    throw new PassStopped(`--game must be a game's number: digits with no leading zero, and short enough for a decision's name. ${NOTHING_RUN}`);
  }
  return { game, entrants };
}

const canBeNamed = ({ game, entrants }: OneGame): boolean =>
  GAME_ID.test(game) && picksOf(game, entrants).every((pick) => DECISION.test(decisionOf(pick)));

function readFlags(argv: readonly string[]): { game: string; entrant: string | undefined } | typeof EVERY_OPEN_GAME {
  const flag = { type: 'string', multiple: true } as const;
  let read: { game?: string[] | undefined; entrant?: string[] | undefined; [EVERY_OPEN_GAME]?: boolean | undefined };
  try {
    read = parseArgs({ args: [...argv], options: { game: flag, entrant: flag, [EVERY_OPEN_GAME]: { type: 'boolean' } }, strict: true }).values;
  } catch {
    read = {};
  }
  const [game, ...otherGames] = read.game ?? [];
  const [entrant, ...otherEntrants] = read.entrant ?? [];
  const every = read[EVERY_OPEN_GAME] === true;
  if (every && game === undefined && entrant === undefined) return EVERY_OPEN_GAME;
  if (every || game === undefined || otherGames.length + otherEntrants.length > 0) throw new PassStopped(`${USAGE}\n${NOTHING_RUN}`);
  return { game, entrant };
}

function readSettings(): Settings {
  const home = envValue('OSPEX_AGENTS_HOME');
  if (home === undefined || !isAbsolute(home) || !isFolder(home)) {
    throw new PassStopped(`OSPEX_AGENTS_HOME must be the full path of a folder that is already there. ${NOTHING_RUN}`);
  }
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

const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

function openLock(world: PicksWorld, picks: string): PassLock {
  let lock: PassLock;
  try {
    lock = world.lock(join(picks, LOCK_FILE));
  } catch {
    throw new PassStopped(`The file ${LOCK_FILE} in the folder ${PICKS_FOLDER} cannot be opened. ${NOTHING_RUN}`);
  }
  if (typeof lock === 'string') throw new PassStopped(LOCK_REFUSED[lock]);
  return lock;
}

/** The kernel's lock on a file, which it makes when it is missing. */
export function kernelLock(path: string): PassLock {
  const fd = openSync(path, 'a', OWNER_ONLY);
  const guard = takeKernelGuard(fd);
  if (guard === 'held') return { release: () => closeSync(fd) };
  closeSync(fd);
  return guard;
}

const picksOf = (game: string, entrants: readonly string[]): PickName[] =>
  entrants.flatMap((entrant) => marketSchema.options.map((market) => ({ entrant, game, market })));

const boardUrl = (): string => envValue('OSPEX_API_URL') ?? DEFAULT_OSPEX_API_URL;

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

/**
 * One pass for each game that the board lists and that has not started, soonest start first. The first read of
 * the board gives the games and their order, and each game is decided from a read of its own at its turn. It says
 * what is new: a pick's status, how its run ended or its reason for no bet, and a failure that the pass before
 * did not have. A failure ends the one pick or the one game that it is in.
 */
async function passOverEveryGame(settings: Settings, world: PicksWorld): Promise<void> {
  const missing = HANDED_ON.filter((name) => envValue(name) === undefined);
  if (missing.length > 0) throw new PassStopped(`Without ${missing.join(' and ')}, take can place nothing. ${NOTHING_RUN}`);
  const { games, gaps, pages } = await readOpenGames(boardUrl(), BASELINE_RULES_LEAGUES);
  if (pages === 0) throw new PassStopped(`The board was not read: ${gaps.map(({ what, why }) => `${what}: ${why}`).join('; ')}. ${NOTHING_RUN}`);

  const failures = new PassFailures(settings.picks);
  const fail = (what: string, why: string): void => {
    const line = namingSettings(`${what}: ${why}`.replace(/[\s\p{Cc}]+/gu, ' '));
    if (failures.note(line)) world.err(line);
  };
  const tell = (report: PickReport): void => {
    const failure = failureOf(report);
    const isNew = failure !== null && failures.note(namingSettings(`${decisionOf(report.pick)}: ${failure}`));
    if (isNew || hasChanged(report)) world.out(jsonLine(report));
  };

  for (const { what, why } of gaps) fail(what, why);
  for (const game of games) {
    const args = { game: game.gameId, entrants: BASELINE_RULES_PARTICIPANTS };
    let { startsAt } = game;
    const hasStarted = (): boolean => world.clock() >= startsAt;
    const readBoard = async (): Promise<GameRead> => {
      const read = await readOpenGame(boardUrl(), game);
      if (read.kind === 'listed') startsAt = read.startsAt;
      return read;
    };
    const attempt: Manner['attempt'] = async (pick, work) => {
      if (hasStarted()) return;
      try {
        await work();
      } catch (error) {
        fail(decisionOf(pick), whyOf(error));
      }
    };
    if (hasStarted()) continue;
    try {
      if (!canBeNamed(args)) throw new PassStopped('no pick can be named by its number');
      await passOver(args, settings, world, { say: () => undefined, tell, attempt }, readBoard);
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
  runPicks(process.argv.slice(2), { out: printLine, err: printError, lock: kernelLock, runLimitMs: RUN_LIMIT_MS, clock: Date.now }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      printError(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
