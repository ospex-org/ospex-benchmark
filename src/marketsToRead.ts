import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { answersFolder, ASKING_FOLDER, locksFolder, namesIn } from './agentsHome.js';
import { textOf } from './askKeep.js';
import { marketFileOf, marketOfFile } from './askLock.js';
import { replaceFile } from './durableFile.js';
import type { PickName } from './pickName.js';
import { MS_PER_SECOND } from './publicBoard.js';

const FORM = 'markets-read-v1';
const fileForm = z.strictObject({ version: z.literal(FORM), until: z.iso.datetime() });

/** How far the time of a file's last change can lie behind the clock at which it was written: a disk may count in steps. */
const DISK_IS_BEHIND_MS = MS_PER_SECOND;

/** The markets whose files one look at the board reads. */
export interface MarketsToRead {
  markets: PickName[];
  /** Ends a look that read the board and each of those files whole. `open` are the markets of which something is still owed, or is at work. */
  areRead: (open: readonly PickName[]) => void;
}

/**
 * The markets of which something can be owed: each one of a game that the board lists, and of the others each one whose
 * file changed at the time or after it up to which an earlier look read them. Where that time is not known, or is later
 * than the clock, it is every one. `now` is this machine's time in milliseconds before the look read the board.
 */
export function marketsToRead(home: string, isListed: (game: string) => boolean, now: number): MarketsToRead {
  const path = join(home, ASKING_FOLDER, 'markets-read.json');
  const until = untilIn(path, now);
  const folder = answersFolder(home);
  const changedAt = (market: PickName): number => statSync(marketFileOf(home, folder, market).path, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
  const all = namesIn(locksFolder(folder)).flatMap((name) => marketOfFile(name) ?? []);
  const unlisted = all.filter((market) => !isListed(market.game) && changedAt(market) >= until);
  return {
    markets: [...all.filter(({ game }) => isListed(game)), ...unlisted],
    areRead: (open) => {
      const next = Math.floor(Math.min(now - DISK_IS_BEHIND_MS, ...open.map(changedAt)));
      if (unlisted.length > 0 && next > until) replaceFile(path, textOf({ version: FORM, until: new Date(next).toISOString() }));
    },
  };
}

function untilIn(path: string, now: number): number {
  try {
    const until = Date.parse(fileForm.parse(JSON.parse(readFileSync(path, 'utf8'))).until);
    return until > now ? -Infinity : until;
  } catch {
    return -Infinity;
  }
}
