import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonicalize } from './canonical.js';
import { EACH, FIRST_END, gist, gistOf, HOME_ENTRY, LATER_END, OVER_ENTRY, PROOF, RecordBench, TRANSACTION, type RecordEnd, type SignAnswer } from './testFixtures/recordBench.js';

const TWO = [HOME_ENTRY, OVER_ENTRY];
const NOTHING: RecordEnd = { code: 0, out: [], err: [] };
const WAITS = { state: 'waiting', reason: 'SHORT_OF_POL', transactions: [], block: null };
const RECORDED = [[HOME_ENTRY, 'recorded', null]];

/** Other bytes that the entry of the home team can have: another price, at which its rule takes the same side. */
function otherBytes(bench: RecordBench): string {
  const said = JSON.parse(bench.entries()[HOME_ENTRY] ?? '') as { price: { away: number; home: number } };
  return canonicalize({ ...said, price: { ...said.price, home: said.price.home + 1 } });
}

/** The signature that `sign-entry` makes for the bytes that the entry has now. */
const fitting = (bench: RecordBench): unknown => bench.signedUntil(HOME_ENTRY, FIRST_END).signature;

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
    mkdirSync(bench.senderFolder('open'), { recursive: true });
    writeFileSync(join(bench.senderFolder('open'), 'work.json'), '{}');
    const runs = bench.sentOnes().length;
    bench.answers({ send: { left: [proof] } });
    assert.deepEqual([await bench.pass(), bench.endedOnes(), bench.sentOnes().length], [NOTHING, [...TWO].sort(), runs + 1]);
  }));

/** How a second signing ends, by whether someone writes in the entry's file while it runs. */
const SECOND_SIGNINGS: Record<string, { writes: boolean; gives: unknown[]; sent: string[] }> = {
  'with other bytes since: it is not sent, and the older signature stays': { writes: true, gives: [[HOME_ENTRY, 'refused', 'ENTRY_CHANGED']], sent: [OVER_ENTRY] },
  'with the same bytes: it goes on with the newer one': { writes: false, gives: [[HOME_ENTRY, 'signed', null], ...RECORDED], sent: TWO },
};

for (const [what, { writes, gives, sent }] of Object.entries(SECOND_SIGNINGS)) {
  test(`an entry that is signed a second time, ${what}`, () =>
    RecordBench.use(TWO, async (bench) => {
      const isOver = { state: 'waiting', reason: 'ATTEMPT_OVER', transactions: [TRANSACTION], block: PROOF };
      const send = { entries: { [OVER_ENTRY]: WAITS } };
      bench.answers({ send: { entries: { ...send.entries, [HOME_ENTRY]: isOver } } });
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
