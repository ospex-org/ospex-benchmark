import { closeSync, openSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { decideBaselines } from './baselinePicks.js';
import { BASELINE_RULES_LEAGUES, BASELINE_RULES_PARTICIPANTS, BaselineRulesError } from './baselineRules.js';
import { DEFAULT_OSPEX_API_URL, describeErrorWithStack, envValue, PROVIDER_KEY_VARS } from './config.js';
import { printError, printLine } from './console.js';
import { decideFromAnswers } from './keptAnswer.js';
import { takeKernelGuard } from './kernelGuard.js';
import { MODEL_ENTRANTS } from './modelEntrants.js';
import { decisionOf, newPick, readPick, withNoBet, type Ask, type Decision, type PickFile, type PickName } from './pickFile.js';
import { now, placePick, saves, standingBeside, type Placement } from './pickPlacement.js';
import { jsonLine, plainLines, type PickReport } from './picksReport.js';
import { marketSchema, readGame, type GameRead } from './publicBoard.js';
import { RUN_LIMIT_MS } from './takeRun.js';

/** The lock of one pass, held until `release` or the end of the process; or why there is none. */
export type PassLock = { release: () => void } | 'busy' | 'unsupported';

/** What a pass gets from outside: its two outputs, its lock on a file, and how long one run of `take` may last. */
export interface PicksWorld {
  out: (line: string) => void;
  err: (line: string) => void;
  lock: (path: string) => PassLock;
  runLimitMs: number;
}

const USAGE = 'usage: yarn -s picks --game <id> [--entrant <entrant>]';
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

interface Arguments {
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

/**
 * One pass for one game: the picks that are fixed first, then one read of the board, then the free ones.
 * Its exit code is 0 when it ran to its end.
 */
export async function runPicks(argv: readonly string[], world: PicksWorld): Promise<number> {
  let lock: PassLock | null = null;
  try {
    refuseProviderKeys();
    const args = readArguments(argv);
    const settings = readSettings();
    lock = openLock(world, settings.picks);
    await pass(args, settings, world);
    return DONE;
  } catch (error) {
    if (!(error instanceof PassStopped)) throw error;
    world.err(error.message);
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

function readArguments(argv: readonly string[]): Arguments {
  const { game, entrant } = readFlags(argv);
  const entrants = entrant === undefined ? BASELINE_RULES_PARTICIPANTS : NAMED_ENTRANTS.filter((id) => id === entrant);
  if (entrants.length === 0) {
    throw new PassStopped(`--entrant must be one of: ${NAMED_ENTRANTS.join(', ')}. ${NOTHING_RUN}`);
  }
  if (!GAME_ID.test(game) || !picksOf(game, entrants).every((pick) => DECISION.test(decisionOf(pick)))) {
    throw new PassStopped(`--game must be a game's number: digits with no leading zero, and short enough for a decision's name. ${NOTHING_RUN}`);
  }
  return { game, entrants };
}

function readFlags(argv: readonly string[]): { game: string; entrant: string | undefined } {
  const flag = { type: 'string', multiple: true } as const;
  let read: { game?: string[] | undefined; entrant?: string[] | undefined };
  try {
    read = parseArgs({ args: [...argv], options: { game: flag, entrant: flag }, strict: true }).values;
  } catch {
    read = {};
  }
  const [game, ...otherGames] = read.game ?? [];
  const [entrant, ...otherEntrants] = read.entrant ?? [];
  if (game === undefined || otherGames.length + otherEntrants.length > 0) throw new PassStopped(`${USAGE}\n${NOTHING_RUN}`);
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

async function pass(args: Arguments, settings: Settings, world: PicksWorld): Promise<void> {
  const placement: Placement = {
    picks: settings.picks,
    take: { main: settings.main, home: settings.home, limitMs: world.runLimitMs },
    say: world.err,
  };
  const tell = (report: PickReport): void => {
    world.out(jsonLine(report));
    for (const line of plainLines(report, settings.home, settings.picks)) world.err(line);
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
    if (file.status === 'fixed' && asked !== undefined) await place(placement, nameOf(file), file, asked, tell);
  }

  const apiUrl = envValue('OSPEX_API_URL') ?? DEFAULT_OSPEX_API_URL;
  const read = await readGame(apiUrl, args.game, BASELINE_RULES_LEAGUES);
  if (read.kind === 'absent') {
    world.err(`Game ${args.game} is not on the board, which was read to its end. No free pick was decided.`);
    return;
  }
  for (const decision of decisionsFrom(read, args.entrants, settings.home)) {
    const pick: PickName = { entrant: decision.entrant, game: args.game, market: decision.market };
    if (settled.has(decisionOf(pick))) continue;
    await settle(placement, pick, known.get(decisionOf(pick)) ?? null, decision, tell);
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
  if (after !== before && !saves(placement.picks, after)) {
    throw new PassStopped(`${decisionOf(pick)}: its file could not be written. The pass ends here.`);
  }
  tell({ pick, done: 'no bet', reason: decision.reason });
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
    throw new PassStopped(`${decisionOf(pick)}: its file could not be written, so take was not started. The pass ends here.`);
  }
  tell({ pick, done: 'ran take', file: placed.file, ending: placed.ending });
  if (!placed.saved) {
    throw new PassStopped(`${decisionOf(pick)}: its ending could not be written. Its file holds it as fixed. The pass ends here.`);
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runPicks(process.argv.slice(2), { out: printLine, err: printError, lock: kernelLock, runLimitMs: RUN_LIMIT_MS }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      printError(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
