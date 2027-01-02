import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PROVIDER_KEY_VARS } from './config.js';
import { SEND_LIMIT_MS, SIGN_LIMIT_MS } from './entryRuns.js';
import { kernelLock } from './kernelGuard.js';
import { CAPTURED_AT_MS, ended, ENDPOINTS, RULE_ADDRESSES, until, type Call } from './testFixtures/picksBench.js';
import {
  EACH,
  FIRST_END,
  GAME,
  gist,
  gistOf,
  HOME_ENTRY,
  LATER_END,
  MODEL,
  MODEL_ENTRIES,
  OVER_ENTRY,
  PROOF,
  PROOF_TIME,
  RecordBench,
  ROWS,
  TRANSACTION,
  type Answers,
  type RecordEnd,
  type SendAnswer,
  type SignAnswer,
} from './testFixtures/recordBench.js';
import { isFileModule, namesIt, outsideModulesOf, reachedFrom, unnamedIn, unreadIn, type SourceRead } from './testFixtures/sourceReader.js';
import { startLine } from './testFixtures/unitLine.js';

const SOURCE = dirname(fileURLToPath(import.meta.url));
const [MODEL_MONEYLINE, MODEL_TOTAL] = MODEL_ENTRIES as [string, string];
const AWAY_ENTRY = `baseline-away.${GAME}.moneyline`;
const THREE = [HOME_ENTRY, MODEL_MONEYLINE, MODEL_TOTAL];
const EARLIER_END = String(Number(FIRST_END) - 1);
const OTHER_TRANSACTION = `0x${'8b'.repeat(32)}`;
/** A made-up address that no entrant of these cases has. */
const NOBODY = `0x${'d'.repeat(40)}`;
const NOTHING: RecordEnd = { code: 0, out: [], err: [] };
const linuxOnly = { skip: process.platform === 'linux' ? false : 'this system has no flock' };

const recordedIn = (end: RecordEnd): string[] => end.out.filter(({ event }) => event === 'recorded').map(({ entry }) => entry).sort();
const without = (name: string): string[] => THREE.filter((each) => each !== name).sort();
const WAITS: Record<string, unknown> = { state: 'waiting', reason: 'SHORT_OF_POL', transactions: [], block: null };

test('one pass: each entry is signed by its own account and all are sent in one run by the sender, each with the settings that by-hand names and no other', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.bench.environment = { ...ENDPOINTS, OSPEX_ENTRY_COST_CAP: '0.05', A_MARKED_VARIABLE: 'a-made-up-value', NODE_OPTIONS: '--no-warnings' };
    const { home } = bench.bench;
    const texts = bench.entries();
    const end = await bench.pass();
    assert.deepEqual([end.code, end.err], [0, []]);
    assert.deepEqual(gist(end).sort(), THREE.flatMap((name) => [[name, 'recorded', null], [name, 'signed', null]]).sort());

    const keystores = ['--keystores', join(home, 'agents-keystores')];
    const calls = bench.calls();
    assert.deepEqual(
      calls.map(({ argv }) => argv),
      [
        ['sign-entry', 'ospex-baseline-home', bench.entryPath(HOME_ENTRY), ...keystores],
        ...[MODEL_MONEYLINE, MODEL_TOTAL].map((name) => ['sign-entry', `ospex-${MODEL}`, bench.entryPath(name), ...keystores]),
        ['send-entries', 'entry-sender', ...THREE.map((name) => bench.entryPath(name)), ...keystores],
      ],
    );
    assert.deepEqual(settingsOf(calls[0]), { POLYGON_RPC_URL: ENDPOINTS.POLYGON_RPC_URL, OSPEX_ENTRY_PASSWORD_FILE: join(home, 'secrets', 'ospex-baseline-home.password') });
    assert.deepEqual(settingsOf(calls[3]), {
      POLYGON_RPC_URL: ENDPOINTS.POLYGON_RPC_URL,
      OSPEX_ENTRY_COST_CAP: '0.05',
      OSPEX_SENDER_PASSWORD_FILE: join(home, 'secrets', 'entry-sender.password'),
      OSPEX_SENDER_STATE: join(home, 'send-entry-sender'),
    });

    assert.deepEqual(bench.entries(), texts);
    for (const name of THREE) {
      const { author } = JSON.parse(texts[name] ?? '') as { author: string };
      const signed = bench.signed(name);
      assert.deepEqual([signed?.state, String(signed?.author).toLowerCase(), signed?.game, signed?.expiry], ['signed', author, GAME, FIRST_END], name);
      assert.deepEqual(bench.note(name).events.map(({ event }) => event), ['signed', 'recorded'], name);
    }
    assert.deepEqual(readdirSync(join(home, 'recording')), ['ended']);
  }));

const NAMES_WINDOWS_ADDS = [
  'HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PATH', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
];

/** What the stand-in had in its environment, but for what the system adds. */
function settingsOf(call: Call | undefined): Record<string, string> {
  const added = process.platform === 'win32' ? NAMES_WINDOWS_ADDS : [];
  return Object.fromEntries(Object.entries(call?.env ?? {}).filter(([name]) => !added.includes(name.toUpperCase())));
}

test('a pass with nothing open runs nothing, writes nothing, takes no lock and says nothing', () =>
  RecordBench.use(THREE, async (bench) => {
    const noLock = (): never => {
      throw new Error('the lock was asked for');
    };
    await bench.pass();
    const [files, runs] = [bench.files(), bench.calls().length];
    assert.deepEqual(await bench.pass({ lock: noLock }), NOTHING);
    assert.deepEqual([bench.files(), bench.calls().length], [files, runs]);

    rmSync(bench.bench.home, { recursive: true });
    mkdirSync(bench.bench.home);
    assert.deepEqual(await bench.pass({ lock: noLock }), NOTHING);
    assert.deepEqual([readdirSync(bench.bench.home), bench.calls().length], [[], runs]);
  }));

test('a line for an event and none for a pass: an entry that waits, is sent and is recorded has one line for each, with the times that are known', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    const [first, second, third] = [CAPTURED_AT_MS + 60_000, CAPTURED_AT_MS + 120_000, CAPTURED_AT_MS + 180_000];
    const at = (ms: number): string => new Date(ms).toISOString();
    const stands = (own: Record<string, unknown>): void => bench.answers({ send: { entries: { [HOME_ENTRY]: own } } });

    bench.clock = () => first;
    stands(WAITS);
    const waiting = await bench.pass();
    assert.deepEqual(gist(waiting), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'waiting', 'SHORT_OF_POL']]);
    const [signed, waits] = waiting.out;
    assert.deepEqual(signed?.times, { ...waits?.times, sendStarted: null, sendEnded: null });
    assert.equal(waits?.times.read, new Date(1798396369000).toISOString());
    assert.equal(waits?.times.signatureEnds, new Date(Number(FIRST_END) * 1000).toISOString());
    assert.ok(Date.parse(waits?.times.written ?? '') <= Date.parse(waits?.times.signed ?? ''), 'the entry was written before it was signed');
    assert.deepEqual([waits?.times.noted, waits?.times.sendStarted, waits?.times.sendEnded, waits?.times.block], [at(first), at(first), at(first), null]);
    assert.deepEqual(await bench.pass(), NOTHING);

    bench.clock = () => second;
    stands({ state: 'sent' });
    const sent = await bench.pass();
    assert.deepEqual([gist(sent), sent.out[0]?.transactions, sent.out[0]?.block], [[[HOME_ENTRY, 'sent', null]], [TRANSACTION], null]);
    assert.deepEqual(await bench.pass(), NOTHING);
    stands({ state: 'sent', transactions: [TRANSACTION, OTHER_TRANSACTION] });
    assert.deepEqual((await bench.pass()).out[0]?.transactions, [TRANSACTION, OTHER_TRANSACTION]);

    bench.clock = () => third;
    stands({ transactions: [TRANSACTION, OTHER_TRANSACTION] });
    const [recorded, ...more] = (await bench.pass()).out;
    assert.deepEqual([recorded?.event, recorded?.block, recorded?.times.block, more], ['recorded', PROOF, PROOF_TIME, []]);
    assert.deepEqual([recorded?.times.sendStarted, recorded?.times.sendEnded], [at(third), at(third)]);
    assert.deepEqual(bench.note(HOME_ENTRY).events.map(({ event }) => event), ['signed', 'waiting', 'sent', 'sent', 'recorded']);
    assert.deepEqual(bench.signedFor(), [HOME_ENTRY]);
    assert.deepEqual(await bench.pass(), NOTHING);
  }));

test('an entry that ends as not recorded has its line, is closed, and is not sent again', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ send: { entries: { [HOME_ENTRY]: { state: 'not recorded', transactions: [] } } } });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY).at(-1), recordedIn(end)], [['not recorded', null], without(HOME_ENTRY)]);
    const runs = bench.calls().length;
    assert.deepEqual([await bench.pass(), bench.calls().length], [NOTHING, runs]);
  }));

const SIGN_FAULTS: Record<string, { answer: SignAnswer; event: string; reason: string }> = {
  'the node was silent': { answer: { refusal: 'NODE_SILENT' }, event: 'refused', reason: 'NODE_SILENT' },
  'by-hand gives a name that this program does not know': { answer: { refusal: 'constructor' }, event: 'refused', reason: 'constructor' },
  'the line is no JSON': { answer: { text: 'something else' }, event: 'waiting', reason: 'SIGN_LINE' },
  'there is no line': { answer: { text: '', code: 1 }, event: 'waiting', reason: 'SIGN_LINE' },
  'it is signed, with the exit code of a refusal': { answer: { code: 1 }, event: 'waiting', reason: 'SIGN_LINE' },
  'it is refused, with the exit code of a signature': { answer: { refusal: 'KEYSTORE', code: 0 }, event: 'waiting', reason: 'SIGN_LINE' },
  'the refusal is no name': { answer: { refusal: '0xabcdef' }, event: 'waiting', reason: 'SIGN_LINE' },
  'it is signed by another author': { answer: { over: { author: NOBODY } }, event: 'waiting', reason: 'SIGN_LINE' },
  'it is signed for another game': { answer: { over: { game: '779' } }, event: 'waiting', reason: 'SIGN_LINE' },
  'it is signed for another format': { answer: { over: { format: 'ospex.person-pick.v1' } }, event: 'waiting', reason: 'SIGN_LINE' },
  'the signature is short': { answer: { over: { signature: '0xab' } }, event: 'waiting', reason: 'SIGN_LINE' },
  'the signature has no end': { answer: { over: { expiry: null } }, event: 'waiting', reason: 'SIGN_LINE' },
};

for (const [what, { answer, event, reason }] of Object.entries(SIGN_FAULTS)) {
  for (const name of [HOME_ENTRY, MODEL_MONEYLINE]) {
    test(`never an entry held back by another one's signing: ${what}, for ${name}`, () =>
      RecordBench.use(THREE, async (bench) => {
        bench.answers({ sign: { [name]: answer } });
        const end = await bench.pass();
        assert.deepEqual([end.code, end.err, gistOf(end, name), recordedIn(end)], [0, [], [[event, reason]], without(name)]);
        assert.deepEqual([bench.signed(name), bench.sentOnes()], [null, [THREE.filter((each) => each !== name)]]);
        assert.deepEqual(await bench.pass(), NOTHING);
        assert.deepEqual(bench.signedFor().filter((each) => each === name).length, 2);
        bench.answers({});
        assert.deepEqual(gist(await bench.pass()), [[name, 'signed', null], [name, 'recorded', null]]);
      }));
  }
}

const EARLIER_HOME = 'baseline-home.777.moneyline';
const EARLIER_OVER = 'baseline-over.777.total';
/** Entries of two games, of three accounts and in two formats, in the order in which they are signed. */
const FIVE = [EARLIER_HOME, EARLIER_OVER, HOME_ENTRY, OVER_ENTRY, MODEL_TOTAL];
const OF_HOME = [EARLIER_HOME, HOME_ENTRY];
const refusing = (names: readonly string[], refusal: string): Record<string, SignAnswer> => Object.fromEntries(names.map((name) => [name, { refusal }]));

/** Each reason of `sign-entry` that entries share, with the entries that have it. */
const SHARED_REASONS: [string, string[]][] = [
  ['SETTINGS', FIVE],
  ['NO_RECORDER', FIVE],
  ['WRONG_CHAIN', FIVE],
  ['UNKNOWN_FORMAT', [EARLIER_HOME, EARLIER_OVER, HOME_ENTRY, OVER_ENTRY]],
  ['NO_WRITTEN_START', [EARLIER_HOME, EARLIER_OVER]],
  ['ARGUMENTS', OF_HOME],
  ['PASSWORD_FILE', OF_HOME],
  ['WRONG_PASSWORD', OF_HOME],
  ['KEYSTORE', OF_HOME],
  ['NOT_ITS_AUTHOR', OF_HOME],
];

for (const [reason, sharers] of SHARED_REASONS) {
  test(`one run of sign-entry in a pass for what several entries share, a line for each of them, and no other one waits: ${reason}`, () =>
    RecordBench.use(FIVE, async (bench) => {
      const [first = ''] = sharers;
      const others = FIVE.filter((name) => !sharers.includes(name));
      bench.answers({ sign: refusing(sharers, reason) });
      const end = await bench.pass();
      assert.deepEqual(gist(end).filter(([, event]) => event === 'refused'), sharers.map((name) => [name, 'refused', reason]));
      assert.deepEqual([recordedIn(end), bench.signedFor()], [[...others].sort(), FIVE.filter((name) => name === first || others.includes(name))]);
      const runs = bench.signedFor().length;
      assert.deepEqual([await bench.pass(), bench.signedFor().slice(runs)], [NOTHING, [first]]);
      bench.answers({});
      assert.deepEqual(recordedIn(await bench.pass()), [...sharers].sort());
    }));
}

test('an account whose address is not the one of its entries: the entries of another address of the same entrant are signed', () =>
  RecordBench.use(OF_HOME, async (bench) => {
    const said = JSON.parse(bench.entries()[HOME_ENTRY] ?? '') as { author: string; read: { block: number } };
    const next = said.read.block + 1;
    const row = { entrant: 'baseline-home', address: said.author, first: 1, last: said.read.block };
    bench.bench.lists([row, { ...row, address: NOBODY, first: next, last: null }]);
    bench.change(HOME_ENTRY, `"author":"${said.author}"`, `"author":"${NOBODY}"`);
    bench.change(HOME_ENTRY, `"block":${said.read.block}`, `"block":${next}`);
    bench.answers({ sign: refusing([EARLIER_HOME], 'NOT_ITS_AUTHOR') });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, EARLIER_HOME), recordedIn(end)], [[['refused', 'NOT_ITS_AUTHOR']], [HOME_ENTRY]]);
  }));

test('a program that cannot be started is tried once in a pass, each entry says so, and the next pass signs them', () =>
  RecordBench.use(FIVE, async (bench) => {
    let started = 0;
    const count = (): void => void (started += 1);
    const program = process.execPath;
    subscribe('child_process', count);
    process.execPath = join(bench.bench.root, 'no-such-program');
    try {
      assert.deepEqual(gist(await bench.pass()), FIVE.map((name) => [name, 'waiting', 'SIGN_NOT_STARTED']));
    } finally {
      process.execPath = program;
      unsubscribe('child_process', count);
    }
    assert.equal(started, 1);
    assert.deepEqual(recordedIn(await bench.pass()), [...FIVE].sort());
  }));

const MAY_PASS: Record<string, SignAnswer> = { 'the node was silent': { refusal: 'NODE_SILENT' }, 'its line cannot be used': { text: 'something else' } };

for (const [what, answer] of Object.entries(MAY_PASS)) {
  test(`a reason that may pass: each entry has its own run at first, and then one failed run in a pass is all that an account's entries cost: ${what}`, () =>
    RecordBench.use(FIVE, async (bench) => {
      bench.answers({ sign: { [EARLIER_HOME]: answer, [HOME_ENTRY]: answer, [OVER_ENTRY]: answer } });
      assert.deepEqual(recordedIn(await bench.pass()), [EARLIER_OVER, MODEL_TOTAL].sort());
      assert.deepEqual(bench.signedFor(), FIVE);
      assert.deepEqual([await bench.pass(), bench.signedFor().slice(FIVE.length)], [NOTHING, [EARLIER_HOME, OVER_ENTRY]]);
      bench.answers({});
      assert.deepEqual(recordedIn(await bench.pass()), [...OF_HOME, OVER_ENTRY].sort());
    }));
}

test('never an entry held back for good by another one that fails each time: which of them is signed first is drawn by lot', () =>
  RecordBench.use(FIVE, async (bench) => {
    const draws: number[] = [];
    bench.lot = () => draws.shift() ?? assert.fail('a lot was drawn for an entry that no pass failed to get signed');
    bench.answers({ sign: refusing(OF_HOME, 'NODE_SILENT') });
    await bench.pass();
    bench.answers({ sign: refusing([EARLIER_HOME], 'NODE_SILENT') });
    draws.push(0.1, 0.9);
    assert.deepEqual([await bench.pass(), bench.signedFor().slice(FIVE.length)], [NOTHING, [EARLIER_HOME]]);
    draws.push(0.9, 0.1);
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
    assert.deepEqual([draws, bench.signedFor().slice(FIVE.length + 1)], [[], [HOME_ENTRY, EARLIER_HOME]]);
  }));

test('a new entry of an account has its own run, before those that an earlier pass did not get signed', () =>
  RecordBench.use(OF_HOME, async (bench) => {
    const path = bench.entryPath(HOME_ENTRY);
    renameSync(path, `${path}.away`);
    bench.answers({ sign: refusing([EARLIER_HOME], 'NODE_SILENT') });
    await bench.pass();
    renameSync(`${path}.away`, path);
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
    assert.deepEqual(bench.signedFor(), [EARLIER_HOME, HOME_ENTRY, EARLIER_HOME]);
  }));

const SHORT_LIMIT_MS = 1_500;
const LEFT = { entry: AWAY_ENTRY, state: 'waiting', reason: 'BEHIND', author: null, game: null, format: null, commitment: null, transactions: [], block: null };

test('an entry whose signing did not end is stopped, holds back no other one, says what comes next, and is signed by the pass after it', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ sign: { [HOME_ENTRY]: { holds: true } } });
    const end = await bench.pass({ signLimitMs: SHORT_LIMIT_MS });
    assert.deepEqual([gistOf(end, HOME_ENTRY), recordedIn(end)], [[['waiting', 'SIGN_STOPPED']], without(HOME_ENTRY)]);
    assert.match(end.out.find(({ entry }) => entry === HOME_ENTRY)?.says ?? '', /was stopped\. The next pass signs the entry\.$/);
    bench.answers({});
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
  }));

test('entries whose sending did not end are stopped, say what comes next, and are sent by the pass after it, with no second signature', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ send: { holds: true } });
    const end = await bench.pass({ sendLimitMs: SHORT_LIMIT_MS });
    assert.deepEqual(gist(end).filter(([, event]) => event !== 'signed'), THREE.map((name) => [name, 'waiting', 'SEND_STOPPED']));
    assert.match(end.out.at(-1)?.says ?? '', /was stopped\. The next pass goes on with the entry\.$/);
    bench.answers({});
    assert.deepEqual(recordedIn(await bench.pass()), [...THREE].sort());
    assert.deepEqual([bench.signedFor(), bench.sentOnes()], [THREE, [THREE, THREE]]);
  }));

test('the limits: a run of sign-entry has 5 minutes and one of send-entries 20', () => assert.deepEqual([SIGN_LIMIT_MS, SEND_LIMIT_MS], [300_000, 1_200_000]));

const PROOFS_THAT_ARE_NONE: Record<string, Record<string, unknown> | string | null> = {
  'its line has no block': { block: null },
  'its line has a block with no hash': { block: { number: PROOF.number, time: PROOF.time } },
  'its line is of another entry': { entry: AWAY_ENTRY },
  'its line has another author': { author: NOBODY },
  'its line has another game': { game: '779' },
  'its line has another format': { format: 'ospex.person-pick.v1' },
  'its line has no author': { author: null },
  'its line has a state that is none': { state: 'Recorded' },
  'its line has a transaction that is none': { transactions: ['0x12'] },
  'its line is a text': 'recorded',
  'its line is null': null,
};

for (const [what, own] of Object.entries(PROOFS_THAT_ARE_NONE)) {
  test(`never recorded but from a line of send-entries that is the entry's own and whole, and no other entry waits for it: ${what}`, () =>
    RecordBench.use(THREE, async (bench) => {
      bench.answers({ send: { entries: { [MODEL_MONEYLINE]: own } } });
      const end = await bench.pass();
      assert.deepEqual([gistOf(end, MODEL_MONEYLINE), recordedIn(end)], [[['signed', null], ['waiting', 'SEND_LINE']], without(MODEL_MONEYLINE)]);
      assert.deepEqual(await bench.pass(), NOTHING);
      bench.answers({});
      assert.deepEqual(gist(await bench.pass()), [[MODEL_MONEYLINE, 'recorded', null]]);
    }));
}

const RESULTS_THAT_ARE_NONE: Record<string, SendAnswer> = {
  'the exit code of a refusal': { code: 1 },
  'the exit code of a stop': { code: 2 },
  'an exit code that is none': { code: 7 },
  'a refusal, whose exit code fits': { over: { state: 'refused', refusal: 'WRONG_PASSWORD' } },
  'a stop, with the exit code of an end': { over: { state: 'stopped', refusal: 'NODE_SILENT' }, code: 0 },
  'an end with a refusal': { over: { refusal: 'NODE_SILENT' } },
  'a stop with no refusal': { over: { state: 'stopped' } },
  'a run that did not read its own folder': { over: { complete: false } },
  'a run that does not say whether it read its own folder': { over: { complete: null } },
  'a state that is none': { over: { state: 'over' }, code: 0 },
  'a line for fewer entries than it was given': { over: { entries: [] } },
  'no line': { text: '' },
  'a line that is cut off': { text: '{"state":"done","entries":[' },
  'words beside its line': { text: '{"state":"done"} and more' },
};

for (const [what, send] of Object.entries(RESULTS_THAT_ARE_NONE)) {
  test(`never recorded from a run of send-entries that does not fit its exit code or its form: ${what}`, () =>
    RecordBench.use(THREE, async (bench) => {
      bench.answers({ send });
      const end = await bench.pass();
      assert.deepEqual(gist(end).filter(([, event]) => event !== 'signed'), THREE.map((name) => [name, 'waiting', 'SEND_LINE']));
      assert.equal(existsSync(join(bench.bench.home, 'recording', 'ended')), false);
      bench.answers({});
      assert.deepEqual(recordedIn(await bench.pass()), [...THREE].sort());
    }));
}

test('what a run proved before it was stopped is recorded, and the rest goes on in the next pass', () =>
  RecordBench.use(THREE, async (bench) => {
    const notKnown = { state: 'not known', reason: 'NODE_SILENT', transactions: [] };
    bench.answers({ send: { over: { state: 'stopped', refusal: 'NODE_SILENT' }, entries: { [MODEL_TOTAL]: notKnown } } });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, MODEL_TOTAL).at(-1), recordedIn(end)], [['not known', 'NODE_SILENT'], without(MODEL_TOTAL)]);
    bench.answers({});
    assert.deepEqual([gist(await bench.pass()), bench.sentOnes().at(-1)], [[[MODEL_TOTAL, 'recorded', null]], [MODEL_TOTAL]]);
  }));

test('a run whose line would have held a secret is as one that was stopped: nothing is marked, and the next pass goes on with the same entries', () =>
  RecordBench.use(THREE, async (bench) => {
    const unnamed = THREE.map((_, at) => ({
      entry: `entry ${at + 1}`, state: 'not known', reason: 'RESULT_HOLDS_SECRET', author: null, game: null, format: null, commitment: null, transactions: [], block: null,
    }));
    bench.answers({ send: { over: { state: 'stopped', refusal: 'RESULT_HOLDS_SECRET', complete: false, entries: unnamed } } });
    const end = await bench.pass();
    assert.deepEqual(gist(end).filter(([, event]) => event !== 'signed'), THREE.map((name) => [name, 'not known', 'RESULT_HOLDS_SECRET']));
    bench.answers({});
    assert.deepEqual([recordedIn(await bench.pass()), bench.sentOnes()], [[...THREE].sort(), [THREE, THREE]]);
  }));

test('with no address for the recorder: each entry has one refused line with that name, once, and send-entries is not started', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ sign: { [EACH]: { refusal: 'NO_RECORDER' } } });
    assert.deepEqual(gist(await bench.pass()), THREE.map((name) => [name, 'refused', 'NO_RECORDER']));
    assert.deepEqual(await bench.pass(), NOTHING);
    assert.deepEqual([bench.sentOnes(), bench.signedFor()], [[], [HOME_ENTRY, HOME_ENTRY]]);
  }));

const OVER: Record<string, Record<string, unknown>> = {
  'a sent entry whose signatures have all ended': { state: 'waiting', reason: 'ATTEMPT_OVER', transactions: [TRANSACTION], block: PROOF },
  'an entry that was never sent and whose signature has ended': { state: 'waiting', reason: 'SignatureExpired', transactions: [] },
};

for (const [what, over] of Object.entries(OVER)) {
  const reason = String(over.reason);

  test(`signed again: ${what}, once, with the older line kept, and the older one stays while signing is refused`, () =>
    RecordBench.use([HOME_ENTRY, OVER_ENTRY], async (bench) => {
      const send = { entries: { [HOME_ENTRY]: over } };
      bench.answers({ send });
      assert.deepEqual(gistOf(await bench.pass(), HOME_ENTRY), [['signed', null], ['waiting', reason]]);
      const older = readFileSync(bench.signedPath(HOME_ENTRY), 'utf8');

      bench.answers({ send, sign: { [HOME_ENTRY]: { refusal: 'NODE_SILENT' } } });
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'refused', 'NODE_SILENT']]);
      assert.deepEqual(await bench.pass(), NOTHING);
      assert.deepEqual([readFileSync(bench.signedPath(HOME_ENTRY), 'utf8'), bench.sentOnes().at(-1)], [older, [HOME_ENTRY]]);

      bench.answers({ send, sign: { [HOME_ENTRY]: { expiry: EARLIER_END } } });
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'waiting', reason]]);
      assert.equal(readFileSync(bench.signedPath(HOME_ENTRY), 'utf8'), older);

      bench.answers({ sign: { [HOME_ENTRY]: { expiry: LATER_END } } });
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
      assert.equal(bench.signed(HOME_ENTRY)?.expiry, LATER_END);
      assert.deepEqual(bench.note(HOME_ENTRY).olderSignatures, [JSON.parse(older)]);
      assert.equal(bench.signedFor().filter((name) => name === OVER_ENTRY).length, 1);
    }));
}

test('a signature that a transaction was signed with is over only when send-entries says that the attempt is, and the next one is told apart from it', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    let expiry = Number(FIRST_END);
    const pass = async (own: Record<string, unknown>): Promise<unknown> => {
      expiry += 1;
      bench.answers({ send: { entries: { [HOME_ENTRY]: own } }, sign: { [EACH]: { expiry: String(expiry) } } });
      return gist(await bench.pass());
    };
    const expired = { state: 'waiting', reason: 'SignatureExpired', transactions: [TRANSACTION] };
    const signed = [HOME_ENTRY, 'signed', null];
    assert.deepEqual(await pass({ state: 'sent' }), [signed, [HOME_ENTRY, 'sent', null]]);
    assert.deepEqual(await pass(expired), [[HOME_ENTRY, 'waiting', 'SignatureExpired']]);
    assert.deepEqual(await pass(expired), []);
    assert.deepEqual(await pass({ ...expired, reason: 'ATTEMPT_OVER' }), [[HOME_ENTRY, 'waiting', 'ATTEMPT_OVER']]);
    assert.deepEqual(await pass(expired), [signed, [HOME_ENTRY, 'waiting', 'SignatureExpired']]);
    assert.deepEqual(await pass({ ...expired, transactions: [TRANSACTION, OTHER_TRANSACTION] }), [signed, [HOME_ENTRY, 'waiting', 'SignatureExpired']]);
    assert.deepEqual(await pass({}), [[HOME_ENTRY, 'recorded', null]]);
    assert.equal(bench.signedFor().length, 3);
  }));

test('a newer signature that a killed pass kept and did not say is said by the next one, and none is made in its place', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.answers({ send: { entries: { [HOME_ENTRY]: { ...WAITS, reason: 'SignatureExpired' } } } });
    await bench.pass();
    writeFileSync(bench.signedPath(HOME_ENTRY), JSON.stringify(bench.signedUntil(HOME_ENTRY, LATER_END)));
    bench.answers({});
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
    assert.deepEqual([bench.signedFor(), bench.signed(HOME_ENTRY)?.expiry], [[HOME_ENTRY], LATER_END]);
  }));

test('a refusal of the recorder that by-hand cannot read has a name of its own, and the entry waits', () =>
  RecordBench.use([HOME_ENTRY, OVER_ENTRY], async (bench) => {
    bench.answers({ send: { entries: { [HOME_ENTRY]: { ...WAITS, reason: 'a refusal this tool cannot read' } } } });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY), recordedIn(end)], [[['signed', null], ['waiting', 'UNREAD_REFUSAL']], [OVER_ENTRY]]);
    bench.answers({ sign: { [HOME_ENTRY]: { expiry: LATER_END } } });
    assert.deepEqual([gist(await bench.pass()), bench.signedFor().length], [[[HOME_ENTRY, 'recorded', null]], 2]);
  }));

test('never signed again for another reason: an entry that waits, is sent or is not known keeps its one signature', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    const standings: Record<string, unknown>[] = [
      WAITS, { ...WAITS, reason: 'OVER_CAP' }, { state: 'sent' }, { state: 'not known', reason: 'KEPT_FILE' }, WAITS,
    ];
    for (const own of standings) {
      bench.answers({ send: { entries: { [HOME_ENTRY]: own } }, sign: { [EACH]: { expiry: LATER_END } } });
      await bench.pass();
    }
    assert.deepEqual([bench.signedFor(), bench.sentOnes().length], [[HOME_ENTRY], standings.length]);
  }));

for (const reason of ['ENTRY_HOLDS_SECRET', 'ENTRY_SIZE', 'ENTRY_TEXT', 'ENTRY_FORM']) {
  test(`an entry whose own bytes by-hand refuses is never signed again, and holds back no other one of its account: ${reason}`, () =>
    RecordBench.use(FIVE, async (bench) => {
      bench.answers({ sign: refusing([EARLIER_HOME], reason) });
      const end = await bench.pass();
      assert.deepEqual([gistOf(end, EARLIER_HOME), recordedIn(end)], [[['refused', reason]], FIVE.filter((name) => name !== EARLIER_HOME).sort()]);
      bench.answers({});
      assert.deepEqual(await bench.pass(), NOTHING);
      assert.deepEqual(bench.signedFor(), FIVE);
    }));
}

const NOT_WHOLE: Record<string, (text: string) => string> = { ENTRY_SIZE: () => '', ENTRY_TEXT: () => 'no JSON', ENTRY_FORM: (text) => `${text}\n` };

for (const [reason, damaged] of Object.entries(NOT_WHOLE)) {
  test(`an entry whose bytes the check of the pass itself refused is checked again, and is signed once its file is right: ${reason}`, () =>
    RecordBench.use([HOME_ENTRY], async (bench) => {
      const text = bench.entries()[HOME_ENTRY] ?? '';
      writeFileSync(bench.entryPath(HOME_ENTRY), damaged(text));
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'refused', reason]]);
      writeFileSync(bench.entryPath(HOME_ENTRY), text);
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
    }));
}

test('an entry that send-entries says holds a secret is never signed again, also once its signature has ended', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.answers({ send: { entries: { [HOME_ENTRY]: { ...WAITS, reason: 'ENTRY_HOLDS_SECRET' } } } });
    await bench.pass();
    bench.answers({ send: { entries: { [HOME_ENTRY]: { ...WAITS, reason: 'SignatureExpired' } } }, sign: { [EACH]: { expiry: LATER_END } } });
    await bench.pass();
    await bench.pass();
    assert.deepEqual([bench.signedFor(), bench.signed(HOME_ENTRY)?.expiry], [[HOME_ENTRY], FIRST_END]);
  }));

const NO_SIGNATURES: Record<string, (bench: RecordBench) => string> = {
  'an empty file': () => '',
  'a cut line': () => '{"state":"signed"',
  'the line of a refusal': () => '{"state":"refused","refusal":"KEYSTORE"}',
  "another entrant's line": (bench) => readFileSync(bench.signedPath(OVER_ENTRY), 'utf8'),
};

for (const [what, textOf] of Object.entries(NO_SIGNATURES)) {
  test(`a file in the place of a signature that is none is never replaced, and is one entry's fault alone: ${what}`, () =>
    RecordBench.use([HOME_ENTRY, OVER_ENTRY], async (bench) => {
      bench.answers({ send: { each: WAITS }, sign: { [HOME_ENTRY]: { refusal: 'NODE_SILENT' } } });
      await bench.pass();
      const text = textOf(bench);
      writeFileSync(bench.signedPath(HOME_ENTRY), text);
      bench.answers({});
      const end = await bench.pass();
      assert.deepEqual(gist(end), [[OVER_ENTRY, 'recorded', null], [HOME_ENTRY, 'refused', 'SIGNED_FILE']]);
      assert.deepEqual(await bench.pass(), NOTHING);
      assert.deepEqual([readFileSync(bench.signedPath(HOME_ENTRY), 'utf8'), bench.signedFor()], [text, [HOME_ENTRY, OVER_ENTRY]]);
      bench.remove(`${HOME_ENTRY}.signed`);
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
    }));
}

test('never a signature over other bytes than the ones that were checked: an entry that is changed while it is signed gets none, and no other one waits', () =>
  RecordBench.use(THREE, async (bench) => {
    const other = (bench.entries()[HOME_ENTRY] ?? '').replace('"side":"home"', '"side":"away"');
    bench.answers({ sign: { [HOME_ENTRY]: { writes: other } } });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY), recordedIn(end)], [[['refused', 'ENTRY_CHANGED']], without(HOME_ENTRY)]);
    assert.deepEqual([bench.signed(HOME_ENTRY), bench.sentOnes()], [null, [without(HOME_ENTRY)]]);
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'refused', 'NOT_WHAT_THE_RULE_TAKES']]);
  }));

test('an entry whose file is taken away while it is signed gets no signature, and no other one waits', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ sign: { [HOME_ENTRY]: { writes: null } } });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY), recordedIn(end)], [[['waiting', 'UNEXPECTED']], without(HOME_ENTRY)]);
    assert.deepEqual([bench.signed(HOME_ENTRY), await bench.pass()], [null, NOTHING]);
  }));

/** Runs something while the bytes that the pass reads of one file cannot be looked at. The cases themselves read a file as a text. */
async function whileNotReadable<T>(path: string, run: () => Promise<T>): Promise<T> {
  const { readFileSync: read } = fs;
  const fault = (): never => {
    throw new Error('a made-up fault');
  };
  const bytes = new Proxy(Buffer.alloc(0), { get: fault });
  Object.assign(fs, { readFileSync: (...args: Parameters<typeof read>) => (args[0] === path && args.length === 1 ? bytes : read(...args)) });
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    Object.assign(fs, { readFileSync: read });
    syncBuiltinESMExports();
  }
}

test('an entry whose check itself fails is not signed, says so and holds back no other one, and is signed by the pass after the fault is gone', () =>
  RecordBench.use(THREE, async (bench) => {
    const end = await whileNotReadable(bench.entryPath(HOME_ENTRY), () => bench.pass());
    assert.deepEqual([end.code, end.err], [0, [`${HOME_ENTRY}: Error: a made-up fault`]]);
    assert.deepEqual([gistOf(end, HOME_ENTRY), recordedIn(end)], [[['waiting', 'UNEXPECTED']], without(HOME_ENTRY)]);
    assert.deepEqual([bench.signedFor().sort(), bench.signed(HOME_ENTRY)], [without(HOME_ENTRY), null]);
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
  }));

test('a signature is kept whole or not at all: one that cannot be written leaves no file, holds back no other entry, and is made again', () =>
  RecordBench.use(THREE, async (bench) => {
    const inTheWay = `${bench.signedPath(HOME_ENTRY)}.${process.pid}.new`;
    mkdirSync(inTheWay);
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY), recordedIn(end), end.err.length], [[['waiting', 'SIGNATURE_NOT_KEPT']], without(HOME_ENTRY), 1]);
    assert.equal(bench.signed(HOME_ENTRY), null);
    assert.match(end.err.join('\n'), /\[OSPEX_AGENTS_HOME\]/);
    rmSync(inTheWay, { recursive: true });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
  }));

for (const [what, inTheWay] of Object.entries({ 'its file cannot be read': '.json', 'its file cannot be written': '.json.new' })) {
  test(`an event that cannot be kept is printed, is printed again by the next pass, and holds back no other entry: ${what}`, () =>
    RecordBench.use(THREE, async (bench) => {
      mkdirSync(join(bench.bench.home, 'recording', `${HOME_ENTRY}${inTheWay}`), { recursive: true });
      bench.answers({ send: { entries: { [HOME_ENTRY]: WAITS } } });
      const end = await bench.pass();
      assert.deepEqual([gistOf(end, HOME_ENTRY), recordedIn(end)], [[['signed', null], ['waiting', 'SHORT_OF_POL']], without(HOME_ENTRY)]);
      assert.match(end.err.join('\n'), new RegExp(`^${HOME_ENTRY}: the next line is not on the disk, so the next pass says it again`));
      assert.deepEqual(gist(await bench.pass()), gist(end).filter(([name]) => name === HOME_ENTRY));
      bench.answers({});
      assert.deepEqual(gistOf(await bench.pass(), HOME_ENTRY), [['signed', null], ['recorded', null]]);
      assert.deepEqual(await bench.pass(), NOTHING);
      assert.equal(bench.signedFor().filter((name) => name === HOME_ENTRY).length, 1);
    }));
}

test('a file of an entry that cannot be read stays as it is, and the entry goes on to its end', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    const note = join(bench.bench.home, 'recording', `${HOME_ENTRY}.json`);
    mkdirSync(dirname(note));
    writeFileSync(note, '{"version":');
    const end = await bench.pass();
    assert.deepEqual(gist(end), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
    assert.equal(readFileSync(note, 'utf8'), '{"version":');
    assert.deepEqual(await bench.pass(), NOTHING);
  }));

test('an entry that was sent and then fails its check is followed to its end, though nothing else is signed, and is not given again', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.answers({ send: { keeps: true, each: { state: 'sent' } } });
    await bench.pass();
    bench.bench.lists([]);
    assert.deepEqual(await bench.pass(), NOTHING);
    bench.answers({ send: { keeps: true, each: { state: 'waiting', reason: 'ATTEMPT_OVER' } } });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'refused', 'ENTRANT_NOT_LISTED']]);
    bench.answers({ send: { keeps: true } });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'recorded', null]]);
    assert.deepEqual([bench.sentOnes(), bench.signedFor()], [[[HOME_ENTRY], [], [], []], [HOME_ENTRY]]);
  }));

test('an entry whose run of send-entries was cut off, and that then fails its check, is followed to its end: it may have been sent', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.answers({ send: { keeps: true, holds: true } });
    await bench.pass({ sendLimitMs: SHORT_LIMIT_MS });
    bench.bench.lists([]);
    bench.answers({ send: { keeps: true } });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'recorded', null]]);
    assert.deepEqual(bench.sentOnes(), [[HOME_ENTRY], []]);
  }));

/** Kills a pass, in a process of its own, once something is there, and takes away the lock of the tests that it leaves. */
async function killedOnce(bench: RecordBench, answers: Answers, what: string, isThere: () => boolean): Promise<void> {
  bench.answers(answers);
  const killed = bench.passInItsOwnProcess();
  const end = ended(killed);
  await until(what, isThere);
  killed.kill('SIGKILL');
  await end;
  rmSync(join(bench.bench.home, 'recording', 'pass.lock.held'), { force: true });
}

const SENT = { state: 'sent' };

/** How it comes that nothing here says that an entry was given to `send-entries`, which has it in its folder. */
const NOT_NOTED: Record<string, (bench: RecordBench) => Promise<unknown>> = {
  'the pass was killed while send-entries ran': (bench) =>
    killedOnce(bench, { send: { keeps: true, holds: true } }, 'the entry in the folder of send-entries', () => bench.senderHas()[0] === 1),
  'the file on the entry cannot be written': (bench) => {
    mkdirSync(join(bench.bench.home, 'recording', `${HOME_ENTRY}.json`), { recursive: true });
    bench.answers({ send: { keeps: true, each: SENT } });
    return bench.pass();
  },
};

/** How the entry then is one that no pass gives to `send-entries`. */
const NOT_GIVEN_AGAIN: Record<string, (bench: RecordBench) => void> = {
  'it fails its check': (bench) => bench.bench.lists([]),
  'its file is gone, and there is no other': (bench) => bench.remove(`${HOME_ENTRY}.entry`),
};

for (const [lost, lose] of Object.entries(NOT_NOTED)) {
  for (const [since, change] of Object.entries(NOT_GIVEN_AGAIN)) {
    test(`an entry that send-entries still has is followed to its end, and is not signed or given again: ${lost}, and ${since}`, () =>
      RecordBench.use([HOME_ENTRY], async (bench) => {
        await lose(bench);
        change(bench);
        bench.answers({ send: { keeps: true, each: SENT } });
        assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'sent', null]]);
        bench.answers({ send: { keeps: true } });
        assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'recorded', null]]);
        assert.deepEqual([await bench.pass(), await bench.pass()], [NOTHING, NOTHING]);
        assert.deepEqual([bench.sentOnes(), bench.signedFor()], [[[HOME_ENTRY], [], [], []], [HOME_ENTRY]]);
      }));
  }
}

/** How one stop, of one of the two programs, keeps an end that `send-entries` has proved from the pass, and in what the later runs of `send-entries` say it. */
const ONE_STOP: Record<string, { stop: (bench: RecordBench) => Promise<unknown>; moreRuns: string[][] }> = {
  'send-entries was stopped before it said so': {
    stop: (bench) => {
      bench.answers({ send: { keeps: true, holds: true } });
      return bench.pass({ sendLimitMs: SHORT_LIMIT_MS });
    },
    moreRuns: [[]],
  },
  'the pass was stopped before it kept that': {
    stop: (bench) => killedOnce(bench, { send: { keeps: true, lingers: true } }, 'the entry among the proved ones', () => bench.senderHas()[1] === 1),
    moreRuns: [],
  },
};

const SINCE: Record<string, { change: (bench: RecordBench) => void; given: string[] }> = {
  'it is given again': { change: () => undefined, given: [HOME_ENTRY] },
  ...Object.fromEntries(Object.entries(NOT_GIVEN_AGAIN).map(([since, change]) => [since, { change, given: [] }])),
};

for (const [stopped, { stop, moreRuns }] of Object.entries(ONE_STOP)) {
  for (const [since, { change, given }] of Object.entries(SINCE)) {
    test(`one stop loses no end: the next pass says it once, and then nothing runs for it: ${stopped}, and ${since}`, () =>
      RecordBench.use([HOME_ENTRY], async (bench) => {
        await stop(bench);
        change(bench);
        bench.answers({ send: { keeps: true } });
        assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'recorded', null]]);
        assert.deepEqual([await bench.pass(), await bench.pass()], [NOTHING, NOTHING]);
        assert.deepEqual([bench.senderHas(), bench.sentOnes(), bench.signedFor()], [[0, 1], [[HOME_ENTRY], given, ...moreRuns], [HOME_ENTRY]]);
      }));
  }
}

test('send-entries is not run for its folder alone where that has no work: not for a file that a stop left in it, and not for an ended one', () =>
  RecordBench.use([], async (bench) => {
    for (const folder of ['open', 'ended'] as const) mkdirSync(bench.senderFolder(folder), { recursive: true });
    writeFileSync(join(bench.senderFolder('open'), `${'a'.repeat(64)}.json.0123456789abcdef.tmp`), '{');
    writeFileSync(join(bench.senderFolder('ended'), `${'b'.repeat(64)}.json`), '{}');
    const files = bench.files();
    assert.deepEqual(await bench.pass(), NOTHING);
    assert.deepEqual([bench.files(), bench.calls()], [files, []]);
  }));

test('a folder of send-entries that cannot be read may hold work, so send-entries is run', () =>
  RecordBench.use([], async (bench) => {
    mkdirSync(dirname(bench.senderFolder('open')));
    writeFileSync(bench.senderFolder('open'), '');
    assert.deepEqual(await bench.pass(), NOTHING);
    assert.deepEqual(bench.sentOnes(), [[]]);
  }));

/** The whole line of a made-up entry of the away team that has no file here and is recorded. */
const awayProof = (bench: RecordBench): Record<string, unknown> =>
  bench.proofOf(HOME_ENTRY, { entry: AWAY_ENTRY, author: RULE_ADDRESSES['baseline-away'], commitment: `0x${'a'.repeat(64)}` });

const LINKS: Record<string, (bench: RecordBench) => string> = {
  'to itself': (bench) => bench.entryPath(HOME_ENTRY),
  'to a folder': (bench) => join(bench.bench.root, 'calls'),
};

for (const [where, targetOf] of Object.entries(LINKS)) {
  test(`never an entry held back by one whose times cannot be read: a link ${where} has its own refusal, and every other one has its end`, () =>
    RecordBench.use(THREE, async (bench) => {
      const left = [awayProof(bench)];
      bench.remove(`${HOME_ENTRY}.entry`);
      symlinkSync(targetOf(bench), bench.entryPath(HOME_ENTRY), 'junction');
      bench.answers({ send: { left } });
      const end = await bench.pass();
      assert.deepEqual([end.code, end.err, gistOf(end, HOME_ENTRY)], [0, [], [['refused', 'ENTRY_FILE']]]);
      assert.deepEqual(recordedIn(end), [AWAY_ENTRY, ...without(HOME_ENTRY)].sort());
      assert.equal(end.out.find(({ entry }) => entry === HOME_ENTRY)?.times.written, null);
      assert.deepEqual([bench.signedFor(), bench.sentOnes()], [without(HOME_ENTRY), [without(HOME_ENTRY)]]);
      assert.deepEqual(await bench.pass(), NOTHING);
    }));
}

test('a time that no line can hold is null, and the file on its entry can still be read', () =>
  RecordBench.use(THREE, async (bench) => {
    const beyond = '999999999999';
    const standsAs = (own: Record<string, unknown>): void => bench.answers({ sign: { [HOME_ENTRY]: { expiry: beyond } }, send: { entries: { [HOME_ENTRY]: own } } });
    standsAs(WAITS);
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY), recordedIn(end)], [[['signed', null], ['waiting', 'SHORT_OF_POL']], without(HOME_ENTRY)]);
    assert.deepEqual([bench.signed(HOME_ENTRY)?.expiry, end.out.find(({ entry }) => entry === HOME_ENTRY)?.times.signatureEnds], [beyond, null]);
    assert.deepEqual(await bench.pass(), NOTHING);
    standsAs({ block: { ...PROOF, time: beyond } });
    const last = await bench.pass();
    assert.deepEqual([gist(last), last.out[0]?.block?.time, last.out[0]?.times.block], [[[HOME_ENTRY, 'recorded', null]], beyond, null]);
  }));

test('what send-entries says of an entry with no file here, or of a file of its own, has its line once', () =>
  RecordBench.use(THREE, async (bench) => {
    const line = { reason: null, author: null, game: null, format: null, commitment: null, transactions: [], block: null };
    const [damaged, commitment] = [`0x${'d'.repeat(64)}`, `0x${'c'.repeat(64)}`];
    const left = [
      { ...line, entry: AWAY_ENTRY, state: 'sent', transactions: [TRANSACTION] },
      { ...line, entry: damaged, state: 'not known', reason: 'KEPT_FILE' },
      { ...line, entry: 'file 2', state: 'not known', reason: 'KEPT_FILE' },
      bench.proofOf(HOME_ENTRY, { commitment }),
    ];
    bench.answers({ send: { each: WAITS, left } });
    const end = await bench.pass();
    const others = (each: RecordEnd): unknown[] => gist(each).filter(([name]) => !THREE.includes(name));
    assert.deepEqual(others(end), [[AWAY_ENTRY, 'sent', null], [damaged, 'not known', 'KEPT_FILE'], ['file 2', 'not known', 'KEPT_FILE'], [commitment, 'recorded', null]]);
    assert.deepEqual(gistOf(end, HOME_ENTRY), [['signed', null], ['waiting', 'SHORT_OF_POL']]);
    assert.deepEqual(await bench.pass(), NOTHING);
    bench.answers({ send: { each: WAITS, left: [awayProof(bench)] } });
    assert.deepEqual(gist(await bench.pass()), [[AWAY_ENTRY, 'recorded', null]]);
    assert.deepEqual(await bench.pass(), NOTHING);
  }));

test('an entry that was recorded has no second line while send-entries still settles it', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ send: { entries: { [MODEL_TOTAL]: WAITS } } });
    await bench.pass();
    const left = [bench.proofOf(HOME_ENTRY, { transactions: [TRANSACTION] })];
    bench.answers({ send: { entries: { [MODEL_TOTAL]: WAITS }, left } });
    assert.deepEqual(await bench.pass(), NOTHING);
  }));

test('the entries go in the order of their games, whoever made them', () =>
  RecordBench.use([OVER_ENTRY, 'baseline-under.769.total', HOME_ENTRY], async (bench) => {
    const order = ['baseline-under.769.total', HOME_ENTRY, OVER_ENTRY];
    await bench.pass();
    assert.deepEqual([bench.signedFor(), bench.sentOnes()], [order, [order]]);
  }));

const MARKS = {
  POLYGON_RPC_URL: ENDPOINTS.POLYGON_RPC_URL,
  A_MARKED_VARIABLE: 'a-made-up-value-of-the-program',
};
const A_KEY = `0x${'5e'.repeat(32)}`;
const A_PASSWORD = 'a made-up password';

const TELLING: Record<string, { sign?: Record<string, SignAnswer>; send?: SendAnswer }> = {
  'on stderr': { sign: { [EACH]: { words: `${A_KEY} ${A_PASSWORD} ${MARKS.POLYGON_RPC_URL}` } }, send: { words: `${A_KEY} ${A_PASSWORD} ${MARKS.POLYGON_RPC_URL}` } },
  'in the refusal of a signature': { sign: { [EACH]: { refusal: `${A_KEY} ${A_PASSWORD} ${MARKS.POLYGON_RPC_URL}` } } },
  'beside a signature': { sign: { [EACH]: { over: { key: A_KEY, password: A_PASSWORD, node: MARKS.POLYGON_RPC_URL } } } },
  'as the author of a signature': { sign: { [EACH]: { over: { author: A_KEY, format: A_PASSWORD } } } },
  'in the refusal of a run': { send: { over: { refusal: `${A_KEY} ${A_PASSWORD}` } } },
  'beside an entry of a run': { send: { each: { key: A_KEY, password: A_PASSWORD, node: MARKS.POLYGON_RPC_URL } } },
  "as an entry's name and reason": { send: { each: { entry: A_PASSWORD, reason: A_KEY } } },
  'as the name of an entry with no file here': { send: { left: [A_PASSWORD, MARKS.POLYGON_RPC_URL].map((entry) => ({ ...LEFT, entry })) } },
  'as the reason of an entry with no file here': { send: { left: [A_KEY, A_PASSWORD, MARKS.POLYGON_RPC_URL].map((reason) => ({ ...LEFT, reason })) } },
  'as a text that is no line': { sign: { [HOME_ENTRY]: { text: A_KEY } }, send: { text: `${A_PASSWORD} ${MARKS.POLYGON_RPC_URL}` } },
};

for (const [where, answers] of Object.entries(TELLING)) {
  test(`never a key, a password or the node's address in a line or a file of the pass: by-hand tells them ${where}`, () =>
    RecordBench.use(THREE, async (bench) => {
      bench.bench.environment = MARKS;
      bench.answers(answers);
      const ends = [await bench.pass(), await bench.pass()];
      const files = Object.entries(bench.files()).filter(([path]) => !path.endsWith('.entry') && !path.includes('/public/'));
      const written = JSON.stringify([ends, files]);
      for (const secret of [A_KEY, A_PASSWORD, ...Object.values(MARKS)]) assert.equal(written.includes(secret), false, secret);
      assert.ok(files.some(([path]) => path.startsWith('recording/')), 'the pass wrote down what it did');
      assert.deepEqual(ends.map(({ code }) => code), [0, 0]);
    }));
}

/** A made-up value with the shape of a name that `send-entries` may give, and another one that is in no setting. */
const [SECRET_HASH, OPEN_HASH] = [`0x${'5e'.repeat(32)}`, `0x${'0f'.repeat(32)}`];
const [SECRET_NAME, OPEN_NAME] = ['aMadeUpSecretOfASetting', 'aMadeUpReason'];

/** Where such a value stands in a line of an entry with no file here, beside the setting that holds it. */
const LAWFUL: Record<string, { setting: string; secret: string; open: string; line: (value: string) => Record<string, unknown> }> = {
  "the node's address as the name": { setting: 'POLYGON_RPC_URL', secret: SECRET_HASH, open: OPEN_HASH, line: (entry) => ({ ...LEFT, entry }) },
  'another secret as the name': { setting: 'OSPEX_COURIER_URL', secret: SECRET_HASH, open: OPEN_HASH, line: (entry) => ({ ...LEFT, entry }) },
  'another secret as the reason': { setting: 'OSPEX_COURIER_URL', secret: SECRET_NAME, open: OPEN_NAME, line: (reason) => ({ ...LEFT, reason }) },
};

for (const [what, { setting, secret, open, line }] of Object.entries(LAWFUL)) {
  test(`never a secret in a line or a file of the pass, also where it has the shape of what may stand there, and the same line without it is taken and kept: ${what}`, () =>
    RecordBench.use([HOME_ENTRY], async (bench) => {
      bench.bench.environment = { [setting]: secret };
      const written = async (value: string): Promise<string> => {
        bench.answers({ send: { each: WAITS, left: [line(value)] } });
        const end = await bench.pass();
        const own = Object.entries(bench.files()).filter(([path]) => path.startsWith('recording/'));
        return JSON.stringify([end, own]);
      };
      const hidden = await written(secret);
      assert.deepEqual([hidden.includes(secret), hidden.includes('SHORT_OF_POL')], [false, true]);
      const kept = await written(open);
      assert.equal(kept.split(open).length > 2, true, 'the line and the file have it');
    }));
}

test('never a text of a name that is no entry\'s: a file that is named by a key has its line under the SHA-256 of the name', () =>
  RecordBench.use(THREE, async (bench) => {
    writeFileSync(join(bench.answersFolder, `${A_KEY}.entry`), '{}');
    const end = await bench.pass();
    assert.deepEqual([end.out.filter(({ reason }) => reason === 'ENTRY_NAME').length, recordedIn(end)], [1, [...THREE].sort()]);
    assert.equal(JSON.stringify([end, Object.keys(bench.files()).filter((path) => !path.startsWith('answers/'))]).includes(A_KEY), false);
  }));

test('never take, and never another step that bets: over every kind of end, only sign-entry and send-entries are started', () =>
  RecordBench.use(THREE, async (bench) => {
    const ends: Parameters<RecordBench['answers']>[0][] = [
      ...Object.values(SIGN_FAULTS).map(({ answer }) => ({ sign: { [EACH]: answer } })),
      { send: { each: WAITS } },
      ...Object.values(RESULTS_THAT_ARE_NONE).map((send) => ({ send })),
      ...Object.values(OVER).map((each) => ({ send: { each } })),
      {},
    ];
    for (const each of ends) {
      bench.answers(each);
      await bench.pass();
    }
    assert.deepEqual([...new Set(bench.calls().map(({ argv }) => argv[0]))].sort(), ['send-entries', 'sign-entry']);
  }));

const BARRED = ['takeRun.ts', 'pickPlacement.ts', 'picksMain.ts', 'keptAnswer.ts', 'askMain.ts', 'modelCall.ts'];
type Reached = ReadonlyMap<string, SourceRead>;
const filesOf = (reached: Reached, isIt: (read: SourceRead) => boolean): string[] => [...reached].filter(([, read]) => isIt(read)).map(([file]) => file);

/** The files that the pass reaches, with a text at the end of one of them that starts nothing itself. */
const reachedWith = (more = ''): Reached =>
  reachedFrom('recordEntriesMain.ts', (file) => `${readFileSync(join(SOURCE, file), 'utf8')}${file === 'entryNotes.ts' ? `\n${more}` : ''}`);

/** All that a program brings in and starts, as its source says it, and what it asks of by-hand. */
const programOf = (reached: Reached): Record<string, unknown> => ({
  barred: [...reached.keys()].filter((file) => BARRED.includes(file) || file.startsWith('providers/')),
  unnamed: unnamedIn(reached),
  unread: unreadIn(reached),
  outside: outsideModulesOf(reached),
  starts: Object.fromEntries([...reached].flatMap(([file, { starts }]) => (starts.length === 0 ? [] : [[file, starts]]))),
  runsByHand: filesOf(reached, ({ words }) => words.includes('runByHand')),
  commands: Object.fromEntries([...reached].flatMap(([file, { commands }]) => (commands.length === 0 ? [] : [[file, commands]]))),
  take: filesOf(reached, ({ words }) => words.includes('take')),
});
const PROGRAM = {
  barred: [],
  unnamed: [],
  unread: [],
  outside: ['child_process', 'crypto', 'fs', 'path', 'readline', 'url', 'zod', 'zod/v4'],
  starts: { 'byHandRun.ts': ['spawn'], 'kernelGuard.ts': ['spawnSync'] },
  runsByHand: ['byHandRun.ts', 'entryRuns.ts'],
  commands: { 'entryRuns.ts': ["'sign-entry'", "'send-entries'"] },
  take: [],
};
const sorted = (program: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(program).map(([what, value]) => [what, Array.isArray(value) ? [...value].sort() : value]));

test('never take: by the source, the pass brings in nothing that runs it, decides a pick, asks the board or a model, and starts by-hand in one place, for two commands', () => {
  const reached = reachedWith();
  assert.deepEqual(sorted(programOf(reached)), PROGRAM);
  assert.deepEqual(filesOf(reached, ({ words }) => ['sign-entry', 'send-entries'].some((name) => words.includes(name))), ['entryRuns.ts']);
  for (const name of ['secrets', 'agents-keystores']) assert.deepEqual(filesOf(reached, (read) => namesIt(read, name)), ['byHandRun.ts'], name);
  assert.deepEqual(reached.get('byHandRun.ts')?.modules.filter(isFileModule), []);
});

/** Ways to bring in or start something that the pass does not have, by what each one changes in what its source says. */
const NOT_ITS_OWN: [string, string][] = [
  ['unnamed', 'await import(name);'],
  ['unnamed', "process.getBuiltinModule('path');"],
  ['unnamed', "eval('1');"],
  ['unread', "import * as programs from 'node:child_process';"],
  ['unread', "const programs = process[how]('node:child_process');"],
  ['starts', "import { execFile } from 'node:child_process';\nexecFile('a');"],
  ['starts', "import { spawn } from 'node:child_process';\nconst go = spawn;"],
  ['outside', "import 'node:worker_threads';"],
  ['outside', "import 'node:vm';"],
  ['runsByHand', "import { runByHand } from './byHandRun.js';\nrunByHand(setup, run, say);"],
  ['commands', "const run = { command: 'read-entries' };"],
  ['commands', 'const run = { command };'],
  ['take', "const words = ['take'];"],
  ['barred', "import './takeRun.js';"],
];

for (const [what, more] of NOT_ITS_OWN) {
  test(`by the source, the control: one more way to bring in or start something is seen as ${what}: ${more.replaceAll('\n', ' ')}`, () =>
    assert.notDeepEqual(sorted(programOf(reachedWith(more)))[what], (PROGRAM as Record<string, unknown>)[what]));
}

test("never with a provider's key: each one ends the pass with the key's name before anything runs, and the control: without one it goes on", () =>
  RecordBench.use(THREE, async (bench) => {
    const files = bench.files();
    for (const name of PROVIDER_KEY_VARS) {
      bench.bench.environment = { [name]: 'a-made-up-key' };
      const { code, out, err } = await bench.pass();
      assert.deepEqual([code, out], [1, []]);
      assert.deepEqual(err, [`record-entries does not run with a provider's key in its environment. Run it from one without ${name}. Nothing was run.`]);
    }
    assert.deepEqual([bench.files(), bench.calls()], [files, []]);
    bench.bench.environment = {};
    assert.equal((await bench.pass()).out.length, 2 * THREE.length);
  }));

const WRONG_STARTS: Record<string, { environment?: Record<string, string | undefined>; argv?: string[]; words: RegExp }> = {
  'no home folder set': { environment: { OSPEX_AGENTS_HOME: undefined }, words: /^OSPEX_AGENTS_HOME must be/ },
  'no main.js set': { environment: { OSPEX_TAKE_MAIN: undefined }, words: /^OSPEX_TAKE_MAIN must be/ },
  'an argument': { argv: ['--game', GAME], words: /^usage: yarn -s record-entries\n/ },
};

for (const [what, { environment = {}, argv = [], words }] of Object.entries(WRONG_STARTS)) {
  test(`its settings and arguments: ${what}`, () =>
    RecordBench.use(THREE, async (bench) => {
      bench.bench.environment = environment;
      const files = bench.files();
      const { code, out, err } = await bench.pass({ argv });
      assert.deepEqual([code, out, bench.calls(), bench.files()], [1, [], [], files]);
      assert.match(err.join('\n'), words);
      assert.match(err.join('\n'), /Nothing was run\.$/);
    }));
}

test('one pass at a time: a second one ends at once with one line, is no fault, and runs nothing; the first goes on', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ send: { holds: true } });
    const first = bench.pass();
    await until('the run of send-entries', () => bench.sentOnes().length === 1);
    const runs = bench.calls().length;
    assert.deepEqual(await bench.pass(), { code: 0, out: [], err: ['Another pass is running under this OSPEX_AGENTS_HOME. Nothing was run.'] });
    assert.equal(bench.calls().length, runs);
    bench.bench.release();
    assert.deepEqual(recordedIn(await first), [...THREE].sort());
  }));

test('a system without the lock is a fault, and nothing runs', () =>
  RecordBench.use(THREE, async (bench) => {
    const { code, out, err } = await bench.pass({ lock: () => 'unsupported' });
    assert.deepEqual([code, out, bench.calls()], [1, [], []]);
    assert.match(err.join('\n'), /^This system gives no kernel lock/);
  }));

test("one pass at a time: the system's own lock holds between two passes", linuxOnly, () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ send: { holds: true } });
    const first = bench.pass({ lock: kernelLock });
    await until('the run of send-entries', () => bench.sentOnes().length === 1);
    assert.match((await bench.pass({ lock: kernelLock })).err.join('\n'), /^Another pass is running/);
    bench.bench.release();
    await first;
  }));

interface Told {
  entry: string;
  event: string;
}
const toldIn = (out: string): Told[] => out.trim().split('\n').map((line) => JSON.parse(line) as Told);

test('a pass in a process of its own prints each event as one line of JSON, passes on no word of by-hand, and says nothing when nothing is new', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ sign: { [EACH]: { words: 'a word of by-hand' } }, send: { words: 'another word of by-hand' } });
    const { code, out, err } = await ended(bench.passInItsOwnProcess());
    assert.deepEqual([code, err], [0, '']);
    assert.deepEqual(toldIn(out).filter(({ event }) => event === 'recorded').map(({ entry }) => entry).sort(), [...THREE].sort());
    assert.deepEqual(await ended(bench.passInItsOwnProcess()), { code: 0, out: '', err: '' });
  }));

test("the command itself: it holds the entries to this repo's own list of entrants under the system's lock, and a system without one is told so", () =>
  RecordBench.use(THREE, async (bench) => {
    const { code, out, err } = await ended(bench.command());
    assert.deepEqual(bench.calls(), []);
    if (process.platform === 'linux') assert.deepEqual([code, err, toldIn(out).map(({ entry, event }) => [entry, event])], [0, '', THREE.map((name) => [name, 'refused'])]);
    else assert.deepEqual([code, out, err], [1, '', 'This system gives no kernel lock through /usr/bin/flock. Nothing was run.\n']);
  }));

test('a pass that is killed while it signs or sends loses nothing: the next one signs what has no signature, and sends each entry', () =>
  RecordBench.use(THREE, async (bench) => {
    await killedOnce(bench, { sign: { [MODEL_MONEYLINE]: { holds: true } } }, 'the second signature', () => bench.signedFor().length === 2);
    assert.deepEqual([bench.signed(HOME_ENTRY)?.state, bench.signed(MODEL_MONEYLINE)], ['signed', null]);
    await killedOnce(bench, { send: { holds: true } }, 'the run of send-entries', () => bench.sentOnes().length === 1);
    bench.answers({});
    const { out } = await bench.pass();
    assert.deepEqual(out.map(({ event }) => event), THREE.map(() => 'recorded'));
    assert.deepEqual([bench.signedFor(), bench.sentOnes()], [[HOME_ENTRY, MODEL_MONEYLINE, MODEL_MONEYLINE, MODEL_TOTAL], [THREE, THREE]]);
  }));

test('a signature that a killed pass kept and did not say is said by the next one', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.answers({ send: { each: WAITS } });
    await bench.pass();
    renameSync(join(bench.bench.home, 'recording', `${HOME_ENTRY}.json`), join(bench.bench.root, 'taken-away'));
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'waiting', 'SHORT_OF_POL']]);
    assert.deepEqual(bench.signedFor(), [HOME_ENTRY]);
  }));

test('the timer: it starts the pass every minute, and the service names the settings that the pass has and no other', () => {
  const operations = join(SOURCE, '..', 'operations');
  const linesOf = (name: string): string[] => readFileSync(join(operations, name), 'utf8').split(/\r?\n/).filter((line) => line !== '' && !line.startsWith('#'));
  const service = linesOf('record-entries.service');
  const linesWith = (words: string): string[] => service.filter((line) => line.includes(words));
  assert.deepEqual(linesWith('Environment'), ['PassEnvironment=OSPEX_NODEJS_HOME OSPEX_AGENTS_HOME OSPEX_TAKE_MAIN POLYGON_RPC_URL OSPEX_ENTRY_COST_CAP']);
  assert.deepEqual(linesWith('Exec'), [startLine('src/recordEntriesMain.ts')]);
  assert.deepEqual(linesOf('record-entries.timer').filter((line) => line.startsWith('On')), ['OnCalendar=minutely']);
});
