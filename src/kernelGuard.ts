import { spawnSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { isFolder } from './agentsHome.js';

const FLOCK = '/usr/bin/flock';
const FLOCK_TIMEOUT_MS = 5_000;
const FLOCK_BUSY_EXIT = 1;
const HELPER_FD = 3;
const OWNER_ONLY = 0o600;

/** What asking the kernel for an open file's lock came to. */
export type KernelGuard = 'held' | 'busy' | 'unsupported';

/** A lock on a file, held until `release` or the end of the process; or why there is none. */
export type FileLock = { release: () => void } | 'busy' | 'unsupported';

/**
 * Asks the kernel once, without waiting, for the exclusive lock on an open file. The lock belongs to
 * the open file and not to the short helper that takes it: it lasts until this process closes the
 * descriptor or ends, however it ends. Never unlink the file: a second one in its place has a lock of
 * its own. The helper gets nothing of this process's environment.
 */
export function takeKernelGuard(fd: number): KernelGuard {
  const result = spawnSync(FLOCK, ['--exclusive', '--nonblock', String(HELPER_FD)], {
    stdio: ['ignore', 'ignore', 'ignore', fd],
    timeout: FLOCK_TIMEOUT_MS,
    env: {},
  });
  if (result.status === FLOCK_BUSY_EXIT) return 'busy';
  return result.error === undefined && result.status === 0 ? 'held' : 'unsupported';
}

/** The kernel's lock on a file, which it makes when it is missing, or on a folder that is there. */
export function kernelLock(path: string): FileLock {
  const fd = openSync(path, isFolder(path) ? 'r' : 'a', OWNER_ONLY);
  const guard = takeKernelGuard(fd);
  if (guard === 'held') return { release: () => closeSync(fd) };
  closeSync(fd);
  return guard;
}
