import { rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { locksFolder, publicFolder, recordsFolder } from './agentsHome.js';
import { createFile } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import type { FileLock } from './kernelGuard.js';
import { marketFile, type MarketFile } from './marketFile.js';
import { marketSchema } from './publicBoard.js';
import type { PickName } from './pickName.js';
import type { MarketKey } from './types.js';

/** The lock of one entrant and one game, which lasts until it is given back or its process ends. */
export interface AskLock {
  fileOf: (market: MarketKey) => MarketFile;
  release: () => void;
}

/** An ask that is not made because another one of its entrant and its game runs. */
export class AnotherAsk extends NotAsked {}

const LOCK_REFUSED = {
  busy: 'Another ask of this entrant for this game is running.',
  unsupported: 'This system gives no kernel lock through /usr/bin/flock, and no model is asked without one.',
} as const;

const MARKET_ENDING = 'open.json';
const MARKET_FILE = /^([^.]+)\.(\d+)\.([a-z]+)\.open\.json$/;

/** The file that has the count of a market's calls, in a folder of answers. */
export const marketFileOf = (home: string, folder: string, { entrant, game, market }: PickName): MarketFile =>
  marketFile(home, join(locksFolder(folder), `${entrant}.${game}.${market}.${MARKET_ENDING}`));

/** The market whose file has this name, or null for the name of another file. */
export function marketOfFile(name: string): PickName | null {
  const [, entrant, game, market] = MARKET_FILE.exec(name) ?? [];
  const known = marketSchema.safeParse(market);
  return entrant === undefined || game === undefined || !known.success ? null : { entrant, game, market: known.data };
}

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
  if (held === 'busy') throw new AnotherAsk(LOCK_REFUSED[held]);
  if (held === 'unsupported') throw new NotAsked(LOCK_REFUSED[held]);
  return { fileOf: (market) => marketFileOf(home, folder, { entrant, game, market }), release: held.release };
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
