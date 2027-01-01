import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { answersFolder, namesIn, RECORDING_FOLDER } from './agentsHome.js';
import { AnotherPass, homeFolder, mainOfByHand, NOTHING_RUN, openLock, PassStopped, refuseProviderKeys, withoutValues } from './byHandPass.js';
import type { ByHandSetup } from './byHandRun.js';
import { sha256Hex } from './canonical.js';
import { describeError, describeErrorWithStack } from './config.js';
import { printError, printLine } from './console.js';
import { createFile, OWNER_ONLY_FOLDER, replaceFile } from './durableFile.js';
import { ENTRANTS_FILE, readEntrants } from './entrants.js';
import { ENTRY_ENDING } from './entry.js';
import { checkEntry, ENTRY_FAULTS, pickOfFile, type EntryCheck, type EntryGrounds } from './entryCheck.js';
import { endedCommitment, endedNames, EntryNote, timeForm, UNSENT, type EntryEvent, type Standing } from './entryNotes.js';
import {
  isAbout,
  isOfSignature,
  isPlace,
  runSendEntries,
  runSignEntry,
  RUN_FAULTS,
  SEND_LIMIT_MS,
  senderMayHaveWork,
  SIGN_LIMIT_MS,
  signedForm,
  type EntryFile,
  type SendLine,
  type SignedLine,
} from './entryRuns.js';
import { kernelLock, type FileLock } from './kernelGuard.js';
import { parsedJson } from './parsedJson.js';
import type { PickName } from './pickName.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { FoundReasons, mayPass, type Signer } from './signReasons.js';

/**
 * What a pass gets from outside: its two outputs, its lock on a file, how long one run of each command may last, the
 * time now in milliseconds, a number by chance from 0 to below 1, and the file of the list of entrants.
 */
export interface RecordWorld {
  out: (line: string) => void;
  err: (line: string) => void;
  lock: (path: string) => FileLock;
  signLimitMs: number;
  sendLimitMs: number;
  clock: () => number;
  lot: () => number;
  entrants: string;
}

const COMMAND = 'record-entries';
const USAGE = `usage: yarn -s ${COMMAND}`;
/** The settings whose values are in no line. */
const HIDDEN_SETTINGS = ['OSPEX_AGENTS_HOME', 'OSPEX_TAKE_MAIN', 'POLYGON_RPC_URL'];
const SIGNED_ENDING = '.signed';
const DONE = 0;
const NOT_DONE = 1;

/** Each reason that this program gives itself, and what it says. The reasons that by-hand gives are in by-hand's README. */
const OWN_REASONS = {
  ...ENTRY_FAULTS,
  ...RUN_FAULTS,
  SIGNED_FILE: 'The file beside it that should hold its signature does not. It stays until a person takes it away. Then the next pass signs the entry.',
  ENTRY_CHANGED: "The entry's file has other bytes than the ones that were checked. The signature was not kept.",
  SIGNATURE_NOT_KEPT: 'Its signature could not be written to the disk. The next pass signs the entry.',
  UNEXPECTED: 'The pass met something that it does not know. The next pass tries again.',
} as const;

/** An entry that has no proved end, in one pass. */
interface OpenEntry {
  /** What its lines call it: its file's name without the ending, or the SHA-256 of a name of another form. */
  name: string;
  path: string;
  pick: PickName | null;
  note: EntryNote;
  check: EntryCheck;
  /** The signature that goes to `send-entries` in this pass, or null. */
  signed: SignedLine | null;
  /** The commitment that a proved end of the entry must have, or null where no signature of its bytes says one. */
  commitment: string | null;
  /** What holds the entry back before `send-entries`, or null. */
  held: Standing | null;
}

interface Run {
  world: RecordWorld;
  home: string;
  main: string;
  found: FoundReasons;
}

/** The start and the end of one run of `send-entries`, in milliseconds. */
interface SendTimes {
  started: number;
  ended: number;
}

/**
 * One pass: it holds each entry that has no proved end to what our own producers write, has its entrant's account sign
 * it, and has the sender's account send all that are signed. What is new of an entry goes to the entry's own file, and
 * is then printed. The exit code is 0 when the pass ran to its end, and when another one was running.
 */
export async function runRecordEntries(argv: readonly string[], given: RecordWorld): Promise<number> {
  const world = withoutValues(HIDDEN_SETTINGS, given);
  let lock: ReturnType<typeof openLock> | null = null;
  try {
    refuseProviderKeys(COMMAND);
    if (argv.length > 0) throw new PassStopped(`${USAGE}\n${NOTHING_RUN}`);
    const run: Run = { world, home: homeFolder(), main: mainOfByHand(), found: new FoundReasons() };
    if (openFiles(run.home).length === 0 && !senderMayHaveWork(run.home)) return DONE;
    mkdirSync(join(run.home, RECORDING_FOLDER), { recursive: true, mode: OWNER_ONLY_FOLDER });
    lock = openLock(world.lock, run.home, RECORDING_FOLDER);
    await passOver(run);
    return DONE;
  } catch (error) {
    world.err(error instanceof PassStopped ? error.message : describeErrorWithStack(error));
    return error instanceof AnotherPass ? DONE : NOT_DONE;
  } finally {
    lock?.release();
  }
}

const nameOf = (file: string): string => (pickOfFile(file) === null ? sha256Hex(file) : file.slice(0, -ENTRY_ENDING.length));

/** The files of the entries that have no proved end, in the order of their games' numbers. */
function openFiles(home: string): string[] {
  const ended = endedNames(home);
  const gameOf = (file: string): number => Number(pickOfFile(file)?.game ?? Infinity);
  return namesIn(answersFolder(home))
    .filter((file) => file.endsWith(ENTRY_ENDING) && !ended.has(nameOf(file)))
    .sort((one, other) => gameOf(one) - gameOf(other) || (one < other ? -1 : 1));
}

async function passOver(run: Run): Promise<void> {
  const grounds: EntryGrounds = { home: run.home, rows: readEntrants(run.world.entrants) };
  const entries = openFiles(run.home).map((file) => opened(run, grounds, file));
  for (const entry of inTurn(run, entries)) await signAlone(run, entry);
  await sendAll(run, entries);
}

/**
 * The entries in the order in which they are signed. Those that an earlier pass did not get signed for what may pass come
 * last and in an order by chance: one that fails each time is then not always before the same others.
 */
function inTurn(run: Run, entries: readonly OpenEntry[]): OpenEntry[] {
  const turnOf = ({ note: { notSigned } }: OpenEntry): number =>
    notSigned !== null && notSigned.reason !== null && mayPass(notSigned.reason) ? 1 + run.world.lot() : 0;
  return entries
    .map((entry) => ({ entry, turn: turnOf(entry) }))
    .sort((one, other) => one.turn - other.turn)
    .map(({ entry }) => entry);
}

const heldBy = (event: 'refused' | 'waiting', reason: keyof typeof OWN_REASONS): Standing => ({
  event,
  reason,
  says: OWN_REASONS[reason],
  ...UNSENT,
});

/** Holds back an entry whose work threw, and it alone. */
function holdBack(run: Run, entry: OpenEntry, error: unknown): void {
  entry.signed = null;
  entry.held = heldBy('waiting', 'UNEXPECTED');
  run.world.err(`${entry.name}: ${describeError(error)}`);
}

function opened(run: Run, grounds: EntryGrounds, file: string): OpenEntry {
  const name = nameOf(file);
  const entry: OpenEntry = {
    name,
    path: join(answersFolder(run.home), file),
    pick: pickOfFile(file),
    note: new EntryNote(run.home, name),
    check: { fault: null, said: null, bytes: null },
    signed: null,
    commitment: null,
    held: null,
  };
  try {
    entry.check = checkEntry(grounds, file);
    const { fault } = entry.check;
    if (fault !== null) entry.held = heldBy('refused', fault);
    if (fault === 'ENTRANTS_LIST' && typeof grounds.rows === 'string') entry.held = { ...heldBy('refused', fault), says: grounds.rows };
  } catch (error) {
    holdBack(run, entry, error);
  }
  return entry;
}

const signedPath = (path: string): string => `${path.slice(0, -ENTRY_ENDING.length)}${SIGNED_ENDING}`;

async function signAlone(run: Run, entry: OpenEntry): Promise<void> {
  const { check: { said }, pick, path, name } = entry;
  if (entry.held !== null || said === null || pick === null) return;
  try {
    await signWhereNeeded(run, entry, pick.entrant, { path, name, said });
    tellSigned(run, entry);
  } catch (error) {
    holdBack(run, entry, error);
  }
}

function tellSigned(run: Run, entry: OpenEntry): void {
  if (entry.signed === null) return;
  tell(run, entry.note, { event: 'signed', reason: null, says: null, ...UNSENT }, timesOf(run, entry, null, null));
}

/**
 * Finds the signature of an entry that passed its check, or has it made: where there is none, and where the one that is
 * there is over or is not the entry's.
 */
async function signWhereNeeded(run: Run, entry: OpenEntry, entrant: string, file: EntryFile): Promise<void> {
  const older = readSigned(file.path);
  if (older === 'no good' || (older !== null && !isAbout(older, file.said))) {
    entry.held = heldBy('refused', 'SIGNED_FILE');
    return;
  }
  entry.signed = older;
  entry.commitment = older === null || entry.note.isNotSigned ? null : older.commitment;
  tellSigned(run, entry);
  const { neverSigned, needsNewSignature } = entry.note;
  if (neverSigned !== null) {
    if (older === null) entry.held = neverSigned;
  } else if (older === null || needsNewSignature) await signOnce(run, entry, { entrant, said: file.said }, file, older);
}

/** Has an entry signed, unless this pass knows already why it would not be. */
async function signOnce(run: Run, entry: OpenEntry, signer: Signer, file: EntryFile, older: SignedLine | null): Promise<void> {
  entry.held = run.found.for(signer, entry.note.notSigned);
  if (entry.held !== null) return;
  await sign(run, entry, signer.entrant, file, older);
  if (entry.held !== null) run.found.add(signer, entry.held);
}

function readSigned(path: string): SignedLine | 'no good' | null {
  let text: string;
  try {
    text = readFileSync(signedPath(path), 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'no good';
  }
  return signedForm.safeParse(parsedJson(text)).data ?? 'no good';
}

/**
 * Has one entry signed, and keeps the signature where the file still has the bytes that were checked. An older one stays
 * until a longer one is there, or another one where the older one is not the entry's.
 */
async function sign(run: Run, entry: OpenEntry, entrant: string, file: EntryFile, older: SignedLine | null): Promise<void> {
  const setup: ByHandSetup = { main: run.main, home: run.home, limitMs: run.world.signLimitMs };
  const end = await runSignEntry(setup, entrant, file);
  if ('refusal' in end) entry.held = { event: 'refused', reason: end.refusal, says: null, ...UNSENT };
  else if ('fault' in end) entry.held = heldBy('waiting', end.fault);
  else if (entry.check.bytes?.equals(readFileSync(file.path)) !== true) {
    entry.signed = null;
    entry.held = heldBy('refused', 'ENTRY_CHANGED');
  } else {
    entry.commitment = end.signed.commitment;
    const isLonger = older === null || BigInt(end.signed.expiry) > BigInt(older.expiry);
    if (isLonger || (entry.note.hasOtherSignature && !isSameSignature(end.signed, older))) keepSigned(run, entry, end.signed, older);
  }
}

const isSameSignature = (one: SignedLine, other: SignedLine): boolean => one.signature === other.signature && one.commitment === other.commitment;

function keepSigned(run: Run, entry: OpenEntry, signed: SignedLine, older: SignedLine | null): void {
  const path = signedPath(entry.path);
  const text = `${JSON.stringify(signed)}\n`;
  try {
    if (older !== null) {
      entry.note.keepOlder(older);
      replaceFile(path, text);
    } else if (!createFile(path, text)) {
      entry.held = heldBy('refused', 'SIGNED_FILE');
      return;
    }
    entry.signed = signed;
  } catch (error) {
    entry.held = heldBy('waiting', 'SIGNATURE_NOT_KEPT');
    run.world.err(`${entry.name}: ${describeError(error)}`);
  }
}

/**
 * Has the signed entries sent, in one run, and says what is new of every open entry. Without a signed one it runs only
 * where `send-entries` may have work from before, such as a transaction that still needs its proof.
 */
async function sendAll(run: Run, entries: readonly OpenEntry[]): Promise<void> {
  const given = entries.flatMap((entry) => {
    const { signed, commitment, check: { said }, path, name } = entry;
    return signed !== null && said !== null ? [{ entry, file: { path, name, said, commitment } }] : [];
  });
  if (given.length === 0 && !senderMayHaveWork(run.home)) return entries.forEach((entry) => tellHeld(run, entry));

  const setup: ByHandSetup = { main: run.main, home: run.home, limitMs: run.world.sendLimitMs };
  const started = run.world.clock();
  const end = await runSendEntries(setup, given.map(({ file }) => file));
  const send: SendTimes = { started, ended: run.world.clock() };
  const lines = 'lines' in end ? end.lines : [];
  const fault = 'fault' in end ? end.fault : 'SEND_LINE';
  const others = new Set(lines.slice(given.length).filter((line): line is SendLine => typeof line !== 'string'));

  for (const [at, { entry }] of given.entries()) {
    const line = lines[at] ?? fault;
    tellSent(run, entry, typeof line === 'string' ? heldBy('waiting', line) : standingIn(line), send);
  }
  const names = new Set(given.map(({ entry }) => entry.name));
  for (const entry of entries.filter(({ name }) => !names.has(name))) {
    const line = lineOfWithheld(entry, [...others]);
    if (line === undefined) {
      tellHeld(run, entry);
      continue;
    }
    others.delete(line);
    tellSent(run, entry, standingIn(line), send);
  }
  tellOthers(run, [...others], new Set(entries.map(({ name }) => name)), send);
}

/**
 * The line of an entry that was not given, among those that `send-entries` has from before: the one of the signature that
 * is beside the entry. A name alone finds only a line with no commitment, which proves nothing.
 */
function lineOfWithheld({ name, path, check: { said } }: OpenEntry, lines: readonly SendLine[]): SendLine | undefined {
  const called = lines.filter(({ entry }) => entry === name || isPlace(entry));
  const signed = called.length === 0 ? null : readSigned(path);
  const isKnown = signed !== null && signed !== 'no good' && (said === null || isAbout(signed, said));
  return called.find((line) => {
    if (line.commitment === null) return line.entry === name;
    return isKnown && isOfSignature(line, signed);
  });
}

const standingIn = ({ state, reason, commitment, transactions, block }: SendLine): Standing => ({
  event: state,
  reason,
  says: null,
  commitment,
  transactions,
  block,
});

const tellHeld = (run: Run, entry: OpenEntry): void =>
  tell(run, entry.note, entry.held ?? heldBy('waiting', 'UNEXPECTED'), timesOf(run, entry, null, null));

/** Says how an entry stands after a run of `send-entries`. Where it waits there, what held it back before says more. */
function tellSent(run: Run, entry: OpenEntry, standing: Standing, send: SendTimes): void {
  hear(run, entry.note, standing);
  if (standing.event === 'waiting' && entry.held !== null) tellHeld(run, entry);
  else tell(run, entry.note, standing, timesOf(run, entry, send, standing));
}

/**
 * Says what `send-entries` says of what has no open entry's file here: an entry whose file was taken away, or a file of
 * its own that it cannot use.
 */
function tellOthers(run: Run, lines: readonly SendLine[], open: ReadonlySet<string>, send: SendTimes): void {
  for (const line of lines) {
    const name = nameOfOther(run, line, open);
    if (name === null || endedCommitment(run.home, name) !== undefined) continue;
    const [note, standing] = [new EntryNote(run.home, name), standingIn(line)];
    hear(run, note, standing);
    tell(run, note, standing, timesOf(run, null, send, standing));
  }
}

/**
 * What names an entry that has no open entry's file here. Its commitment does where its name is an open entry's or an ended
 * one's with another commitment, and where only a place stands for its name.
 */
function nameOfOther(run: Run, { entry, commitment }: SendLine, open: ReadonlySet<string>): string | null {
  if (open.has(entry)) return commitment;
  if (isPlace(entry)) return commitment ?? entry;
  const ended = endedCommitment(run.home, entry) ?? commitment;
  return ended === commitment ? entry : commitment;
}

/** Keeps what `send-entries` says of an entry. Where that cannot be kept, the next pass goes by what it said before. */
function hear(run: Run, note: EntryNote, standing: Standing): void {
  try {
    note.hear(standing);
  } catch (error) {
    run.world.err(`${note.name}: what send-entries says is not on the disk: ${describeError(error)}`);
  }
}

/** Keeps an event and then prints it, when it says more than the last one of its entry. One that cannot be kept is new again in the next pass. */
function tell(run: Run, note: EntryNote, standing: Standing, times: EntryEvent['times']): void {
  const event: EntryEvent = { ...standing, times };
  if (!note.isNew(event)) return;
  try {
    note.add(event);
  } catch (error) {
    run.world.err(`${note.name}: the next line is not on the disk, so the next pass says it again: ${describeError(error)}`);
  }
  run.world.out(JSON.stringify({ entry: note.name, ...event }));
}

/** A time as a line holds it, or null where it is not known or no line can hold it. */
const timeOf = (ms: number | null): string | null => (ms === null ? null : (timeForm.safeParse(new Date(ms).toISOString()).data ?? null));
const secondsOf = (seconds: string | number | undefined): number | null => (seconds === undefined ? null : Number(seconds) * MS_PER_SECOND);

/** When a plain file was last written, or null where that cannot be read. A link is not followed. */
function lastWritten(path: string): number | null {
  try {
    const file = lstatSync(path);
    return file.isFile() ? file.mtimeMs : null;
  } catch {
    return null;
  }
}

function timesOf(run: Run, entry: OpenEntry | null, send: SendTimes | null, standing: Standing | null): EntryEvent['times'] {
  const signed = entry?.signed ?? null;
  return {
    noted: new Date(run.world.clock()).toISOString(),
    read: timeOf(secondsOf(entry?.check.said?.read.time)),
    written: timeOf(entry === null ? null : lastWritten(entry.path)),
    signed: timeOf(entry === null || signed === null ? null : lastWritten(signedPath(entry.path))),
    signatureEnds: timeOf(secondsOf(signed?.expiry)),
    sendStarted: timeOf(send?.started ?? null),
    sendEnded: timeOf(send?.ended ?? null),
    block: timeOf(secondsOf(standing?.block?.time)),
  };
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runRecordEntries(process.argv.slice(2), {
    out: printLine,
    err: printError,
    lock: kernelLock,
    signLimitMs: SIGN_LIMIT_MS,
    sendLimitMs: SEND_LIMIT_MS,
    clock: Date.now,
    lot: Math.random,
    entrants: ENTRANTS_FILE,
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      printError(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
