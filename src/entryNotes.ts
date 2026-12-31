import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { namesIn, RECORDING_FOLDER } from './agentsHome.js';
import { createFile, replaceFile } from './durableFile.js';
import { blockForm, PROVED, SEND_STATES, signedForm, type RunFault, type SignedLine } from './entryRuns.js';
import { parsedJson } from './parsedJson.js';
import { HOLDS_SECRET, isOfItsBytes } from './signReasons.js';

const FILE_VERSION = 'recording-v1';
const ENDED_FOLDER = 'ended';
const ENDING = '.json';
const INDENT = 2;

/** A time in a line, or null where it is not known. */
export const timeForm = z.string().datetime().nullable();

const eventForm = z.object({
  event: z.enum(['signed', 'refused', ...SEND_STATES]),
  reason: z.string().nullable(),
  says: z.string().nullable(),
  /** The commitment that `send-entries` names for the entry. */
  commitment: z.string().nullable().default(null),
  transactions: z.array(z.string()),
  block: blockForm.nullable(),
  /** Each time that is known, by its own name. No rule here goes by how early or late one is. */
  times: z.object({
    noted: z.string().datetime(),
    read: timeForm,
    written: timeForm,
    signed: timeForm,
    signatureEnds: timeForm,
    sendStarted: timeForm,
    sendEnded: timeForm,
    block: timeForm,
  }),
});

/** One thing that became of an entry: what, why and when. Null in it says that a thing is not known, or that there is none. */
export type EntryEvent = z.infer<typeof eventForm>;
/** How an entry stands: what is said of it, and why. */
export type Standing = Omit<EntryEvent, 'times'>;
/** What stands in the place of what `send-entries` says of an entry, where that says nothing of it. */
export const UNSENT: Pick<Standing, 'commitment' | 'transactions' | 'block'> = { commitment: null, transactions: [], block: null };

const noteForm = z.object({
  version: z.literal(FILE_VERSION),
  entry: z.string(),
  /** The lines that stood beside the entry before a newer signature took their place, the oldest first. */
  olderSignatures: z.array(signedForm),
  /** The reason in the last that `send-entries` said of the entry, or null. The event of that pass can have another one. */
  lastOfSending: z.string().nullable().default(null),
  events: z.array(eventForm),
});
type Held = z.infer<typeof noteForm>;

const folderOf = (home: string): string => join(home, RECORDING_FOLDER);
const endedFolder = (home: string): string => join(folderOf(home), ENDED_FOLDER);

/** The names of all that has a proved end. */
export const endedNames = (home: string): ReadonlySet<string> =>
  new Set(namesIn(endedFolder(home)).filter((file) => file.endsWith(ENDING)).map((file) => file.slice(0, -ENDING.length)));

/** The commitment of the proved end that a name has: null where its file says none, and undefined where the name has no end. */
export function endedCommitment(home: string, name: string): string | null | undefined {
  const held = readHeld(join(endedFolder(home), `${name}${ENDING}`));
  if (held === null) return undefined;
  return held === 'damaged' ? null : (held.events.at(-1)?.commitment ?? null);
}

/** The reason of `send-entries` for an entry whose signature is none of its bytes. */
const NOT_SIGNED = 'NOT_SIGNED';
/** The reason of this program for an end that names another commitment than the signature does. */
const OTHER_COMMITMENT: RunFault = 'OTHER_COMMITMENT';
/** The reason of `send-entries` for an entry that was sent, once each signature that it had is past its end at a final block. */
const ATTEMPT_OVER = 'ATTEMPT_OVER';
/** The recorder's own refusal of a signature that is past its end. */
const SIGNATURE_EXPIRED = 'SignatureExpired';

/** All that became of one entry, as its own file holds it. A name of a file or a hash can stand for the entry. */
export class EntryNote {
  readonly #home: string;
  readonly #held: Held;
  /** Whether a file is there that cannot be read. It is left as it is, and only an end is kept, in a file of its own. */
  readonly #isDamaged: boolean;

  constructor(
    home: string,
    readonly name: string,
  ) {
    this.#home = home;
    const held = readHeld(join(folderOf(home), `${name}${ENDING}`));
    this.#isDamaged = held === 'damaged';
    this.#held = held === null || held === 'damaged' ? { version: FILE_VERSION, entry: name, olderSignatures: [], lastOfSending: null, events: [] } : held;
  }

  /** Whether `send-entries` last said that the signature is none of the entry's bytes. */
  get isNotSigned(): boolean {
    return this.#held.lastOfSending === NOT_SIGNED;
  }

  /** Whether the last that `send-entries` said shows that the signature is not the entry's: any other one is to take its place. */
  get hasOtherSignature(): boolean {
    return this.isNotSigned || this.#held.lastOfSending === OTHER_COMMITMENT;
  }

  /**
   * Whether the last signature is not the entry's, or is over: it is past its end and no transaction was signed with it, or
   * `send-entries` said that the attempt is over.
   */
  get needsNewSignature(): boolean {
    if (this.hasOtherSignature) return true;
    const { events } = this.#held;
    const lastSigned = events.map(({ event }) => event).lastIndexOf('signed');
    const since = events.slice(lastSigned + 1);
    const earlier = events.filter((event) => !since.includes(event)).flatMap(({ transactions }) => transactions);
    const isUnused = since.every(({ transactions }) => transactions.every((hash) => earlier.includes(hash)));
    return since.some(({ reason }) => reason === ATTEMPT_OVER || (reason === SIGNATURE_EXPIRED && isUnused));
  }

  /**
   * Why the entry is never signed, or null: by-hand refused its own bytes, or it was ever said to hold a secret. A reason
   * of by-hand has no sentence beside it. What the check of this program refused is checked again in each pass.
   */
  get neverSigned(): Standing | null {
    const refused = this.#held.events.find(({ reason, says }) => reason !== null && isOfItsBytes(reason) && (says === null || reason === HOLDS_SECRET));
    return refused === undefined ? null : { event: 'refused', reason: refused.reason, says: refused.says, ...UNSENT };
  }

  /** The last event of the entry where it says why the entry was not signed, or null. One of `send-entries` has the time at which that started. */
  get notSigned(): Standing | null {
    const last = this.#held.events.at(-1);
    return last !== undefined && last.reason !== null && last.times.sendStarted === null ? last : null;
  }

  /** Whether an event says more than the last one of the entry: for a signature, than the last signature. */
  isNew(event: EntryEvent): boolean {
    const { events } = this.#held;
    if (event.event === 'signed') return events.filter((each) => each.event === 'signed').at(-1)?.times.signatureEnds !== event.times.signatureEnds;
    const last = events.at(-1);
    return last === undefined || gistOf(last) !== gistOf(event);
  }

  /** Keeps an event. One that proves an end closes the entry's file and puts it among the ended ones. Throws when it is not on the disk. */
  add(event: EntryEvent): void {
    this.#held.events.push(event);
    if (!PROVED.some((proved) => proved === event.event)) return this.#keep();
    const file = `${this.name}${ENDING}`;
    createFile(join(endedFolder(this.#home), file), this.#text());
    if (!this.#isDamaged) rmSync(join(folderOf(this.#home), file), { force: true });
  }

  /**
   * Keeps the reason in what `send-entries` says of the entry, whatever the event of the pass is. A fault of the run, which
   * has a sentence beside it, says nothing of the entry, but for an end with another commitment. Throws when it is not on
   * the disk.
   */
  hear({ reason, says }: Standing): void {
    const isOfTheEntry = says === null || reason === OTHER_COMMITMENT;
    if (!isOfTheEntry || this.#isDamaged || reason === this.#held.lastOfSending) return;
    this.#held.lastOfSending = reason;
    this.#keep();
  }

  /** Keeps a signature's line that a newer one is about to replace. Throws when it is not on the disk. */
  keepOlder(signed: SignedLine): void {
    const { olderSignatures } = this.#held;
    if (olderSignatures.some(({ signature }) => signature === signed.signature)) return;
    olderSignatures.push(signed);
    this.#keep();
  }

  #keep(): void {
    if (this.#isDamaged) throw new Error(`the file ${this.name}${ENDING} in the folder ${RECORDING_FOLDER} cannot be read, and stays as it is`);
    replaceFile(join(folderOf(this.#home), `${this.name}${ENDING}`), this.#text());
  }

  #text(): string {
    return `${JSON.stringify(this.#held, null, INDENT)}\n`;
  }
}

const gistOf = ({ event, reason, transactions }: EntryEvent): string => JSON.stringify([event, reason, transactions]);

function readHeld(path: string): Held | 'damaged' | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'damaged';
  }
  return noteForm.safeParse(parsedJson(text)).data ?? 'damaged';
}
