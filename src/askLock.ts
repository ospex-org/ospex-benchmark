import { readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { publicFolder, recordsFolder } from './agentsHome.js';
import { createFile, replaceFile } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import type { FileLock } from './kernelGuard.js';

/** The lock of one ask, which lasts until its process ends. */
export interface AskLock {
  /** The time of each earlier ask that was stopped before its end and that no record tells of. It may have been paid for. */
  stoppedBefore: readonly string[];
  /** Says that a record now tells of this ask, and of those that were stopped before it. */
  told: () => void;
  /** Says that this ask made no call. */
  notAsked: () => void;
}

const LOCK_REFUSED = {
  busy: 'Another ask of this entrant for this game is running.',
  unsupported: 'This system gives no kernel lock through /usr/bin/flock, and no model is asked without one.',
} as const;

const timesForm = z.array(z.string().datetime());

/**
 * Takes the one lock of an entrant and a game in a folder of answers. Beside it a file holds the time of each ask that
 * was started and has no record: this one, and those that were stopped.
 *
 * @throws {NotAsked} while another ask holds it, and when no file can be made in a folder that an ask keeps in.
 */
export function takeLock(
  home: string,
  folder: string,
  { entrant, game }: { entrant: string; game: string },
  { lock, clock }: { lock: (path: string) => FileLock; clock: () => number },
): AskLock {
  const locks = join(folder, 'locks');
  for (const each of [folder, publicFolder(folder), recordsFolder(folder), locks]) tryFolder(home, each);
  const held = lock(join(locks, `${entrant}.${game}.lock`));
  if (typeof held === 'string') throw new NotAsked(LOCK_REFUSED[held]);
  const open = join(locks, `${entrant}.${game}.open.json`);
  const stoppedBefore = readTimes(home, open);
  const keepTimes = (times: readonly string[]): void =>
    times.length === 0 ? rmSync(open, { force: true }) : replaceFile(open, `${JSON.stringify(times)}\n`);
  keepTimes([...stoppedBefore, new Date(clock()).toISOString()]);
  return { stoppedBefore, told: () => keepTimes([]), notAsked: () => keepTimes(stoppedBefore) };
}

function readTimes(home: string, path: string): string[] {
  try {
    return timesForm.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new NotAsked(`The file ${relative(home, path)} cannot be read.`);
  }
}

/** Makes a file in a folder, and the folder when there is none, and takes the file away again. */
function tryFolder(home: string, folder: string): void {
  const file = join(folder, `${process.pid}.probe`);
  try {
    createFile(file, '');
    rmSync(file);
  } catch (error) {
    throw new NotAsked(`No file can be made in the folder ${relative(home, folder)} (${(error as NodeJS.ErrnoException).code}).`);
  }
}
