import { join } from 'node:path';
import { z } from 'zod';
import { namesIn } from './agentsHome.js';
import { accountLabel, NOT_STARTED, runByHand, STOPPED, type ByHandEnd, type ByHandSetup } from './byHandRun.js';
import type { Said } from './entryCheck.js';
import { parsedJson } from './parsedJson.js';
import { BLOCK_HASH } from './publicBoard.js';

/** How long one run of `sign-entry` may last. */
export const SIGN_LIMIT_MS = 5 * 60_000;
/** How long one run of `send-entries` may last: it reads and waits for 10 minutes at the most, and the rest is a margin. */
export const SEND_LIMIT_MS = 20 * 60_000;

/** The account that sends every entry and pays for it. No entrant's account can have the same label. */
export const SENDER = 'entry-sender';
const senderFolder = (home: string): string => join(home, `send-${SENDER}`);
/** The folder in there, and the ending in it, of what `send-entries` keeps of each entry that it still has work with. */
const WORK = { folder: 'open', ending: '.json' } as const;

const NODE = 'POLYGON_RPC_URL';
/** The variables that the two commands get as they are. */
export const ENTRY_SETTINGS = [NODE, 'OSPEX_ENTRY_COST_CAP'] as const;

const SIGN_EXIT = { signed: 0, refused: 1 } as const;
const SEND_EXIT = { done: 0, refused: 1, stopped: 2 } as const;

/** The most characters of a name of by-hand's, such as a refusal's. */
const NAME_LENGTH = 40;
/** What by-hand writes in the place of a name for a refusal of the recorder that it cannot read. */
const UNREAD_REFUSAL = 'a refusal this tool cannot read';
const nameForm = z.literal(UNREAD_REFUSAL).transform(() => 'UNREAD_REFUSAL').or(z.string().max(NAME_LENGTH).regex(/^[A-Za-z][A-Za-z0-9_]*$/));
const addressForm = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hashForm = z.string().regex(BLOCK_HASH);
const numberForm = z.string().regex(/^[1-9][0-9]{0,15}$/);
const secondsForm = z.string().regex(/^[1-9][0-9]{0,11}$/);
const formatForm = z.string().regex(/^[a-z0-9.-]{1,64}$/);

/** A block as by-hand names one. */
export const blockForm = z.object({ number: numberForm, hash: hashForm, time: secondsForm });

/** The line of `sign-entry` for an entry that it signed: the file beside the entry holds it. */
export const signedForm = z.object({
  state: z.literal('signed'),
  refusal: z.null(),
  author: addressForm,
  game: numberForm,
  format: formatForm,
  commitment: hashForm,
  expiry: secondsForm,
  signature: z.string().regex(/^0x[0-9a-f]{130}$/),
  block: blockForm,
});
export type SignedLine = z.infer<typeof signedForm>;

const refusedForm = z.object({ state: z.literal('refused'), refusal: nameForm });

/** What an entry's line calls it: its file's name, the hash of its bytes, or its place where neither can be said. */
const calledForm = z.string().regex(/^(?:[a-z0-9-]{1,64}\.[1-9][0-9]{0,77}\.(?:moneyline|spread|total)|0x[0-9a-f]{64}|(?:entry|file) [1-9][0-9]{0,5})$/);
/** What stands for the name of an entry that cannot be said: its place among all that `send-entries` has. */
const placeAt = (place: number): string => `entry ${place}`;
export const isPlace = (entry: string): boolean => /^entry [1-9][0-9]*$/.test(entry);

/** The states that `send-entries` gives an entry. The first two are proved, each at the final block that its line names. */
export const PROVED = ['recorded', 'not recorded'] as const;
export const SEND_STATES = [...PROVED, 'sent', 'waiting', 'not known'] as const;
const isProved = (state: string): boolean => PROVED.some((proved) => proved === state);
/** What the line of a proved state has beside it: whose entry it is, and the final block. */
const PROOF_PARTS = ['author', 'game', 'format', 'commitment', 'block'] as const;

const sendLineForm = z
  .object({
    entry: calledForm,
    state: z.enum(SEND_STATES),
    reason: nameForm.nullable(),
    author: addressForm.nullable(),
    game: numberForm.nullable(),
    format: formatForm.nullable(),
    commitment: hashForm.nullable(),
    transactions: z.array(hashForm),
    block: blockForm.nullable(),
  })
  .refine((line) => !isProved(line.state) || PROOF_PARTS.every((part) => line[part] !== null), 'a proved state says whose entry it is, and its block');

/** What `send-entries` says of one entry. */
export type SendLine = z.infer<typeof sendLineForm>;

/** `complete` says whether the run read its own folder: nothing is proved before that. */
const sendResultForm = z
  .object({ state: z.enum(['done', 'refused', 'stopped']), refusal: nameForm.nullable(), complete: z.boolean(), entries: z.array(z.unknown()) })
  .refine(({ state, refusal }) => (state === 'done') === (refusal === null), 'a run has a refusal unless it came to its end');

/** An entry that is signed or sent: its file, its name without the ending, and what its bytes say. */
export interface EntryFile {
  path: string;
  name: string;
  said: Said;
}

/** An entry that is sent, with the commitment that its end is held to, or null where no signature of its bytes says one. */
export interface SentFile extends EntryFile {
  commitment: string | null;
}

/** Why a run gave no answer that can be used, by its name, and what that says. */
export const RUN_FAULTS = {
  SIGN_NOT_STARTED: 'sign-entry could not be started. The next pass signs the entry.',
  SIGN_STOPPED: 'sign-entry did not end in its time, and was stopped. The next pass signs the entry.',
  SIGN_LINE: 'The line of sign-entry cannot be used. The next pass signs the entry.',
  SEND_NOT_STARTED: 'send-entries could not be started. The next pass sends the entry.',
  SEND_STOPPED: 'send-entries did not end in its time, and was stopped. The next pass goes on with the entry.',
  SEND_LINE: 'What send-entries says of the entry cannot be used. The next pass asks it again.',
  OTHER_COMMITMENT: 'send-entries names another commitment for the entry than its signature does. The next pass has it signed again.',
} as const;
export type RunFault = keyof typeof RUN_FAULTS;

/** How a run of `sign-entry` ended: its line, the name of its refusal, or why it gave neither. */
export type SignEnd = { signed: SignedLine } | { refusal: string } | { fault: RunFault };

/** How a run of `send-entries` ended: what it says of each entry in its order, or why that cannot be used; or why it says nothing. */
export type SendEnd = { lines: (SendLine | RunFault)[] } | { fault: RunFault };

/** Whether a line of by-hand is about this entry: its author, its game and its format. */
export const isAbout = ({ author, game, format }: { author: string; game: string; format: string }, said: Said): boolean =>
  author.toLowerCase() === said.author && game === String(said.game.id) && format === said.format;

/** Whether a line of `send-entries` is of the entry that a signature is of: its commitment, its author, its game and its format. */
export const isOfSignature = (line: SendLine, signed: SignedLine): boolean =>
  (['commitment', 'author', 'game', 'format'] as const).every((part) => line[part]?.toLowerCase() === signed[part].toLowerCase());

/**
 * Whether `send-entries` may still have work that an earlier pass gave it. It keeps an entry in its own folder before it
 * sends anything for it, and until that has its end, so this is also known where nothing else says that the entry was given.
 * A folder that cannot be read may hold work.
 */
export function senderMayHaveWork(home: string): boolean {
  try {
    return namesIn(join(senderFolder(home), WORK.folder)).some((file) => file.endsWith(WORK.ending));
  } catch {
    return true;
  }
}

const inSilence = (): void => undefined;

/** Has the entrant's own account sign one entry. */
export async function runSignEntry(setup: ByHandSetup, entrant: string, { path, said }: EntryFile): Promise<SignEnd> {
  const end = await runByHand(
    setup,
    { command: 'sign-entry', label: accountLabel(entrant), args: [path], passwordSetting: 'OSPEX_ENTRY_PASSWORD_FILE', settings: {}, handedOn: [NODE] },
    inSilence,
  );
  if (end.problem !== null) return { fault: end.problem === STOPPED ? 'SIGN_STOPPED' : 'SIGN_NOT_STARTED' };
  const value = parsedJson(end.line);
  const signed = signedForm.safeParse(value);
  if (signed.success && end.exitCode === SIGN_EXIT.signed && isAbout(signed.data, said)) return { signed: signed.data };
  const refused = refusedForm.safeParse(value);
  if (refused.success && end.exitCode === SIGN_EXIT.refused) return { refusal: refused.data.refusal };
  return { fault: 'SIGN_LINE' };
}

/** Has the sender's account send these entries, and go on with those that it has from before. */
export async function runSendEntries(setup: ByHandSetup, entries: readonly SentFile[]): Promise<SendEnd> {
  const end = await runByHand(
    setup,
    {
      command: 'send-entries',
      label: SENDER,
      args: entries.map(({ path }) => path),
      passwordSetting: 'OSPEX_SENDER_PASSWORD_FILE',
      settings: { OSPEX_SENDER_STATE: senderFolder(setup.home) },
      handedOn: ENTRY_SETTINGS,
    },
    inSilence,
  );
  if (end.problem !== null) return { fault: end.problem === NOT_STARTED ? 'SEND_NOT_STARTED' : 'SEND_STOPPED' };
  return readSendResult(end, entries);
}

function readSendResult({ exitCode, line }: ByHandEnd, given: readonly SentFile[]): SendEnd {
  const result = sendResultForm.safeParse(parsedJson(line));
  if (!result.success || exitCode !== SEND_EXIT[result.data.state]) return { fault: 'SEND_LINE' };
  const canProve = result.data.state !== 'refused' && result.data.complete;
  return {
    lines: result.data.entries.map((each, at) => {
      const read = sendLineForm.safeParse(each).data;
      const file = given[at];
      if (read === undefined || (isProved(read.state) && !canProve)) return 'SEND_LINE';
      if (file === undefined) return read;
      if (!isOf(read, file, at + 1)) return 'SEND_LINE';
      const isOther = file.commitment !== null && read.commitment !== file.commitment;
      return isProved(read.state) && isOther ? 'OTHER_COMMITMENT' : read;
    }),
  };
}

/** Whether a line at the place of an entry that was given is that entry's. One that proves nothing may leave out whose it is. */
function isOf({ entry, author, game, format }: SendLine, { name, said }: EntryFile, place: number): boolean {
  if (entry !== name && entry !== placeAt(place)) return false;
  if (author === null || game === null || format === null) return true;
  return isAbout({ author, game, format }, said);
}
