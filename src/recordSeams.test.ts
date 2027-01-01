import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { diskSteps, type DiskStep } from './testFixtures/diskSteps.js';
import { fileLock } from './testFixtures/picksBench.js';
import { gist, gistOf, HOME_ENTRY, LATER_END, MODEL_ENTRIES, OVER_ENTRY, PROOF, RecordBench, TRANSACTION, type Answers, type RecordEnd } from './testFixtures/recordBench.js';
import { stoppedAt } from './testFixtures/stoppedAt.js';

const [, MODEL_TOTAL] = MODEL_ENTRIES as [string, string];
const WAITS = { state: 'waiting', reason: 'SHORT_OF_POL', transactions: [], block: null };
const IS_OVER = { state: 'waiting', reason: 'ATTEMPT_OVER', transactions: [TRANSACTION], block: PROOF };

const placeOf = (steps: readonly DiskStep[], isIt: (step: DiskStep) => boolean): number => {
  const at = steps.findIndex(isIt);
  assert.notEqual(at, -1, `no such step in ${JSON.stringify(steps)}`);
  return at;
};

/** The place in these steps from which a file is on the disk under its name: its bytes are flushed before it gets the name, and its folder after it, but on Windows. */
function placeOnDisk(steps: readonly DiskStep[], path: string): number {
  const named = placeOf(steps, ({ to }) => to === path);
  const beside = steps[named]?.path;
  const written = placeOf(steps, (step) => step.name === 'writeFileSync' && step.path === beside);
  const flushed = placeOf(steps, (step) => step.name === 'fsyncSync' && step.path === beside);
  assert.ok(written < flushed && flushed < named, `${path} is flushed after it is written and before it has its name`);
  if (process.platform === 'win32') return named;
  return named + placeOf(steps.slice(named), ({ name, path: folder }) => name === 'fsyncSync' && folder === dirname(path));
}

const notePath = (bench: RecordBench): string => join(bench.bench.home, 'recording', `${HOME_ENTRY}.json`);
const endedPath = (bench: RecordBench): string => join(bench.bench.home, 'recording', 'ended', `${HOME_ENTRY}.json`);

/** One seam of a pass: what stands before it, what the pass gets, the file that must be on the disk, the step that waits for that, and what holds after a stop. */
interface Seam {
  before: Answers;
  answers: Answers;
  kept: (bench: RecordBench) => string;
  waits: (bench: RecordBench, step: DiskStep) => boolean;
  holds: (bench: RecordBench, older: string, place: string) => void;
}

const SEAMS: Record<string, Seam> = {
  'an older signature is on the disk among the older ones before a newer one takes its place': {
    before: { send: { each: IS_OVER } },
    answers: { sign: { [HOME_ENTRY]: { expiry: LATER_END } } },
    kept: notePath,
    waits: (bench, { to }) => to === bench.signedPath(HOME_ENTRY),
    holds: (bench, older, place) => {
      const lines = [bench.signed(HOME_ENTRY), ...bench.note(HOME_ENTRY).olderSignatures].map((line) => JSON.stringify(line));
      assert.ok(lines.includes(JSON.stringify(JSON.parse(older))), place);
    },
  },
  'the file of an end is on the disk before the one of an entry with no end is taken away': {
    before: { send: { each: WAITS } },
    answers: {},
    kept: endedPath,
    waits: (bench, { name, path }) => name === 'rmSync' && path === notePath(bench),
    holds: (bench, _, place) => assert.equal(bench.note(HOME_ENTRY).events[0]?.event, 'signed', place),
  },
};

for (const [what, { before, answers, kept, waits, holds }] of Object.entries(SEAMS)) {
  const upToIt = async (bench: RecordBench): Promise<string> => {
    bench.answers(before);
    await bench.pass();
    bench.answers(answers);
    return readFileSync(bench.signedPath(HOME_ENTRY), 'utf8');
  };

  test(`${what}, and a stop at each step between them loses nothing: the next pass goes on to the end`, async () => {
    let [first, last] = [0, 0];
    await RecordBench.use([HOME_ENTRY], async (bench) => {
      await upToIt(bench);
      const steps = await diskSteps(() => bench.pass());
      last = placeOf(steps, (step) => waits(bench, step));
      first = placeOf(steps, ({ path }) => path !== kept(bench) && path.startsWith(kept(bench)));
      assert.ok(placeOnDisk(steps, kept(bench)) < last, JSON.stringify(steps));
      assert.deepEqual(bench.endedOnes(), [HOME_ENTRY]);
    });
    assert.ok(first < last);
    for (let number = first + 1; number <= last + 2; number += 1) {
      await RecordBench.use([HOME_ENTRY], async (bench) => {
        const older = await upToIt(bench);
        assert.ok(await stoppedAt(number, () => bench.pass()));
        rmSync(join(bench.bench.home, 'recording', 'pass.lock.held'), { force: true });
        holds(bench, older, String(number));
        await bench.pass();
        const { events } = bench.note(HOME_ENTRY);
        assert.deepEqual([bench.endedOnes(), events.filter(({ event }) => event === 'recorded').length], [[HOME_ENTRY], 1], String(number));
        holds(bench, older, String(number));
      });
    }
  });
}

for (const isAlone of [true, false]) {
  test(`${isAlone ? 'one writer' : 'two writers at one moment'} for the file of a signature: ${isAlone ? 'it is kept' : 'the second one is refused, and nothing is written over'}`, () =>
    RecordBench.use([HOME_ENTRY, OVER_ENTRY], async (bench) => {
      const path = bench.signedPath(HOME_ENTRY);
      const others = "another writer's text";
      const ends: RecordEnd[] = [];
      const isFlushOfIt = ({ name, path: at }: DiskStep): boolean => name === 'fsyncSync' && at.startsWith(path);
      const steps = await diskSteps(
        async () => ends.push(await bench.pass()),
        (step) => {
          if (!isAlone && isFlushOfIt(step)) writeFileSync(path, others);
        },
      );
      assert.equal(steps.filter(isFlushOfIt).length, 1);
      const goesOn = [['signed', null], ['recorded', null]];
      const gives = isAlone ? goesOn : [['refused', 'SIGNED_FILE']];
      assert.deepEqual(ends.map((end) => [gistOf(end, HOME_ENTRY), gistOf(end, OVER_ENTRY)]), [[gives, goesOn]]);
      if (isAlone) return assert.equal(bench.signed(HOME_ENTRY)?.state, 'signed');
      assert.equal(readFileSync(path, 'utf8'), others);
      bench.remove(`${HOME_ENTRY}.signed`);
      assert.deepEqual(gist(await bench.pass()), [[HOME_ENTRY, 'signed', null], [HOME_ENTRY, 'recorded', null]]);
    }));
}

/** An entry in whose file something writes while the stand-in is to write in another one, by whether the bench names it. */
const WRITTEN: Record<string, { entry: string; isSeen: boolean }> = {
  'another entry': { entry: MODEL_TOTAL, isSeen: true },
  'the entry that the case names': { entry: HOME_ENTRY, isSeen: false },
};

for (const [which, { entry, isSeen }] of Object.entries(WRITTEN)) {
  test(`the cases see a change in the file of any entry but the one that they change themselves: a change in ${which}`, () =>
    RecordBench.use([HOME_ENTRY, MODEL_TOTAL], async (bench) => {
      bench.answers({ sign: { [HOME_ENTRY]: { writes: `${bench.entries()[HOME_ENTRY]}\n` } } });
      const lock = (path: string): ReturnType<typeof fileLock> => {
        appendFileSync(bench.entryPath(entry), '\n');
        return fileLock(path);
      };
      const pass = bench.pass({ lock });
      if (isSeen) await assert.rejects(pass, assert.AssertionError);
      else assert.equal((await pass).code, 0);
      assert.ok(existsSync(bench.entryPath(entry)));
    }));
}
