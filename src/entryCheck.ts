import { lstatSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { answersFolder, publicFolder } from './agentsHome.js';
import { redactSecretsInJson } from './config.js';
import { kindOf, nameForm, rowsAt, type EntrantRow } from './entrants.js';
import { entryName, heldText, MOST_BYTES } from './entry.js';
import { ENTRY_FORMS, PERSON_PICK, RULE_PICK } from './entryForm.js';
import { offeredIn } from './marketNumber.js';
import { MODEL_ENTRY_FORM, MODEL_PICK } from './modelEntryForm.js';
import { parsedJson } from './parsedJson.js';
import { decisionOf, GAME_ID, type PickName } from './pickName.js';
import { marketSchema } from './publicBoard.js';
import { entryOf, publicName, readPublicRecord } from './publicRecord.js';
import { rulePicks } from './ruleEntries.js';
import { utf8Text } from './utf8Text.js';

/** Why an entry is not signed, by its name, and what that says. */
export const ENTRY_FAULTS = {
  ENTRY_NAME: 'The name of the file is not that of an entry: <entrant>.<game>.<market>.entry.',
  OTHERS_WRITE_HOME: 'The folder OSPEX_AGENTS_HOME can be written by others than its owner.',
  OTHERS_WRITE_ANSWERS: 'The folder of the entries can be written by others than its owner.',
  OTHERS_WRITE_ENTRY: "The entry's file can be written by others than its owner.",
  ENTRY_FILE: 'It is no plain file that can be read.',
  ENTRY_SIZE: `It has no bytes, or more than ${MOST_BYTES}.`,
  ENTRY_TEXT: 'Its bytes are not a JSON object in UTF-8.',
  ENTRY_HOLDS_SECRET: 'It holds a secret. It is not signed, now or later, and a secret that lay in a file is one to change.',
  ENTRANTS_LIST: 'The list of entrants cannot be used.',
  FORMAT_OF_ANOTHER_KIND: "Its format is not the one of this entrant's kind.",
  ENTRY_FORM: 'It does not fit its format, or is not written as RFC 8785 says.',
  ANOTHER_PICK: 'It says another game or another market than its name.',
  ENTRANT_NOT_LISTED: 'No row of the list of entrants counts for this entrant at the block of its read.',
  ANOTHER_AUTHOR: "Its author is not the entrant's address at the block of its read.",
  NOT_WHAT_THE_RULE_TAKES: 'The rule does not take that side at the number that it holds, by the rules that this version has.',
  NO_PUBLIC_RECORD: 'The public record that it names is not there, or is not the one with that hash.',
  NOT_FROM_ITS_RECORD: 'Its public record gives other bytes.',
} as const;
export type EntryFault = keyof typeof ENTRY_FAULTS;

const RULE_FORM = ENTRY_FORMS[RULE_PICK];
const PERSON_FORM = ENTRY_FORMS[PERSON_PICK];
const FORMATS = {
  rule: { format: RULE_PICK, form: RULE_FORM },
  model: { format: MODEL_PICK, form: MODEL_ENTRY_FORM },
  person: { format: PERSON_PICK, form: PERSON_FORM },
} as const;

/** What an entry's bytes say, once they fit their format. */
export type Said = z.infer<typeof RULE_FORM> | z.infer<typeof PERSON_FORM> | z.infer<typeof MODEL_ENTRY_FORM>;

/** What came of holding one entry's file to what our own producers write. */
export interface EntryCheck {
  /** Why the entry is not signed, or null for one that can be. */
  fault: EntryFault | null;
  /** What its bytes say, or null where they do not fit their format. */
  said: Said | null;
  /** The bytes that were read, or null where none were. */
  bytes: Buffer | null;
}

/** What entries are held to: the home folder that they are under, and the rows of the list of entrants, or why it cannot be used. */
export interface EntryGrounds {
  home: string;
  rows: readonly EntrantRow[] | string;
}

/** Ends the check of one entry. */
class Refused extends Error {
  constructor(readonly fault: EntryFault) {
    super(fault);
  }
}

/** The pick that the name of an entry's file says, or null for a name of another form. */
export function pickOfFile(file: string): PickName | null {
  const [entrant = '', game = '', market] = file.split('.');
  const named = marketSchema.safeParse(market);
  if (!named.success || !nameForm.safeParse(entrant).success || !GAME_ID.test(game) || !Number.isSafeInteger(Number(game))) return null;
  const pick: PickName = { entrant, game, market: named.data };
  return entryName(pick) === file ? pick : null;
}

/** Holds a file of the folder of the entries to all that our own producers keep to. It changes nothing. */
export function checkEntry(grounds: EntryGrounds, file: string): EntryCheck {
  const check: EntryCheck = { fault: null, said: null, bytes: null };
  try {
    holdToAll(grounds, file, check);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    check.fault = error.fault;
  }
  return check;
}

function holdToAll({ home, rows }: EntryGrounds, file: string, check: EntryCheck): void {
  const pick = pickOfFile(file);
  if (pick === null) throw new Refused('ENTRY_NAME');
  const answers = answersFolder(home);
  const path = join(answers, file);
  if (othersWrite(home)) throw new Refused('OTHERS_WRITE_HOME');
  if (othersWrite(answers)) throw new Refused('OTHERS_WRITE_ANSWERS');
  check.bytes = readPlainFile(path);
  if (othersWrite(path)) throw new Refused('OTHERS_WRITE_ENTRY');

  const said = readSaid(pick, check.bytes);
  check.said = said;
  if (decisionOf({ ...pick, game: String(said.game.id), market: said.market }) !== decisionOf(pick)) throw new Refused('ANOTHER_PICK');
  if (typeof rows === 'string') throw new Refused('ENTRANTS_LIST');
  const row = rowsAt(rows, said.read.block).find(({ entrant }) => entrant === pick.entrant);
  if (row === undefined) throw new Refused('ENTRANT_NOT_LISTED');
  if (row.address !== said.author) throw new Refused('ANOTHER_AUTHOR');
  if (said.format === RULE_PICK && !isTakenBy(pick.entrant, said)) throw new Refused('NOT_WHAT_THE_RULE_TAKES');
  if (said.format === MODEL_PICK) holdToRecord(publicFolder(answers), pick, said, check.bytes);
}

const GROUP_OR_OTHERS_WRITE = 0o022;

/** Whether the system says that a file or a folder can be written by the group or by others. Windows has no such modes. */
const othersWrite = (path: string): boolean => process.platform !== 'win32' && (statSync(path).mode & GROUP_OR_OTHERS_WRITE) !== 0;

function readPlainFile(path: string): Buffer {
  try {
    if (lstatSync(path).isFile()) return readFileSync(path);
  } catch {
    throw new Refused('ENTRY_FILE');
  }
  throw new Refused('ENTRY_FILE');
}

function readSaid({ entrant }: PickName, bytes: Buffer): Said {
  if (bytes.length === 0 || bytes.length > MOST_BYTES) throw new Refused('ENTRY_SIZE');
  const text = utf8Text(bytes);
  const value = text === null ? null : z.record(z.unknown()).safeParse(parsedJson(text)).data;
  if (text === null || value === undefined || value === null) throw new Refused('ENTRY_TEXT');
  if (redactSecretsInJson(text) !== text) throw new Refused('ENTRY_HOLDS_SECRET');
  const { format, form } = FORMATS[kindOf(entrant)];
  if (value.format !== format) throw new Refused('FORMAT_OF_ANOTHER_KIND');
  const read = form.safeParse(value);
  if (!read.success || orNull(() => heldText(form, value)) !== text) throw new Refused('ENTRY_FORM');
  return read.data;
}

function isTakenBy(rule: string, said: Extract<Said, { format: typeof RULE_PICK }>): boolean {
  if (said.rule !== rule) return false;
  try {
    return rulePicks(said.game.league, said.market, offeredIn(said)).some(
      ({ participantId, policyVersion, side }) => participantId === rule && policyVersion === said.rules && side === said.side,
    );
  } catch {
    return false;
  }
}

function holdToRecord(folder: string, { entrant, game, market }: PickName, said: Extract<Said, { format: typeof MODEL_PICK }>, bytes: Buffer): void {
  const kept = orNull(() => readPublicRecord(readFileSync(join(folder, publicName(entrant, game, said.asked.record)))));
  if (kept === null || kept.sha256 !== said.asked.record) throw new Refused('NO_PUBLIC_RECORD');
  const made = orNull(() => entryOf(kept, market));
  if (made === null || !Buffer.from(made).equals(bytes)) throw new Refused('NOT_FROM_ITS_RECORD');
}

function orNull<T>(make: () => T): T | null {
  try {
    return make();
  } catch {
    return null;
  }
}
