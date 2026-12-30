import { readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { publicFolder, recordsFolder } from './agentsHome.js';
import { textOf, type OpenAsk } from './askKeep.js';
import { createFile, replaceFile } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import type { FileLock } from './kernelGuard.js';
import { readPublicRecord } from './publicRecord.js';
import type { MarketKey } from './types.js';

/** What is on the disk of a market whose ask has no end yet. */
export interface OpenState {
  /** The time of each call that was stopped before its end and that no record tells of. It may have been paid for. */
  stopped: readonly string[];
  /** The ask whose last call came back, or null. */
  came: OpenAsk | null;
}

/** The file of a market whose ask has no end yet. There is none while nothing is open. */
export interface OpenFile {
  /** @throws {NotAsked} when it cannot be read. */
  read: () => OpenState;
  write: (state: OpenState) => void;
  /** Says that a call goes out at a time, in milliseconds. */
  begins: (at: number) => void;
}

/** The lock of one entrant and one game, which lasts until its process ends. */
export interface AskLock {
  fileOf: (market: MarketKey) => OpenFile;
}

/** The form of the file. */
const OPEN_VERSION = 'open-ask-v1';
const NOTHING_OPEN: OpenState = { stopped: [], came: null };

const LOCK_REFUSED = {
  busy: 'Another ask of this entrant for this game is running.',
  unsupported: 'This system gives no kernel lock through /usr/bin/flock, and no model is asked without one.',
} as const;

const openForm = z
  .object({
    version: z.literal(OPEN_VERSION),
    stopped: z.array(z.string().datetime()),
    came: z
      .object({
        public: z.union([z.object({ text: z.string() }).strict(), z.object({ why: z.string() }).strict()]),
        own: z.record(z.unknown()),
        at: z.number().int(),
        cameAt: z.number().int(),
        start: z.number().int(),
        shown: z.object({ text: z.string(), changedAt: z.number().int() }).strict(),
      })
      .strict()
      .nullable(),
  })
  .strict();

/**
 * Takes the one lock of an entrant and a game in a folder of answers. Beside it stands a file for each market whose ask
 * has no end yet.
 *
 * @throws {NotAsked} while another ask holds it, and when no file can be made in a folder that an ask keeps in.
 */
export function takeLock(
  home: string,
  folder: string,
  { entrant, game }: { entrant: string; game: string },
  { lock }: { lock: (path: string) => FileLock },
): AskLock {
  const locks = join(folder, 'locks');
  for (const each of [folder, publicFolder(folder), recordsFolder(folder), locks]) tryFolder(home, each);
  const held = lock(join(locks, `${entrant}.${game}.lock`));
  if (typeof held === 'string') throw new NotAsked(LOCK_REFUSED[held]);
  return { fileOf: (market) => openFile(home, join(locks, `${entrant}.${game}.${market}.open.json`)) };
}

function openFile(home: string, path: string): OpenFile {
  const read = (): OpenState => readState(home, path);
  const write = ({ stopped, came }: OpenState): void =>
    stopped.length === 0 && came === null ? rmSync(path, { force: true }) : replaceFile(path, textOf({ version: OPEN_VERSION, stopped, came: came === null ? null : cameIn(came) }));
  const begins = (at: number): void => {
    const { stopped, came } = read();
    write({ stopped: [...stopped, new Date(at).toISOString()], came });
  };
  return { read, write, begins };
}

/** An ask as the file holds it. */
const cameIn = ({ open, ...rest }: OpenAsk): object => ({ public: typeof open === 'string' ? { why: open } : { text: open.text }, ...rest });

function readState(home: string, path: string): OpenState {
  try {
    const { stopped, came } = openForm.parse(JSON.parse(readFileSync(path, 'utf8')));
    if (came === null) return { stopped, came };
    const { public: open, ...rest } = came;
    return { stopped, came: { open: 'why' in open ? open.why : readPublicRecord(Buffer.from(open.text)), ...rest } };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return NOTHING_OPEN;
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
