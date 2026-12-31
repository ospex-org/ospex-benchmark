import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from '../canonical.js';
import type { EntrantRow } from '../entrants.js';
import type { FileLock } from '../kernelGuard.js';
import { MODEL_ENTRANTS } from '../modelEntrants.js';
import { runRecordEntries } from '../recordEntriesMain.js';
import { OLD_ASKS } from './askBench.js';
import { Bench, CAPTURED_AT_MS, EVERY_ROW, fileLock, TEST_AUTHOR, type Call } from './picksBench.js';

const SOURCE = fileURLToPath(new URL('../', import.meta.url));
const ASKED = 'made-up-model';
const LONG_LIMIT_MS = 60_000;
const POLL_MS = 20;
/** How long a signature is with its `0x` left out. */
const SIGNATURE_DIGITS = 130;

/** The entrant of a model that the cases use. Its made-up asks stand under the address of the formats' examples. */
export const MODEL = MODEL_ENTRANTS[0] as string;

/** The game of the captured board in which both the six rules and the made-up model have entries, with its two markets. */
export const GAME = '778';
/** Its two entries of the model. */
export const MODEL_ENTRIES = [`${MODEL}.${GAME}.moneyline`, `${MODEL}.${GAME}.total`];
/** One entry of a rule in it. */
export const HOME_ENTRY = `baseline-home.${GAME}.moneyline`;
export const OVER_ENTRY = `baseline-over.${GAME}.total`;

/** The list of entrants of these cases: the six rules, and the model in the place of the person. */
export const ROWS: readonly EntrantRow[] = [
  ...EVERY_ROW.filter(({ address }) => address !== TEST_AUTHOR),
  { entrant: MODEL, address: TEST_AUTHOR, first: 1, last: null },
];

/** The files and folders of a bench are written by their owner alone, as the pass asks of a home folder, whoever runs the cases. */
const OWNER_ALONE_WRITES = 0o022;
process.umask(OWNER_ALONE_WRITES);

/** The end of a made-up signature, in seconds, and a later one: the starts of a made-up game. */
export const FIRST_END = '1798412400';
export const LATER_END = '1798416000';
/** The block of a made-up proof, and its time as a line has it. */
export const PROOF = { number: '99800000', hash: `0x${'b1'.repeat(32)}`, time: '1798400000' };
export const PROOF_TIME = new Date(Number(PROOF.time) * 1000).toISOString();
/** A made-up transaction. */
export const TRANSACTION = `0x${'7a'.repeat(32)}`;

/** How the stand-in answers one command: a text in the place of its line, another exit code, words on stderr, a line that does not come, an end that does not come after it. */
interface Answer {
  text?: string;
  code?: number;
  words?: string;
  holds?: boolean;
  lingers?: boolean;
}

/** How the stand-in for `sign-entry` answers for one entry. Without anything it signs it. */
export interface SignAnswer extends Answer {
  refusal?: string;
  expiry?: string;
  /** The bytes that it finds in the entry's file and signs, where those are others than the pass finds there. */
  finds?: string;
  /** Fields of its line that differ, and other bytes that it puts in the entry's file as someone else would; null takes the file away. */
  over?: Record<string, unknown>;
  writes?: string | null;
}

/**
 * How the stand-in for `send-entries` answers: fields of the result, of each entry's line by its name, and lines of entries
 * that it was not given. With `keeps` it has those from its own folder, where it keeps each entry until its proved end was
 * in the lines of two runs, as `send-entries` does. It holds the signature beside an entry to the entry's bytes, as
 * `send-entries` does: without one that fits, or one from before in its folder, the entry is `NOT_SIGNED`, whatever its line
 * would say, unless a final block settles it already. A run that is refused looks at no signature.
 */
export interface SendAnswer extends Answer {
  keeps?: boolean;
  over?: Record<string, unknown>;
  each?: Record<string, unknown>;
  entries?: Record<string, Record<string, unknown> | string | null>;
  left?: Record<string, unknown>[];
  /** The names of the entries that a final block settles, with no transaction of this run. */
  settled?: string[];
}

export interface Answers {
  sign?: Record<string, SignAnswer>;
  send?: SendAnswer;
}

/** Names every entry that has no answer of its own. */
export const EACH = '*';

const STAND_IN = `
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const argv = process.argv.slice(2);
const [command, label, ...rest] = argv;
const files = rest.slice(0, rest.indexOf('--keystores'));
const folder = path.join(__dirname, 'calls');
const number = fs.readdirSync(folder).length;
const beside = path.join(__dirname, 'call.new');
fs.writeFileSync(beside, JSON.stringify({ execArgv: process.execArgv, argv, env: process.env, kept: null }));
fs.renameSync(beside, path.join(folder, String(number).padStart(4, '0') + '.json'));
const answers = JSON.parse(fs.readFileSync(path.join(__dirname, 'answers.json'), 'utf8'));
const nameOf = (file) => path.basename(file, '.entry');
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
const read = (file, text = fs.readFileSync(file, 'utf8')) => {
  const { author, game, format } = JSON.parse(text);
  return { text, author: '0x' + author.slice(2).toUpperCase(), game: String(game.id), format, commitment: '0x' + hashOf('commitment ' + text) };
};
const signatureOver = (text, expiry) => '0x' + hashOf(text + expiry).repeat(3).slice(0, 130);
function isSigned(file, text) {
  try {
    const { expiry, signature } = JSON.parse(fs.readFileSync(file.replace(/\\.entry$/, '.signed'), 'utf8'));
    return signature === signatureOver(text, expiry);
  } catch {
    return false;
  }
}
function sign() {
  const [file] = files;
  const answer = (answers.sign ?? {})[nameOf(file)] ?? (answers.sign ?? {})['${EACH}'] ?? {};
  const said = { author: null, game: null, format: null, commitment: null, expiry: null, signature: null, block: null };
  if (answer.refusal !== undefined) return { answer, code: 1, line: { state: 'refused', refusal: answer.refusal, ...said, ...answer.over } };
  const { text, ...entry } = read(file, answer.finds);
  const expiry = answer.expiry ?? '${FIRST_END}';
  const signature = signatureOver(text, expiry);
  if (answer.writes === null) fs.rmSync(file);
  else if (answer.writes !== undefined) fs.writeFileSync(file, answer.writes);
  const block = { number: '99793900', hash: '0x' + 'ab'.repeat(32), time: '1798396400' };
  return { answer, code: 0, line: { state: 'signed', refusal: null, ...entry, expiry, signature, block, ...answer.over } };
}
const workFile = (commitment) => path.join(process.env.OSPEX_SENDER_STATE, 'open', commitment + '.json');
function moveSaid() {
  const endedOnes = path.join(process.env.OSPEX_SENDER_STATE, 'ended');
  fs.mkdirSync(endedOnes, { recursive: true });
  for (const { state, commitment } of line.entries) {
    if (!/recorded/.test(state) || !fs.existsSync(workFile(commitment))) continue;
    const endedOne = path.join(endedOnes, commitment + '.json');
    if (fs.existsSync(endedOne)) fs.rmSync(workFile(commitment));
    else fs.copyFileSync(workFile(commitment), endedOne);
  }
}
function keptOnes() {
  const work = path.dirname(workFile(''));
  return fs.existsSync(work) ? fs.readdirSync(work).sort().map((file) => JSON.parse(fs.readFileSync(path.join(work, file), 'utf8'))) : [];
}
function send() {
  const answer = answers.send ?? {};
  const own = answer.entries ?? {};
  const settled = answer.settled ?? [];
  const lineOf = (name, entry, signed) => {
    if (typeof own[name] === 'string' || own[name] === null) return own[name];
    if (!signed && !settled.includes(name) && answer.over?.state !== 'refused') return { entry: name, state: 'waiting', reason: 'NOT_SIGNED', ...entry, transactions: [], block: null };
    const line = { entry: name, state: 'recorded', reason: null, ...entry, transactions: ['${TRANSACTION}'], block: ${JSON.stringify(PROOF)} };
    const over = { ...answer.each, ...own[name] };
    if (over.state !== undefined && !/recorded/.test(over.state) && over.block === undefined) over.block = null;
    return { ...line, ...over };
  };
  const commitments = files.map((file) => read(file).commitment);
  const kept = answer.keeps ? keptOnes() : [];
  const before = kept.filter(({ entry }) => !commitments.includes(entry.commitment));
  const given = files.map((file) => {
    const { text, ...entry } = read(file);
    const name = nameOf(file);
    const signed = isSigned(file, text) || kept.some((one) => one.entry.commitment === entry.commitment && one.signed);
    if (answer.keeps) {
      fs.mkdirSync(path.dirname(workFile('')), { recursive: true });
      fs.writeFileSync(workFile(entry.commitment), JSON.stringify({ name, entry, signed }));
    }
    return lineOf(name, entry, signed);
  });
  const left = answer.left ?? before.map(({ name, entry, signed }) => lineOf(name, entry, signed));
  const result = { state: 'done', refusal: null, sender: '0x' + '9'.repeat(40), complete: true, entries: [...given, ...left], ...answer.over };
  return { answer, code: { done: 0, refused: 1, stopped: 2 }[result.state], line: result };
}
const { answer, code, line } = command === 'sign-entry' ? sign() : command === 'send-entries' ? send() : { answer: {}, code: 9, line: {} };
if (answer.words !== undefined) process.stderr.write(answer.words + '\\n');
function end() {
  process.exitCode = answer.code ?? code;
  process.stdout.write((answer.text ?? JSON.stringify(line)) + '\\n');
  if (answer.keeps) moveSaid();
  if (answer.lingers) waitTo(() => undefined);
}
function waitTo(then) {
  setTimeout(() => process.exit(9), ${LONG_LIMIT_MS}).unref();
  const look = () => (fs.existsSync(path.join(__dirname, 'release')) ? then() : setTimeout(look, ${POLL_MS}));
  look();
}
if (answer.holds) waitTo(end);
else end();
`;

/** One line that a pass printed. */
export interface Line {
  entry: string;
  event: string;
  reason: string | null;
  says: string | null;
  commitment: string | null;
  transactions: string[];
  block: Record<string, string> | null;
  times: Record<string, string | null>;
}

/** How one pass ended, and what it wrote. */
export interface RecordEnd {
  code: number;
  out: Line[];
  err: string[];
}

interface Over {
  argv?: string[];
  lock?: (path: string) => FileLock;
  signLimitMs?: number;
  sendLimitMs?: number;
}

/** What became of an entry in a pass, in short: its name, the event, and the reason or null. */
export const gist = ({ out }: RecordEnd): [string, string, string | null][] => out.map(({ entry, event, reason }) => [entry, event, reason]);

/** What became of one entry in a pass, in short. */
export const gistOf = (end: RecordEnd, name: string): [string, string | null][] =>
  gist(end).flatMap(([entry, event, reason]): [string, string | null][] => (entry === name ? [[event, reason]] : []));

/** A bench of the picks whose home folder has entries that our own producers wrote, with a stand-in for the two commands of by-hand on entries. */
export class RecordBench {
  readonly answersFolder: string;
  /** What the pass says of the time, in milliseconds. */
  clock = (): number => CAPTURED_AT_MS;
  /** What the pass draws for an entry, from 0 to below 1. */
  lot = (): number => 0;

  private constructor(readonly bench: Bench) {
    this.answersFolder = join(bench.home, 'answers');
  }

  /** Runs a case on a bench of its own with these entries alone, and takes the bench away after it. */
  static async use(names: readonly string[], body: (bench: RecordBench) => Promise<void>): Promise<void> {
    await Bench.use(async (bench) => {
      const own = new RecordBench(bench);
      await own.makeEntries(names);
      writeFileSync(bench.main, STAND_IN);
      own.answers({});
      await body(own);
    });
  }

  /** Has the rules' own command and a made-up ask write every entry of the games in these names, and leaves the ones that are named. */
  private async makeEntries(names: readonly string[]): Promise<void> {
    this.bench.lists(ROWS);
    const games = [...new Set(names.map((name) => name.split('.')[1] ?? ''))];
    for (const game of games) assert.equal((await this.bench.run(['--game', game])).code, 0);
    mkdirSync(join(this.answersFolder, 'public'), { recursive: true });
    for (const file of readdirSync(OLD_ASKS).filter((each) => games.some((game) => each.startsWith(`${ASKED}.${game}.`)))) {
      const folder = file.endsWith('.entry') ? this.answersFolder : join(this.answersFolder, 'public');
      copyFileSync(join(OLD_ASKS, file), join(folder, file.replace(ASKED, MODEL)));
    }
    for (const name of Object.keys(this.entries()).filter((each) => !names.includes(each))) this.remove(`${name}.entry`);
    assert.deepEqual(Object.keys(this.entries()).sort(), [...names].sort());
  }

  /** Takes a file out of the folder of the entries, as a person does. */
  remove(file: string): void {
    const away = join(this.bench.root, 'away');
    mkdirSync(away, { recursive: true });
    renameSync(join(this.answersFolder, file), join(away, file));
  }

  /** One of the two folders of what `send-entries` keeps: of the entries that it still has work with, or of the proved ones. */
  senderFolder(folder: 'open' | 'ended'): string {
    return join(this.bench.home, 'send-entry-sender', folder);
  }

  /** How many entries are in each of the two, the ones with work first. */
  senderHas(): [number, number] {
    const inFolder = (folder: 'open' | 'ended'): number => (existsSync(this.senderFolder(folder)) ? readdirSync(this.senderFolder(folder)).length : 0);
    return [inFolder('open'), inFolder('ended')];
  }

  /** What the stand-in answers from now on. */
  answers(answers: Answers): void {
    writeFileSync(join(this.bench.root, 'answers.json'), JSON.stringify(answers));
  }

  /** Every entry that is kept, by its name without the ending. */
  entries(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.bench.entries()).map(([file, text]) => [file.replace(/\.entry$/, ''), text]));
  }

  entryPath(name: string): string {
    return join(this.answersFolder, `${name}.entry`);
  }

  signedPath(name: string): string {
    return join(this.answersFolder, `${name}.signed`);
  }

  /** The line beside an entry, or null where there is none. */
  signed(name: string): Record<string, unknown> | null {
    return existsSync(this.signedPath(name)) ? (JSON.parse(readFileSync(this.signedPath(name), 'utf8')) as Record<string, unknown>) : null;
  }

  /** The whole line of an entry that a final block proves, as `send-entries` writes one of the entry's bytes, with fields of its own. */
  proofOf(name: string, own: Record<string, unknown> = {}): Record<string, unknown> {
    const text = readFileSync(this.entryPath(name), 'utf8');
    const { author, game, format } = JSON.parse(text) as { author: string; game: { id: number }; format: string };
    const commitment = `0x${sha256Hex(`commitment ${text}`)}`;
    return { entry: name, state: 'recorded', reason: null, author, game: String(game.id), format, commitment, transactions: [], block: PROOF, ...own };
  }

  /** The line beside an entry, as `sign-entry` would write it for the entry's bytes with another end. */
  signedUntil(name: string, expiry: string): Record<string, unknown> {
    const digits = sha256Hex(`${readFileSync(this.entryPath(name), 'utf8')}${expiry}`);
    return { ...this.signed(name), expiry, signature: `0x${digits.repeat(3).slice(0, SIGNATURE_DIGITS)}` };
  }

  /** The names of all that has a proved end. */
  endedOnes(): string[] {
    const folder = join(this.bench.home, 'recording', 'ended');
    return existsSync(folder) ? readdirSync(folder).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -'.json'.length)).sort() : [];
  }

  /** Puts a value in the place of a field of an entry, in the one way that an entry is written. */
  change(name: string, from: string, to: string): void {
    const text = readFileSync(this.entryPath(name), 'utf8');
    assert.equal(text.split(from).length, 2, `${from} is there once in ${name}`);
    writeFileSync(this.entryPath(name), text.replace(from, () => to));
  }

  /** What is kept of an entry, whether it has a proved end or not. */
  note(name: string): { entry: string; olderSignatures: Record<string, unknown>[]; events: Line[] } {
    const file = [join('ended', `${name}.json`), `${name}.json`].map((path) => join(this.bench.home, 'recording', path)).find((path) => existsSync(path));
    assert.ok(file, `there is a file of ${name}`);
    return JSON.parse(readFileSync(file, 'utf8')) as ReturnType<RecordBench['note']>;
  }

  /** Every file under the home folder with its bytes and the time of its last change, by its path with plain slashes. */
  files(): Record<string, string> {
    const under = readdirSync(this.bench.home, { recursive: true }).map((path) => join(this.bench.home, String(path)));
    const plain = under.filter((path) => lstatSync(path).isFile()).sort();
    return Object.fromEntries(
      plain.map((path) => [relative(this.bench.home, path).replaceAll('\\', '/'), `${lstatSync(path).mtimeMs} ${readFileSync(path, 'latin1')}`]),
    );
  }

  /** The files of the entries, but for each one in which the stand-in itself is to write. */
  private entryFiles(): Record<string, string> {
    const { sign = {} } = JSON.parse(readFileSync(join(this.bench.root, 'answers.json'), 'utf8')) as Answers;
    const mayChange = Object.entries(sign).flatMap(([name, { writes }]) => (writes === undefined ? [] : [`answers/${name}.entry`]));
    return Object.fromEntries(Object.entries(this.files()).filter(([path]) => path.endsWith('.entry') && !mayChange.includes(path)));
  }

  /** One pass in this process. After each one the files of the entries are held to what they were before it. */
  async pass({ argv = [], lock = fileLock, signLimitMs = LONG_LIMIT_MS, sendLimitMs = LONG_LIMIT_MS }: Over = {}): Promise<RecordEnd> {
    const out: string[] = [];
    const err: string[] = [];
    const before = this.entryFiles();
    const code = await this.bench.within(() =>
      runRecordEntries(argv, {
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        lock,
        signLimitMs,
        sendLimitMs,
        clock: () => this.clock(),
        lot: () => this.lot(),
        entrants: this.bench.entrants,
      }),
    );
    assert.deepEqual(this.entryFiles(), before);
    return { code, out: out.map((line) => JSON.parse(line) as Line), err };
  }

  /** Every run of the stand-in so far. */
  calls(): Call[] {
    return this.bench.calls();
  }

  /** The names of the entries that `sign-entry` was asked to sign, in order. */
  signedFor(): string[] {
    return this.calls().filter(({ argv }) => argv[0] === 'sign-entry').map(({ argv }) => nameIn(argv[2]));
  }

  /** The names of the entries that each run of `send-entries` was given, in order. */
  sentOnes(): string[][] {
    return this.calls().filter(({ argv }) => argv[0] === 'send-entries').map(({ argv }) => argv.slice(2, argv.indexOf('--keystores')).map(nameIn));
  }

  /** The command itself, in a process of its own, with the system's lock and this repo's list of entrants. */
  command(): ChildProcess {
    return this.bench.start(join(SOURCE, 'recordEntriesMain.ts'), []);
  }

  /** A pass in a process of its own, with the tests' lock and this bench's list of entrants. */
  passInItsOwnProcess(): ChildProcess {
    this.bench.environment = { ...this.bench.environment, RECORD_ENTRANTS: this.bench.entrants };
    return this.bench.start(join(SOURCE, 'testFixtures', 'recordPassWorker.ts'), []);
  }
}

const nameIn = (path = ''): string => path.replace(/^.*[\\/]/, '').replace(/\.entry$/, '');
