import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { agentsHome, HOME_NOT_THERE } from './agentsHome.js';
import { envValue, PROVIDER_KEY_VARS } from './config.js';
import type { FileLock } from './kernelGuard.js';

export const NOTHING_RUN = 'Nothing was run.';

const LOCK_FILE = 'pass.lock';

/** A pass that cannot go on: what it says, once everything before it was said. */
export class PassStopped extends Error {}

/** The end of a pass that started while another one runs. */
export class AnotherPass extends PassStopped {
  constructor() {
    super(`Another pass is running under this OSPEX_AGENTS_HOME. ${NOTHING_RUN}`);
  }
}

/**
 * Ends a command whose environment holds a key of a model's provider. What runs by-hand holds no such key.
 *
 * @throws {PassStopped}
 */
export function refuseProviderKeys(command: string): void {
  const held = PROVIDER_KEY_VARS.filter((name) => envValue(name) !== undefined);
  if (held.length === 0) return;
  throw new PassStopped(
    `${command} does not run with a provider's key in its environment. Run it from one without ${held.join(', ')}. ${NOTHING_RUN}`,
  );
}

/** What a pass writes its lines to. */
interface Outputs {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** The same world, in whose lines the name of each of these settings stands in the place of its value. */
export function withoutValues<World extends Outputs>(names: readonly string[], world: World): World {
  return { ...world, out: (line: string) => world.out(namingSettings(names, line)), err: (line: string) => world.err(namingSettings(names, line)) };
}

/**
 * A line with each setting's name in the place of its value, as the value is or as JSON writes it. The longest
 * goes first: one may hold another.
 */
export function namingSettings(names: readonly string[], line: string): string {
  const values = names.flatMap((name) => {
    const value = envValue(name);
    return value === undefined ? [] : [value, JSON.stringify(value).slice(1, -1)].map((text) => ({ name, text }));
  });
  values.sort((a, b) => b.text.length - a.text.length);
  return values.reduce((named, { name, text }) => named.replaceAll(text, `[${name}]`), line);
}

/**
 * The folder that `OSPEX_AGENTS_HOME` names.
 *
 * @throws {PassStopped} when it names none that is there.
 */
export function homeFolder(): string {
  const home = agentsHome();
  if (home === null) throw new PassStopped(`${HOME_NOT_THERE} ${NOTHING_RUN}`);
  return home;
}

/**
 * The file of by-hand's program that `OSPEX_TAKE_MAIN` names.
 *
 * @throws {PassStopped} when it names none that is there.
 */
export function mainOfByHand(): string {
  const main = envValue('OSPEX_TAKE_MAIN');
  if (main === undefined || !isAbsolute(main) || !isFile(main)) {
    throw new PassStopped(`OSPEX_TAKE_MAIN must be the full path of by-hand's built main.js. ${NOTHING_RUN}`);
  }
  return main;
}

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/**
 * Takes the lock of a pass, in a folder of the home folder that is there.
 *
 * @throws {AnotherPass} while another pass holds it.
 * @throws {PassStopped} when this system has no such lock, or its file cannot be opened.
 */
export function openLock(lockOn: (path: string) => FileLock, home: string, folder: string): Exclude<FileLock, string> {
  let lock: FileLock;
  try {
    lock = lockOn(join(home, folder, LOCK_FILE));
  } catch {
    throw new PassStopped(`The file ${LOCK_FILE} in the folder ${folder} cannot be opened. ${NOTHING_RUN}`);
  }
  if (lock === 'busy') throw new AnotherPass();
  if (lock === 'unsupported') throw new PassStopped(`This system gives no kernel lock through /usr/bin/flock. ${NOTHING_RUN}`);
  return lock;
}
