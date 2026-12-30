import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { BASELINE_RULES_PARTICIPANTS } from './baselineRules.js';
import { describeError } from './config.js';
import { faultsOf } from './marketNumber.js';
import { MODEL_ENTRANTS } from './modelEntrants.js';

/** The list of this repo. */
export const ENTRANTS_FILE = fileURLToPath(new URL('../entrants/addresses.json', import.meta.url));

/** An address as an entry and the list write it. */
export const addressForm = z.string().regex(/^0x[0-9a-f]{40}$/, 'it is not 0x and 40 hex digits in lower case');

const NAME_LENGTH = 64;

/** The name of an entrant, of a rule or of a set of rules. */
export const nameForm = z
  .string()
  .max(NAME_LENGTH, `it has more than ${NAME_LENGTH} characters`)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'it is not a name of lower-case letters, digits and single hyphens');

/** A number that counts from 1, such as a block's or a game's, and that JSON holds exactly. */
export const countForm = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const rowForm = z
  .object({ entrant: nameForm, address: addressForm, first: countForm, last: countForm.nullable() })
  .strict()
  .refine(({ first, last }) => last === null || last >= first, 'its last block is before its first');

/** One address of an entrant: it counts from the block `first` to the block `last`, or while `last` is null. */
export type EntrantRow = z.infer<typeof rowForm>;

const endOf = ({ last }: EntrantRow): number => last ?? Infinity;
const meet = (one: EntrantRow, other: EntrantRow): boolean =>
  (one.entrant === other.entrant || one.address === other.address) && one.first <= endOf(other) && other.first <= endOf(one);

const listForm = z
  .array(rowForm)
  .refine((rows) => !rows.some((row, index) => rows.slice(index + 1).some((other) => meet(row, other))), 'two rows of one entrant or of one address count at one block');

/** The rows of a list of entrants, or why it cannot be used. */
export function readEntrants(path: string): EntrantRow[] | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return `The list of entrants cannot be read (${describeError(error)}).`;
  }
  const read = listForm.safeParse(parsed);
  return read.success ? read.data : `The list of entrants cannot be used (${faultsOf(read.error)}).`;
}

/** The rows that count at a block. */
export const rowsAt = (rows: readonly EntrantRow[], block: number): EntrantRow[] =>
  rows.filter((row) => row.first <= block && block <= endOf(row));

const RULES: readonly string[] = BASELINE_RULES_PARTICIPANTS;
const MODELS: readonly string[] = MODEL_ENTRANTS;

/** Who makes an entrant's picks. A name that is no rule's and no model's entrant's is a person's. */
export const kindOf = (entrant: string): 'rule' | 'model' | 'person' =>
  RULES.includes(entrant) ? 'rule' : MODELS.includes(entrant) ? 'model' : 'person';

/** Whether an entrant is a person. */
export const isPerson = ({ entrant }: EntrantRow): boolean => kindOf(entrant) === 'person';
