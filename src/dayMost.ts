import { join } from 'node:path';
import { z } from 'zod/v4';
import { daysFolder } from './agentsHome.js';
import { textOf } from './askKeep.js';
import { bytesAt, replaceFile } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import { mostOfAny, type Prices } from './modelCost.js';
import type { ModelEntrant } from './modelEntrants.js';

const FILE = 'most.json';
const FORM = 'ask-most-v1';
const mostForm = z.strictObject({ version: z.literal(FORM), most: z.int().min(0) });

/** The most that any call under a home folder can have cost, in millionths of a dollar, for a call of which nothing else can be read. */
export interface MostOfCalls {
  /** @throws {NotAsked} when the file that has it is there and cannot be read. */
  read: () => number;
  /** Keeps what a call stands at, where that is above what every entrant's call is taken to cost. It comes before the call's own files. */
  keep: (stands: number) => void;
}

/** The most that any call under a home folder can have cost: what each of these entrants' calls is taken to cost, or what one of them stood at above that. */
export function mostOfCalls(home: string, models: readonly ModelEntrant[], prices: Prices): MostOfCalls {
  const path = join(daysFolder(home), FILE);
  const usual = mostOfAny(models, prices);
  const read = (): number => Math.max(usual, keptIn(bytesAt(path)));
  return {
    read,
    keep: (stands) => {
      if (stands > usual && stands > read()) replaceFile(path, textOf({ version: FORM, most: stands }));
    },
  };
}

function keptIn(bytes: Buffer | null): number {
  if (bytes === null) return 0;
  try {
    return mostForm.parse(JSON.parse(bytes.toString('utf8'))).most;
  } catch {
    throw new NotAsked(`The file days/${FILE}, which has the most that a call ever stood at, cannot be read, and a call that needs it has no bound.`);
  }
}
