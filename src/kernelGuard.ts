import { spawnSync } from 'node:child_process';

const FLOCK = '/usr/bin/flock';
const FLOCK_TIMEOUT_MS = 5_000;
const FLOCK_BUSY_EXIT = 1;
const HELPER_FD = 3;

/** What asking the kernel for an open file's lock came to. */
export type KernelGuard = 'held' | 'busy' | 'unsupported';

/**
 * Asks the kernel once, without waiting, for the exclusive lock on an open file. The lock belongs to
 * the open file and not to the short helper that takes it: it lasts until this process closes the
 * descriptor or ends, however it ends. Never unlink the file: a second one in its place has a lock of
 * its own.
 */
export function takeKernelGuard(fd: number): KernelGuard {
  const result = spawnSync(FLOCK, ['--exclusive', '--nonblock', String(HELPER_FD)], {
    stdio: ['ignore', 'ignore', 'ignore', fd],
    timeout: FLOCK_TIMEOUT_MS,
  });
  if (result.status === FLOCK_BUSY_EXIT) return 'busy';
  return result.error === undefined && result.status === 0 ? 'held' : 'unsupported';
}
