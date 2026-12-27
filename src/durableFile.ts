import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const OWNER_ONLY = 0o600;

/**
 * Flushes a directory's entries to the disk, so that a file just put there stays there. Windows cannot
 * flush a directory, and there this does nothing.
 */
export function syncDir(dir: string): void {
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Writes a file whole or not at all: a new file beside it, flushed, and renamed over it. One process at
 * a time may write a path: the new file's name is the same each time.
 */
export function replaceFile(path: string, text: string): void {
  const beside = `${path}.new`;
  const fd = openSync(beside, 'w', OWNER_ONLY);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(beside, path);
  syncDir(dirname(path));
}
