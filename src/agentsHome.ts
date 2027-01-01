import { readdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { envValue } from './config.js';

export const HOME_NOT_THERE = 'OSPEX_AGENTS_HOME must be the full path of a folder that is already there.';

export const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** The names of all that is in a folder: none when it is not there. */
export function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** The folder that `OSPEX_AGENTS_HOME` names, or null when it names none that is there by its full path. */
export function agentsHome(): string | null {
  const home = envValue('OSPEX_AGENTS_HOME');
  return home !== undefined && isAbsolute(home) && isFolder(home) ? home : null;
}

/** The folder of the kept answers. The file of each is named as its pick's own file is. */
export const answersFolder = (home: string): string => join(home, 'answers');

/** The folder of what became of the entries, one file for each. */
export const RECORDING_FOLDER = 'recording';

/** The folder of what the pass that asks every open game knows from one look to the next. */
export const ASKING_FOLDER = 'asking';

/** The folder of what models answered in trials. No bet is made from it. */
export const trialsFolder = (home: string): string => join(home, 'trials');

/** The folder of all that an ask keeps, which is a trial or none. */
export const askFolder = (home: string, trial: boolean): string => (trial ? trialsFolder(home) : answersFolder(home));

/** The folder of the records of asks that anyone may read, beside the answers of a folder. */
export const publicFolder = (folder: string): string => join(folder, 'public');

/** The folder of the records of the asks whose answers are in a folder. */
export const recordsFolder = (folder: string): string => join(folder, 'records');

/** The folder of the locks of those asks, and of the files that say what of them is open. */
export const locksFolder = (folder: string): string => join(folder, 'locks');

/** The folder of what the asks of each day cost, trials and others alike: one file for each day. */
export const daysFolder = (home: string): string => join(home, 'days');
