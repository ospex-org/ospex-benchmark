import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FIRST_END, GAME, gist, gistOf, HOME_ENTRY, MODEL_ENTRIES, RecordBench, ROWS, TRANSACTION, type RecordEnd, type SendAnswer } from './testFixtures/recordBench.js';

const [MODEL_MONEYLINE, MODEL_TOTAL] = MODEL_ENTRIES as [string, string];
const THREE = [HOME_ENTRY, MODEL_MONEYLINE, MODEL_TOTAL];
const HOME = 'baseline-home';
const NOTHING: RecordEnd = { code: 0, out: [], err: [] };
const WAITS = { state: 'waiting', reason: 'SHORT_OF_POL', transactions: [], block: null };
/** Made-up commitments of entries that are in no file here. */
const [OLDER, OLDEST] = [`0x${'c'.repeat(64)}`, `0x${'e'.repeat(64)}`];

type Fields = Record<string, unknown>;
const UNSAID: Fields = { author: null, game: null, format: null, commitment: null };
const ENDS = ['recorded', 'not recorded'];
/** What the line of a proved end says beside its state: whose entry it is, and the final block. */
const PARTS = ['author', 'game', 'format', 'commitment', 'block'];

const leavesOut = (bench: RecordBench): void => bench.bench.lists(ROWS.filter(({ entrant }) => entrant !== HOME));
const amongOthers = (line: Fields): SendAnswer => ({ each: WAITS, left: [line] });

/** Where the line of an entry can stand, by what became of the entry since it was signed. */
const PLACES: Record<string, { since: (bench: RecordBench) => void; saying: (line: Fields) => SendAnswer }> = {
  'that is given': { since: () => undefined, saying: (line) => ({ each: WAITS, entries: { [HOME_ENTRY]: line } }) },
  'that fails a check since': { since: leavesOut, saying: amongOthers },
  'whose file is gone': { since: (bench) => bench.remove(`${HOME_ENTRY}.entry`), saying: amongOthers },
  'whose file and signature are gone': {
    since: (bench) => {
      for (const ending of ['entry', 'signed']) bench.remove(`${HOME_ENTRY}.${ending}`);
    },
    saying: amongOthers,
  },
};

for (const state of ENDS) {
  for (const [which, { since, saying }] of Object.entries(PLACES)) {
    test(`an end is taken from a whole line, which says whose entry it is and at which block: ${state}, for an entry ${which}`, () =>
      RecordBench.use(THREE, async (bench) => {
        const whole = bench.proofOf(HOME_ENTRY, { state });
        bench.answers({ send: { each: WAITS } });
        await bench.pass();
        since(bench);
        for (const part of PARTS) {
          bench.answers({ send: saying({ ...whole, [part]: null }) });
          const { code, err } = await bench.pass();
          assert.deepEqual([code, err, bench.endedOnes()], [0, [], []], part);
        }
        bench.answers({ send: saying(whole) });
        assert.deepEqual(gistOf(await bench.pass(), HOME_ENTRY), [[state, null]]);
        assert.deepEqual([bench.endedOnes(), bench.note(HOME_ENTRY).events.at(-1)?.commitment], [[HOME_ENTRY], whole['commitment']]);
      }));
  }
}

/** Fields that a line at the first place has where it is another entry's. */
const OF_ANOTHER: Record<string, Fields> = {
  'its commitment': { commitment: OLDER },
  'its name': { entry: MODEL_TOTAL },
  'its place': { entry: 'entry 2' },
  'a place after all that are given': { entry: 'entry 4' },
};

for (const [what, own] of Object.entries(OF_ANOTHER)) {
  test(`the end of an entry that is given is in the line of that entry alone, by its name or its own place, and not in one with another entry's: ${what}`, () =>
    RecordBench.use(THREE, async (bench) => {
      bench.answers({ send: { each: WAITS, entries: { [HOME_ENTRY]: bench.proofOf(HOME_ENTRY, own) } } });
      const end = await bench.pass();
      assert.deepEqual([gistOf(end, HOME_ENTRY).map(([event]) => event), bench.endedOnes()], [['signed', 'waiting'], []]);
      bench.answers({ send: { each: WAITS, entries: { [HOME_ENTRY]: bench.proofOf(HOME_ENTRY, { entry: 'entry 1' }) } } });
      assert.deepEqual([gist(await bench.pass()), bench.endedOnes()], [[[HOME_ENTRY, 'recorded', null]], [HOME_ENTRY]]);
    }));
}

test('an older entry with the name of one that fails a check is followed under its commitment, and the one that is here has its own end', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ send: { each: WAITS } });
    await bench.pass();
    leavesOut(bench);
    bench.answers({ send: amongOthers(bench.proofOf(HOME_ENTRY, { commitment: OLDER })) });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY), gistOf(end, OLDER)], [[['refused', 'ENTRANT_NOT_LISTED']], [['recorded', null]]]);
    assert.deepEqual(bench.endedOnes(), [OLDER]);
    bench.bench.lists(ROWS);
    bench.answers({});
    assert.deepEqual(gistOf(await bench.pass(), HOME_ENTRY), [['recorded', null]]);
    assert.deepEqual(bench.endedOnes(), [OLDER, ...THREE].sort());
  }));

test('an older entry with the name of one that is given is followed under its commitment, whichever of the two ends first', () =>
  RecordBench.use(THREE, async (bench) => {
    const older = (own: Fields): Fields => bench.proofOf(HOME_ENTRY, { commitment: OLDER, transactions: [TRANSACTION], ...own });
    const oldest = (own: Fields): Fields => older({ commitment: OLDEST, ...own });
    const isSent = { state: 'sent', block: null };
    const current = bench.proofOf(HOME_ENTRY);
    bench.answers({ send: { each: WAITS, left: [older(isSent), oldest(isSent)] } });
    assert.deepEqual(gist(await bench.pass()).filter(([, event]) => event === 'sent'), [[OLDER, 'sent', null], [OLDEST, 'sent', null]]);

    bench.answers({ send: { each: WAITS, left: [older({}), oldest(isSent)] } });
    assert.deepEqual([gist(await bench.pass()), bench.endedOnes()], [[[OLDER, 'recorded', null]], [OLDER]]);

    bench.answers({ send: { each: WAITS, entries: { [HOME_ENTRY]: current }, left: [older({}), oldest(isSent)] } });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'recorded', null]]);
    bench.answers({ send: { each: WAITS, left: [current, oldest({})] } });
    assert.deepEqual(gist(await bench.pass()), [[OLDEST, 'recorded', null]]);
    assert.deepEqual([bench.endedOnes(), await bench.pass()], [[OLDER, OLDEST, HOME_ENTRY].sort(), NOTHING]);
  }));

test('an entry with no file here whose name cannot be said is followed under its commitment, whatever number stands for its name', () =>
  RecordBench.use(THREE, async (bench) => {
    const unnamed = (place: number, commitment: string): Fields => bench.proofOf(HOME_ENTRY, { entry: `entry ${place}`, commitment });
    bench.answers({ send: { each: WAITS, left: [unnamed(9, OLDER)] } });
    assert.deepEqual(gist(await bench.pass()).filter(([, event]) => event === 'recorded'), [[OLDER, 'recorded', null]]);
    bench.answers({ send: { each: WAITS, left: [unnamed(9, OLDEST)] } });
    assert.deepEqual([gist(await bench.pass()), bench.endedOnes()], [[[OLDEST, 'recorded', null]], [OLDER, OLDEST]]);
  }));

test('an entry that fails a check since does not end by a line with the commitment of its signature and the author, the game or the format of another one', () =>
  RecordBench.use(THREE, async (bench) => {
    const others: Fields[] = [{ author: bench.proofOf(MODEL_TOTAL)['author'] }, { game: '779' }, { format: 'ospex.person-pick.v1' }];
    bench.answers({ send: { each: WAITS } });
    await bench.pass();
    leavesOut(bench);
    for (const own of others) {
      bench.answers({ send: amongOthers(bench.proofOf(HOME_ENTRY, own)) });
      await bench.pass();
      assert.equal(bench.endedOnes().includes(HOME_ENTRY), false, JSON.stringify(own));
    }
    bench.answers({ send: amongOthers(bench.proofOf(HOME_ENTRY)) });
    await bench.pass();
    assert.equal(bench.endedOnes().includes(HOME_ENTRY), true);
  }));

test('an entry that fails a check since is found by the commitment of its signature also where a place stands for its name', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ send: { each: WAITS } });
    await bench.pass();
    leavesOut(bench);
    bench.answers({ send: amongOthers(bench.proofOf(HOME_ENTRY, { entry: 'entry 9' })) });
    assert.deepEqual([gist(await bench.pass()), bench.endedOnes()], [[[HOME_ENTRY, 'recorded', null]], [HOME_ENTRY]]);
  }));

test('two entries with one name and no file here each have their end: the first under the name, and the other under its commitment', () =>
  RecordBench.use(THREE, async (bench) => {
    const [first, other] = [bench.proofOf(HOME_ENTRY), bench.proofOf(HOME_ENTRY, { commitment: OLDER, state: 'not recorded' })];
    bench.answers({ send: { each: WAITS } });
    await bench.pass();
    for (const ending of ['entry', 'signed']) bench.remove(`${HOME_ENTRY}.${ending}`);
    bench.answers({ send: { each: WAITS, left: [first, other] } });
    assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'recorded', null], [OLDER, 'not recorded', null]]);
    assert.deepEqual([bench.endedOnes(), await bench.pass()], [[OLDER, HOME_ENTRY].sort(), NOTHING]);
  }));

test('a file of an entry that holds no commitment and no last word of send-entries is read as any other one: an open one goes on, and an ended one stays ended', () =>
  RecordBench.use(THREE, async (bench) => {
    const withoutBoth = (path: string): void => {
      const file = join(bench.bench.home, 'recording', path);
      const { lastOfSending: _, ...note } = JSON.parse(readFileSync(file, 'utf8')) as { lastOfSending: unknown; events: Fields[] };
      writeFileSync(file, JSON.stringify({ ...note, events: note.events.map(({ commitment: __, ...event }) => event) }));
    };
    bench.answers({ send: { entries: { [HOME_ENTRY]: WAITS } } });
    await bench.pass();
    withoutBoth(`${HOME_ENTRY}.json`);
    withoutBoth(join('ended', `${MODEL_TOTAL}.json`));
    const ended = bench.proofOf(MODEL_TOTAL);
    bench.answers({ send: { left: [ended] } });
    assert.deepEqual(await bench.pass().then(({ err, ...end }) => [err, gist({ err, ...end })]), [[], [[HOME_ENTRY, 'recorded', null]]]);
    assert.deepEqual(bench.endedOnes(), [...THREE].sort());
  }));

test('a line that proves nothing may leave out whose entry it is: it is said, and nothing ends by it', () =>
  RecordBench.use(THREE, async (bench) => {
    const left = ['sent', 'waiting', 'not known'].map((state, at) => ({ ...UNSAID, entry: `entry ${at + 4}`, state, reason: 'NODE_SILENT', transactions: [], block: null }));
    bench.answers({ send: { each: { ...UNSAID, ...WAITS }, left } });
    const end = await bench.pass();
    assert.deepEqual(gist(end).filter(([, event]) => event !== 'signed'), [
      ...THREE.map((name) => [name, 'waiting', 'SHORT_OF_POL']),
      ...left.map(({ entry, state }) => [entry, state, 'NODE_SILENT']),
    ]);
    assert.deepEqual([await bench.pass(), bench.endedOnes()], [NOTHING, []]);
  }));

test('a run that read its folder and was stopped then has its proved ends taken, of an entry that is given and of one with no file here', () =>
  RecordBench.use(THREE, async (bench) => {
    const gone = bench.proofOf(HOME_ENTRY);
    bench.answers({ send: { each: WAITS } });
    await bench.pass();
    bench.remove(`${HOME_ENTRY}.entry`);
    const isNotKnown = { state: 'not known', reason: 'NODE_SILENT', transactions: [], block: null };
    const over = { state: 'stopped', refusal: 'NODE_SILENT' };
    bench.answers({ send: { over, entries: { [MODEL_TOTAL]: isNotKnown }, left: [gone] } });
    assert.deepEqual(gist(await bench.pass()).sort(), [[HOME_ENTRY, 'recorded', null], [MODEL_MONEYLINE, 'recorded', null], [MODEL_TOTAL, 'not known', 'NODE_SILENT']].sort());
    assert.deepEqual(bench.endedOnes(), [HOME_ENTRY, MODEL_MONEYLINE].sort());
  }));

/** What a refused run says of each entry, by how far it came. */
const REFUSED_RUNS: Record<string, { refusal: string; complete: boolean; each: Fields }> = {
  'before it read its own folder': { refusal: 'ANOTHER_PASS', complete: false, each: { ...UNSAID, state: 'not known' } },
  'after it read its own folder': { refusal: 'WRONG_PASSWORD', complete: true, each: { commitment: null, state: 'waiting' } },
};

for (const [when, { refusal, complete, each }] of Object.entries(REFUSED_RUNS)) {
  test(`a run that is refused ${when} proves no end: each entry has the reason that its line gives, and the next pass goes on with the same signatures`, () =>
    RecordBench.use(THREE, async (bench) => {
      bench.answers({ send: { over: { state: 'refused', refusal, complete }, each: { ...WAITS, ...each, reason: refusal } } });
      assert.deepEqual(gist(await bench.pass()).filter(([, event]) => event !== 'signed'), THREE.map((name) => [name, each['state'], refusal]));
      assert.deepEqual([await bench.pass(), bench.endedOnes()], [NOTHING, []]);
      bench.answers({});
      await bench.pass();
      assert.deepEqual([bench.endedOnes(), bench.signedFor()], [[...THREE].sort(), THREE]);
    }));
}

test('send-entries that cannot be started is tried once in a pass, each entry says so, and the next pass sends them with the same signatures', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ send: { each: WAITS } });
    await bench.pass();
    let started = 0;
    const count = (): void => void (started += 1);
    const program = process.execPath;
    subscribe('child_process', count);
    process.execPath = join(bench.bench.root, 'no-such-program');
    try {
      const end = await bench.pass();
      assert.deepEqual([end.code, gist(end)], [0, THREE.map((name) => [name, 'waiting', 'SEND_NOT_STARTED'])]);
      assert.match(end.out.at(-1)?.says ?? '', /could not be started\. The next pass sends the entry\.$/);
    } finally {
      process.execPath = program;
      unsubscribe('child_process', count);
    }
    assert.deepEqual([started, bench.endedOnes()], [1, []]);
    bench.answers({});
    await bench.pass();
    assert.deepEqual([bench.endedOnes(), bench.signedFor()], [[...THREE].sort(), THREE]);
  }));

test('the stand-in for send-entries holds the signature to the bytes of the entry, as send-entries does: one that does not fit is that entry\'s own reason, and a settled entry needs none', () =>
  RecordBench.use(THREE, async (bench) => {
    bench.answers({ sign: { [HOME_ENTRY]: { over: { signature: `0x${'ab'.repeat(65)}` } } } });
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY).at(-1), bench.endedOnes()], [['waiting', 'NOT_SIGNED'], [MODEL_MONEYLINE, MODEL_TOTAL].sort()]);
    assert.deepEqual([bench.signed(HOME_ENTRY)?.game, bench.signed(HOME_ENTRY)?.expiry], [GAME, FIRST_END]);
    bench.answers({ sign: { [HOME_ENTRY]: { refusal: 'NODE_SILENT' } }, send: { settled: [HOME_ENTRY] } });
    assert.deepEqual(gistOf(await bench.pass(), HOME_ENTRY), [['recorded', null]]);
  }));
