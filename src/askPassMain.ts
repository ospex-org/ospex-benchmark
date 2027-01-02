import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { ASKING_FOLDER } from './agentsHome.js';
import { err, out, PROMPTS, tell } from './askMain.js';
import { AskPass, type PassWorld } from './askPass.js';
import { AnotherPass, homeFolder, NOTHING_RUN, openLock, PassStopped, withoutValues } from './byHandPass.js';
import { describeErrorWithStack, envValue } from './config.js';
import { DAY_CAP_FILE } from './dayCap.js';
import { OWNER_ONLY_FOLDER } from './durableFile.js';
import { ENTRANTS_FILE } from './entrants.js';
import { kernelLock } from './kernelGuard.js';
import { CALLS_AT_ONCE_FILE, LABS } from './labs.js';
import { readPrices } from './modelCost.js';
import { MODELS } from './modelEntrants.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { timeUp } from './runClock.js';

const COMMAND = 'ask-open-games';
const USAGE = `usage: yarn -s ${COMMAND}`;
const DONE = 0;
const NOT_DONE = 1;

/** How long a run that has an ask at work waits from the start of one look at the board to the next. */
const BETWEEN_LOOKS_MS = 60 * MS_PER_SECOND;

/** The settings whose values are in no line. */
const HIDDEN_SETTINGS = ['OSPEX_AGENTS_HOME', 'OSPEX_API_URL'];

/** The settings of what reaches the chain or the courier. What holds a lab's key gets none of them. */
const OF_THE_CHAIN = ['POLYGON_RPC_URL', 'OSPEX_COURIER_URL', 'OSPEX_TAKE_MAIN', 'OSPEX_ENTRY_COST_CAP'];

/**
 * One run of the pass: it looks at the board, does what is owed and asks what is due, and looks again each minute while an
 * ask of its own is at work. It ends once none is. The exit code is 0 when each look ran to its end, and when another run
 * was at work.
 */
export async function runAskPass(argv: readonly string[], given: PassWorld): Promise<number> {
  const world = withoutValues(HIDDEN_SETTINGS, given);
  let lock: ReturnType<typeof openLock> | null = null;
  try {
    refuseTheChain();
    if (argv.length > 0) throw new PassStopped(`${USAGE}\n${NOTHING_RUN}`);
    const home = homeFolder();
    mkdirSync(join(home, ASKING_FOLDER), { recursive: true, mode: OWNER_ONLY_FOLDER });
    lock = openLock(world.lock, home, ASKING_FOLDER);
    return (await looksWhileAtWork(new AskPass(home, world), world)) ? DONE : NOT_DONE;
  } catch (error) {
    world.err(error instanceof PassStopped ? error.message : describeErrorWithStack(error));
    return error instanceof AnotherPass ? DONE : NOT_DONE;
  } finally {
    lock?.release();
  }
}

/** @throws {PassStopped} with a setting of the chain in the environment. */
function refuseTheChain(): void {
  const held = OF_THE_CHAIN.filter((name) => envValue(name) !== undefined);
  if (held.length > 0) throw new PassStopped(`${COMMAND} holds the keys of labs, and does not run with a setting of the chain beside them. Run it without ${held.join(', ')}. ${NOTHING_RUN}`);
}

async function looksWhileAtWork(pass: AskPass, world: Pick<PassWorld, 'pause'>): Promise<boolean> {
  let areWhole = true;
  for (let isOver = false; !isOver; ) {
    const wait = new AbortController();
    const isDue = world.pause(BETWEEN_LOOKS_MS, undefined, { signal: wait.signal }).catch(() => undefined);
    areWhole = (await pass.look()) && areWhole;
    await Promise.race([isDue, pass.rests()]);
    wait.abort();
    isOver = !pass.isAtWork;
    await pass.tells();
  }
  return areWhole;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runAskPass(process.argv.slice(2), {
    out,
    err,
    tell,
    clock: Date.now,
    count: timeUp,
    models: MODELS,
    prompts: PROMPTS,
    prices: readPrices(),
    labs: LABS,
    callsAtOnce: CALLS_AT_ONCE_FILE,
    lock: kernelLock,
    pause,
    dayCap: DAY_CAP_FILE,
    entrants: ENTRANTS_FILE,
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      err(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
