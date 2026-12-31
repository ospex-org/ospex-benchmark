import { rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { locksFolder, publicFolder, recordsFolder } from './agentsHome.js';
import { createFile } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import type { FileLock } from './kernelGuard.js';
import { marketFile, type MarketFile } from './marketFile.js';
import type { MarketKey } from './types.js';

/** The lock of one entrant and one game, which lasts until its process ends. */
export interface AskLock {
  fileOf: (market: MarketKey) => MarketFile;
}

const LOCK_REFUSED = {
  busy: 'Another ask of this entrant for this game is running.',
  unsupported: 'This system gives no kernel lock through /usr/bin/flock, and no model is asked without one.',
} as const;

/**
 * Takes the one lock of an entrant and a game in a folder of answers. Beside it stands the file of each market that a call
 * was made for.
 *
 * @throws {NotAsked} while another ask holds it, and when no file can be made in a folder that an ask keeps in.
 */
export function takeLock(
  home: string,
  folder: string,
  { entrant, game }: { entrant: string; game: string },
  { lock }: { lock: (path: string) => FileLock },
): AskLock {
  const locks = locksFolder(folder);
  for (const each of [folder, publicFolder(folder), recordsFolder(folder), locks]) tryFolder(home, each);
  const held = lock(join(locks, `${entrant}.${game}.lock`));
  if (typeof held === 'string') throw new NotAsked(LOCK_REFUSED[held]);
  return { fileOf: (market) => marketFile(home, join(locks, `${entrant}.${game}.${market}.open.json`)) };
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
