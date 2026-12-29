import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { redactSecrets } from './config.js';

const KEYSTORES_FOLDER = 'agents-keystores';
const PASSWORDS_FOLDER = 'secrets';

/** Where by-hand is, where the accounts' folders are, and how long one run may last. */
export interface ByHandSetup {
  main: string;
  home: string;
  limitMs: number;
}

/** One run of a command of by-hand for one account. */
export interface ByHandRun {
  command: string;
  /** The account's label: it names the keystore and the password file. */
  label: string;
  args: readonly string[];
  /** The setting that gives the command the path of that password file. */
  passwordSetting: string;
  /** The command's other settings that this program gives it. */
  settings: Readonly<Record<string, string>>;
  /** The names of the variables that the command gets as they are, where they are set. */
  handedOn: readonly string[];
}

export const NOT_STARTED = 'it could not be started';
export const STOPPED = 'it was stopped at the time limit';

/** How a run ended: why it has no answer or null, its exit code, and all that it wrote to stdout. */
export interface ByHandEnd {
  problem: typeof NOT_STARTED | typeof STOPPED | null;
  exitCode: number | null;
  line: string;
}

/** The label of an entrant's account. */
export const accountLabel = (entrant: string): string => `ospex-${entrant}`;

/**
 * Runs one command of by-hand, and waits for its end or for the limit, at which it is stopped. It gets the settings that
 * are named here and no other variable. Each line that it writes to stderr goes to `say` as it comes.
 */
export async function runByHand(setup: ByHandSetup, run: ByHandRun, say: (line: string) => void): Promise<ByHandEnd> {
  const argv = [setup.main, run.command, run.label, ...run.args, '--keystores', join(setup.home, KEYSTORES_FOLDER)];
  const child = spawn(process.execPath, argv, {
    env: environmentOf(setup.home, run),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: setup.limitMs,
    killSignal: 'SIGKILL',
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk;
  });
  createInterface({ input: child.stderr }).on('line', say);
  const exit = await new Promise<number | null | typeof NOT_STARTED>((resolve) => {
    child.on('error', () => resolve(NOT_STARTED));
    child.on('close', resolve);
  });
  const line = redactSecrets(output.trim());
  if (exit === NOT_STARTED) return { problem: NOT_STARTED, exitCode: null, line };
  return { problem: child.killed ? STOPPED : null, exitCode: exit, line };
}

function environmentOf(home: string, { label, passwordSetting, settings, handedOn }: ByHandRun): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...settings, [passwordSetting]: join(home, PASSWORDS_FOLDER, `${label}.password`) };
  for (const name of handedOn) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  return environment;
}
