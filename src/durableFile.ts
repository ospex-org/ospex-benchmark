import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sha256Hex } from './canonical.js';

const OWNER_ONLY = 0o600;
/** The mode of a folder that its owner alone reads. */
export const OWNER_ONLY_FOLDER = 0o700;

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

/** Where the next text of a file is written, before it gets the file's own name. */
export const nextTextOf = (path: string): string => `${path}.new`;

/**
 * Writes a file whole or not at all: a new file beside it, flushed, and renamed over it. One process at
 * a time may write a path: the new file's name is the same each time.
 */
export function replaceFile(path: string, text: string): void {
  const beside = nextTextOf(path);
  writeFlushed(beside, text);
  renameSync(beside, path);
  syncDir(dirname(path));
}

/**
 * Makes a new file whole or not at all, and its folder when there is none: a file beside it, flushed, that then gets
 * its name. One that a stopped process left beside it is taken away first: it can be a second name of a kept file.
 *
 * @param beforeItsName runs when the file is whole on the disk and has no name yet. When it throws, no file is made.
 * @returns false when there is a file already, which stays as it is.
 */
export function createFile(path: string, text: string, beforeItsName: () => void = () => undefined): boolean {
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true, mode: OWNER_ONLY_FOLDER });
  const beside = `${path}.${process.pid}.new`;
  rmSync(beside, { force: true });
  writeFlushed(beside, text);
  try {
    beforeItsName();
    linkSync(beside, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    unlinkSync(beside);
  }
  syncDir(folder);
  return true;
}

/** The bytes of a file, or null where there is none. */
export function bytesAt(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Gives a file with these bytes a second name, under which it stays when another one is written over it, and says that name. */
export function setAside(path: string, bytes: Uint8Array): string {
  const aside = `${path}.${sha256Hex(bytes)}.aside`;
  try {
    linkSync(path, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return aside;
}

function writeFlushed(path: string, text: string): void {
  const fd = openSync(path, 'w', OWNER_ONLY);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
