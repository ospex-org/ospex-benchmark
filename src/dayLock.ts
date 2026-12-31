import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { daysFolder } from './agentsHome.js';
import { OWNER_ONLY_FOLDER } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import type { FileLock } from './kernelGuard.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { shortEasternTime } from './slateDate.js';

/** How often a run looks whether another one has given the lock back. */
const LOOK_AGAIN_MS = 250;

/** How long a wait goes on before a line says that there is one. */
const SAID_AFTER_MS = 10 * MS_PER_SECOND;

/** What a wait for the lock of the days gets from outside: the lock of a file or a folder, a pause in milliseconds, the time in milliseconds, and where its lines go. */
export interface LockWorld {
  lock: (path: string) => FileLock;
  pause: (ms: number) => Promise<void>;
  clock: () => number;
  err: (line: string) => void;
}

/**
 * Does a step on the files of the days under the one lock of a home folder, and gives the lock back. The lock is on the folder
 * of the days itself: a lock file that is lost while a run holds it would let a second run in beside it. While another run holds
 * it this one waits, however long that is: the kernel takes the lock from a run that ends. A wait of more than ten seconds is
 * said once, and how long it was when it is over. A run that also holds the lock of an entrant and a game took that one first.
 *
 * @throws {NotAsked} on a system that gives no kernel lock.
 */
export const underDayLock = <Done>(home: string, world: LockWorld, step: () => Done): Promise<Done> =>
  underLock(home, world, { path: daysFolder(home), words: "the lock of the day's sum" }, async () => step());

/**
 * The same for telling the operator something, however long that takes: under a lock of its own, so that no two runs say one
 * thing twice, and so that no call waits for a slow screen. It is taken before the one of the day's sum, and never after it.
 */
export const underTellingLock = (home: string, world: LockWorld, step: () => Promise<void>): Promise<void> =>
  underLock(home, world, { path: join(daysFolder(home), 'tells.lock'), words: 'the lock of what the operator is told' }, step);

async function underLock<Done>(home: string, { lock, pause, clock, err }: LockWorld, { path, words }: { path: string; words: string }, step: () => Promise<Done>): Promise<Done> {
  mkdirSync(daysFolder(home), { recursive: true, mode: OWNER_ONLY_FOLDER });
  const since = clock();
  let isSaid = false;
  for (;;) {
    const held = lock(path);
    if (held === 'unsupported') throw new NotAsked("This system gives no kernel lock through /usr/bin/flock, and the day's sum is not changed without one.");
    if (held !== 'busy') {
      if (isSaid) err(`It has the lock now, after ${Math.round((clock() - since) / MS_PER_SECOND)} seconds.`);
      try {
        return await step();
      } finally {
        held.release();
      }
    }
    if (!isSaid && clock() - since > SAID_AFTER_MS) {
      err(`This run has waited since ${shortEasternTime(since)} for ${words}, which another run holds. It waits on.`);
      isSaid = true;
    }
    await pause(LOOK_AGAIN_MS);
  }
}
