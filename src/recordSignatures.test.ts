import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonicalize } from './canonical.js';
import { EACH, FIRST_END, gist, gistOf, HOME_ENTRY, LATER_END, OVER_ENTRY, PROOF, RecordBench, TRANSACTION, type RecordEnd, type SendAnswer, type SignAnswer } from './testFixtures/recordBench.js';

const TWO = [HOME_ENTRY, OVER_ENTRY];
const NOTHING: RecordEnd = { code: 0, out: [], err: [] };
const WAITS = { state: 'waiting', reason: 'SHORT_OF_POL', transactions: [], block: null };
const IS_OVER = { state: 'waiting', reason: 'ATTEMPT_OVER', transactions: [TRANSACTION], block: PROOF };
const RECORDED = [[HOME_ENTRY, 'recorded', null]];
/** How `sign-entry` refuses the entry while the node says nothing, and how a run of `send-entries` ends then: every entry has that refusal. */
const SILENT = 'NODE_SILENT';
const NOT_SIGNED_AGAIN = { [HOME_ENTRY]: { refusal: SILENT } };
const REFUSED_RUN = { over: { state: 'refused', refusal: SILENT, complete: true }, each: { ...WAITS, commitment: null, reason: SILENT } };

/** Other bytes that the entry of the home team can have: another price, at which its rule takes the same side. */
function otherBytes(bench: RecordBench): string {
  const said = JSON.parse(bench.entries()[HOME_ENTRY] ?? '') as { price: { away: number; home: number } };
  return canonicalize({ ...said, price: { ...said.price, home: said.price.home + 1 } });
}

/** The signature that `sign-entry` makes for the bytes that the entry has now. */
const fitting = (bench: RecordBench): unknown => bench.signedUntil(HOME_ENTRY, FIRST_END).signature;

/** How often `sign-entry` ran for the entry of the home team. */
const signings = (bench: RecordBench): number => bench.signedFor().filter((name) => name === HOME_ENTRY).length;

/** Has `send-entries` run also in a pass that gives it nothing. */
function leavesWork(bench: RecordBench): void {
  mkdirSync(bench.senderFolder('open'), { recursive: true });
  writeFileSync(join(bench.senderFolder('open'), 'work.json'), '{}');
}

/** Has a pass keep a signature that `sign-entry` made for other bytes than the entry has, and gives its line. */
async function keepsOneThatDoesNotFit(bench: RecordBench): Promise<Record<string, unknown> | null> {
  bench.answers({ sign: { [HOME_ENTRY]: { finds: otherBytes(bench) } } });
  const end = await bench.pass();
  assert.deepEqual([gistOf(end, HOME_ENTRY), bench.endedOnes()], [[['signed', null], ['waiting', 'NOT_SIGNED']], [OVER_ENTRY]]);
  return bench.signed(HOME_ENTRY);
}

test('an entry whose signature comes back over other bytes is signed again by the next pass and goes on, also with nothing of it in the folder of send-entries', () =>
  RecordBench.use(TWO, async (bench) => {
    const older = await keepsOneThatDoesNotFit(bench);
    assert.deepEqual(bench.senderHas(), [0, 0]);
    bench.answers({});
    assert.deepEqual(gist(await bench.pass()), RECORDED);
    assert.deepEqual([bench.note(HOME_ENTRY).olderSignatures, bench.signed(HOME_ENTRY)?.signature], [[older], fitting(bench)]);
    assert.deepEqual([bench.signedFor(), bench.sentOnes()], [[HOME_ENTRY, OVER_ENTRY, HOME_ENTRY], [TWO, [HOME_ENTRY]]]);
  }));

test('an entry whose kept signature is over other bytes than it has now is signed again by the pass after send-entries says so, and goes on', () =>
  RecordBench.use(TWO, async (bench) => {
    bench.answers({ send: { entries: { [HOME_ENTRY]: WAITS } } });
    await bench.pass();
    const older = bench.signed(HOME_ENTRY);
    writeFileSync(bench.entryPath(HOME_ENTRY), otherBytes(bench));
    bench.answers({});
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'waiting', 'NOT_SIGNED']]);
    assert.deepEqual(gist(await bench.pass()), RECORDED);
    assert.deepEqual([bench.note(HOME_ENTRY).olderSignatures, bench.signed(HOME_ENTRY)?.signature], [[older], fitting(bench)]);
  }));

test('a signature that fits is made once and used by every pass, and none is among the older ones', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.answers({ send: { each: WAITS } });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'waiting', 'SHORT_OF_POL']]);
    assert.deepEqual(await bench.pass(), NOTHING);
    bench.answers({});
    assert.deepEqual(gist(await bench.pass()), RECORDED);
    assert.deepEqual([bench.signedFor(), bench.note(HOME_ENTRY).olderSignatures], [[HOME_ENTRY], []]);
  }));

test('an entry that was signed again is not signed once more after send-entries says anything else of it', () =>
  RecordBench.use(TWO, async (bench) => {
    await keepsOneThatDoesNotFit(bench);
    bench.answers({ send: { each: WAITS } });
    assert.deepEqual([gist(await bench.pass()), await bench.pass()], [[[HOME_ENTRY, 'waiting', 'SHORT_OF_POL']], NOTHING]);
    assert.deepEqual(bench.signedFor().filter((name) => name === HOME_ENTRY).length, 2);
    bench.answers({});
    assert.deepEqual([gist(await bench.pass()), bench.signedFor().length], [RECORDED, 3]);
  }));

test('while an entry whose signature does not fit is not signed again, that file stays, the entry is given to send-entries all the same, and it goes on once it is signed', () =>
  RecordBench.use(TWO, async (bench) => {
    const older = await keepsOneThatDoesNotFit(bench);
    const text = readFileSync(bench.signedPath(HOME_ENTRY), 'utf8');
    bench.answers({ sign: { [HOME_ENTRY]: { refusal: 'NODE_SILENT' } } });
    assert.deepEqual([gist(await bench.pass()), await bench.pass()], [[[HOME_ENTRY, 'refused', 'NODE_SILENT']], NOTHING]);
    assert.deepEqual([readFileSync(bench.signedPath(HOME_ENTRY), 'utf8'), bench.sentOnes().slice(1)], [text, [[HOME_ENTRY], [HOME_ENTRY]]]);
    bench.answers({});
    assert.deepEqual([gist(await bench.pass()), bench.note(HOME_ENTRY).olderSignatures], [RECORDED, [older]]);
  }));

test('once send-entries says anything else of an entry whose signature does not fit, the next pass does not have it signed, also where it was refused a signature in between', () =>
  RecordBench.use(TWO, async (bench) => {
    const older = await keepsOneThatDoesNotFit(bench);
    bench.answers({ sign: NOT_SIGNED_AGAIN, send: REFUSED_RUN });
    assert.deepEqual([gist(await bench.pass()), signings(bench)], [[[HOME_ENTRY, 'refused', SILENT]], 2]);
    assert.deepEqual([gist(await bench.pass()), signings(bench)], [[[HOME_ENTRY, 'waiting', SILENT]], 2]);
    bench.answers({});
    assert.deepEqual([gist(await bench.pass()), signings(bench)], [[[HOME_ENTRY, 'waiting', 'NOT_SIGNED']], 2]);
    assert.deepEqual([gist(await bench.pass()), bench.note(HOME_ENTRY).olderSignatures], [RECORDED, [older]]);
  }));

test('what send-entries says of an entry while its file is away counts once the file is back', () =>
  RecordBench.use(TWO, async (bench) => {
    await keepsOneThatDoesNotFit(bench);
    const [text, waits] = [bench.entries()[HOME_ENTRY] ?? '', bench.proofOf(HOME_ENTRY, WAITS)];
    bench.remove(`${HOME_ENTRY}.entry`);
    leavesWork(bench);
    bench.answers({ send: { left: [waits] } });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'waiting', 'SHORT_OF_POL']]);
    writeFileSync(bench.entryPath(HOME_ENTRY), text);
    bench.answers({});
    assert.deepEqual([gist(await bench.pass()), signings(bench)], [[[HOME_ENTRY, 'waiting', 'NOT_SIGNED']], 1]);
    assert.deepEqual(gist(await bench.pass()), RECORDED);
  }));

/** What `send-entries` can say of an entry whose signature is not its own. */
const NOT_ITS_OWN: Record<string, SendAnswer> = {
  'that its signature does not fit': {},
  'an end with another commitment than its signature has': { settled: [HOME_ENTRY] },
};

for (const [what, send] of Object.entries(NOT_ITS_OWN)) {
  test(`send-entries says of an entry ${what} while it is refused a signature: the next pass keeps the one that fits, also with the same end`, () =>
    RecordBench.use(TWO, async (bench) => {
      bench.answers({ send: { entries: { [HOME_ENTRY]: IS_OVER } } });
      await bench.pass();
      const older = bench.signed(HOME_ENTRY);
      writeFileSync(bench.entryPath(HOME_ENTRY), otherBytes(bench));
      bench.answers({ sign: NOT_SIGNED_AGAIN, send });
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'refused', SILENT]]);
      bench.answers({ send });
      assert.deepEqual(gist(await bench.pass()), RECORDED);
      assert.deepEqual([bench.note(HOME_ENTRY).olderSignatures, bench.signed(HOME_ENTRY)?.signature], [[older], fitting(bench)]);
    }));
}

for (const isRefused of [true, false]) {
  test(`a run of send-entries that gives no line says nothing of the signature: the next pass has the entry signed again, ${isRefused ? 'after a refusal to sign it' : 'after another signature that does not fit'}`, () =>
    RecordBench.use(TWO, async (bench) => {
      await keepsOneThatDoesNotFit(bench);
      bench.answers({ sign: isRefused ? NOT_SIGNED_AGAIN : { [HOME_ENTRY]: { finds: otherBytes(bench) } }, send: { text: 'no line' } });
      assert.deepEqual(gist(await bench.pass()), [isRefused ? [HOME_ENTRY, 'refused', SILENT] : [HOME_ENTRY, 'waiting', 'SEND_LINE']]);
      bench.answers({});
      assert.deepEqual([gist(await bench.pass()), signings(bench)], [RECORDED, 3]);
    }));
}

test('an entry whose signature never fits is asked for once in a pass, with no new line and no new file, and goes on once one fits', () =>
  RecordBench.use(TWO, async (bench) => {
    const older = await keepsOneThatDoesNotFit(bench);
    assert.deepEqual(await bench.pass(), NOTHING);
    const files = bench.files();
    assert.deepEqual([await bench.pass(), bench.files()], [NOTHING, files]);
    assert.equal(bench.signedFor().filter((name) => name === HOME_ENTRY).length, 3);
    bench.answers({});
    assert.deepEqual([gist(await bench.pass()), bench.note(HOME_ENTRY).olderSignatures], [RECORDED, [older]]);
  }));

test('an entry that send-entries has its own signature of goes on to its end, whatever the file beside it holds, and is not signed again', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    const send = { keeps: true, each: { state: 'sent' } };
    bench.answers({ send });
    await bench.pass();
    writeFileSync(bench.signedPath(HOME_ENTRY), JSON.stringify({ ...bench.signed(HOME_ENTRY), signature: `0x${'ab'.repeat(65)}` }));
    assert.deepEqual(await bench.pass(), NOTHING);
    bench.answers({ send: { keeps: true } });
    assert.deepEqual([gist(await bench.pass()), bench.signedFor()], [RECORDED, [HOME_ENTRY]]);
  }));

test('the end of an entry that is settled while its signature does not fit is taken once a signature names the same commitment as the end', () =>
  RecordBench.use(TWO, async (bench) => {
    const send = { settled: [HOME_ENTRY] };
    bench.answers({ sign: { [HOME_ENTRY]: { finds: otherBytes(bench) } }, send });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY).map(([event]) => event), bench.endedOnes()], [['signed', 'waiting'], [OVER_ENTRY]]);
    bench.answers({ send });
    assert.deepEqual([gist(await bench.pass()), bench.endedOnes()], [RECORDED, [...TWO].sort()]);
  }));

test('the end of an entry whose signature send-entries said does not fit is taken also while its account cannot sign again, with its own commitment, and is told once', () =>
  RecordBench.use(TWO, async (bench) => {
    await keepsOneThatDoesNotFit(bench);
    const proof = bench.proofOf(HOME_ENTRY, { state: 'not recorded' });
    assert.notEqual(proof['commitment'], bench.signed(HOME_ENTRY)?.commitment);
    bench.answers({ sign: { [HOME_ENTRY]: { refusal: 'KEYSTORE' } }, send: { settled: [HOME_ENTRY], entries: { [HOME_ENTRY]: proof } } });
    assert.deepEqual([gist(await bench.pass()), bench.endedOnes()], [[[HOME_ENTRY, 'not recorded', null]], [...TWO].sort()]);
    assert.equal(bench.note(HOME_ENTRY).events.at(-1)?.commitment, proof['commitment']);
    leavesWork(bench);
    const runs = bench.sentOnes().length;
    bench.answers({ send: { left: [proof] } });
    assert.deepEqual([await bench.pass(), bench.endedOnes(), bench.sentOnes().length], [NOTHING, [...TWO].sort(), runs + 1]);
  }));

test('an entry that is never signed again, beside a signature that is not its own, stays open whatever end is said of it, and goes on to its end once a person takes its file out of recording/', () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.answers({ send: { each: IS_OVER } });
    await bench.pass();
    writeFileSync(bench.entryPath(HOME_ENTRY), otherBytes(bench));
    const send = { settled: [HOME_ENTRY] };
    bench.answers({ sign: { [HOME_ENTRY]: { refusal: 'ENTRY_TEXT' } }, send });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'refused', 'ENTRY_TEXT']]);
    bench.answers({ send });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'waiting', 'OTHER_COMMITMENT']]);
    assert.deepEqual([await bench.pass(), bench.endedOnes(), signings(bench)], [NOTHING, [], 2]);
    renameSync(join(bench.bench.home, 'recording', `${HOME_ENTRY}.json`), join(bench.bench.root, 'set-aside.json'));
    await bench.pass();
    assert.deepEqual([gist(await bench.pass()), bench.endedOnes(), signings(bench)], [RECORDED, [HOME_ENTRY], 3]);
  }));

/** How a second signing ends, by whether someone writes in the entry's file while it runs. */
const SECOND_SIGNINGS: Record<string, { writes: boolean; gives: unknown[]; sent: string[] }> = {
  'with other bytes since: it is not sent, and the older signature stays': { writes: true, gives: [[HOME_ENTRY, 'refused', 'ENTRY_CHANGED']], sent: [OVER_ENTRY] },
  'with the same bytes: it goes on with the newer one': { writes: false, gives: [[HOME_ENTRY, 'signed', null], ...RECORDED], sent: TWO },
};

for (const [what, { writes, gives, sent }] of Object.entries(SECOND_SIGNINGS)) {
  test(`an entry that is signed a second time, ${what}`, () =>
    RecordBench.use(TWO, async (bench) => {
      const send = { entries: { [OVER_ENTRY]: WAITS } };
      bench.answers({ send: { entries: { ...send.entries, [HOME_ENTRY]: IS_OVER } } });
      await bench.pass();
      const [text, older] = [bench.entries()[HOME_ENTRY] ?? '', readFileSync(bench.signedPath(HOME_ENTRY), 'utf8')];
      const again: SignAnswer = { expiry: LATER_END, ...(writes ? { writes: otherBytes(bench) } : {}) };
      bench.answers({ send, sign: { [HOME_ENTRY]: again } });
      assert.deepEqual([gist(await bench.pass()), bench.sentOnes().at(-1)], [gives, sent]);
      if (!writes) return;
      assert.deepEqual([readFileSync(bench.signedPath(HOME_ENTRY), 'utf8'), bench.note(HOME_ENTRY).olderSignatures], [older, []]);
      writeFileSync(bench.entryPath(HOME_ENTRY), text);
      bench.answers({ send, sign: { [EACH]: { expiry: LATER_END } } });
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], ...RECORDED]);
      assert.deepEqual(bench.note(HOME_ENTRY).olderSignatures, [JSON.parse(older)]);
    }));
}
