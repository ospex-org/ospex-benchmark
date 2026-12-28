import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { kernelLock } from './kernelGuard.js';
import { argvOf, ask, CANADIENS, CANADIENS_ANSWER, filesUnder, KEYS, PISTONS, PISTONS_ANSWER, PLAIN, provider, readJson, scored, SEARCH } from './testFixtures/askBench.js';
import { Bench, CAPTURED_AT_MS, ended, until } from './testFixtures/picksBench.js';

const linuxOnly = { skip: process.platform === 'linux' ? false : 'this system has no flock' };
const notOnLinux = { skip: process.platform === 'linux' ? 'this system has flock' : false };

const RUNNING = 'Another ask of this entrant for this game is running.';
const START_MS = Date.parse('2026-12-28T00:00:00Z');
const GOOD = JSON.stringify(PISTONS_ANSWER);

/** The time of each stopped ask that the newest record in a folder tells of, and what is said of its cost. */
function toldIn(bench: Bench, folder: string): unknown {
  const records = join(bench.home, folder, 'records');
  return readJson(join(records, readdirSync(records).sort().at(-1) ?? ''))['stoppedBefore'];
}
const stoppedAt = (...times: number[]): unknown => times.map((at) => ({ at: new Date(at).toISOString(), cost: 'not known' }));

/** An ask that is stopped while its model is asked. */
const stop = (bench: Bench, at: number): Promise<void> =>
  assert.rejects(ask(bench, argvOf(PISTONS), { ...scored(bench), clock: () => at, call: () => Promise.reject(new Error('stopped here')) }), /stopped here/);

test('never two asks of one entrant and one game at once: the second makes no call, and another entrant or game is not held up', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const { call, sent } = provider(GOOD);
    let answerNow = (): void => undefined;
    const waits = new Promise<void>((resolve) => (answerNow = resolve));
    const first = ask(bench, argvOf(PISTONS), { ...over, call: (...args) => waits.then(() => call(...args)) });
    assert.deepEqual(await ask(bench, argvOf(PISTONS), over), { code: 1, out: [], err: [RUNNING] });
    assert.equal((await ask(bench, argvOf(PISTONS, PLAIN), { ...over, call: provider(GOOD).call })).code, 0);
    assert.equal((await ask(bench, argvOf(CANADIENS), { ...over, call: provider(JSON.stringify(CANADIENS_ANSWER)).call })).code, 0);
    answerNow();
    assert.deepEqual([(await first).code, sent.length], [0, 1]);
  }));

test('an ask that was stopped does not stop the next one, whose record tells of it with its time and a cost that is not known; the one after tells of none', () =>
  Bench.use(async (bench) => {
    const over = { ...scored(bench), call: provider('{}').call };
    await stop(bench, CAPTURED_AT_MS);
    assert.deepEqual(filesUnder(bench), []);
    await stop(bench, CAPTURED_AT_MS + 1000);
    for (const [at, told] of [[2000, stoppedAt(CAPTURED_AT_MS, CAPTURED_AT_MS + 1000)], [3000, []]] as const) {
      assert.equal((await ask(bench, argvOf(PISTONS), { ...over, clock: () => CAPTURED_AT_MS + at })).code, 1);
      assert.deepEqual(toldIn(bench, 'answers'), told);
    }
  }));

test('an ask that is not made is told of by no record, and what was stopped before it still is', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const isNotMade = async (): Promise<void> => {
      assert.deepEqual(await ask(bench, argvOf(PISTONS), { ...over, clock: () => START_MS }), { code: 1, out: [], err: ['Game 769 has started.'] });
    };
    await isNotMade();
    await stop(bench, CAPTURED_AT_MS);
    await isNotMade();
    assert.equal((await ask(bench, argvOf(PISTONS), { ...over, call: provider(GOOD).call })).code, 0);
    assert.deepEqual(toldIn(bench, 'answers'), stoppedAt(CAPTURED_AT_MS));
  }));

test('two asks at once after one that was stopped: one goes on and tells of it, and one stops', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(GOOD);
    const over = { ...scored(bench), call };
    await stop(bench, CAPTURED_AT_MS);
    const ends = await Promise.all([ask(bench, argvOf(PISTONS), over), ask(bench, argvOf(PISTONS), over)]);
    assert.deepEqual([ends.map(({ code }) => code).sort(), ends.flatMap(({ err }) => err), sent.length], [[0, 1], [RUNNING], 1]);
    assert.deepEqual(toldIn(bench, 'answers'), stoppedAt(CAPTURED_AT_MS));
  }));

test('never a call when the times of the stopped asks cannot be read', () =>
  Bench.use(async (bench) => {
    await stop(bench, CAPTURED_AT_MS);
    const file = join('answers', 'locks', `${SEARCH}.769.open.json`);
    for (const text of ['', '{}', '["yesterday"]']) {
      writeFileSync(join(bench.home, file), text);
      assert.deepEqual(await ask(bench, argvOf(PISTONS), scored(bench)), { code: 1, out: [], err: [`The file ${file} cannot be read.`] });
      assert.equal(readFileSync(join(bench.home, file), 'utf8'), text);
    }
  }));

test('never a call without a lock: where the system has none, the ask says so', notOnLinux, () =>
  Bench.use(async (bench) => {
    const end = await ask(bench, argvOf(PISTONS), { lock: kernelLock });
    assert.deepEqual(end, { code: 1, out: [], err: ['This system gives no kernel lock through /usr/bin/flock, and no model is asked without one.'] });
  }));

test("the system's own lock, in processes of their own: one that is killed leaves it, and of two at once after it one goes on and one stops", linuxOnly, () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const called = join(bench.root, 'called');
    const start = (): ReturnType<Bench['askWithNoEnd']> => bench.askWithNoEnd(argvOf(PISTONS));
    const refused = { code: 1, out: '', err: `${RUNNING}\n` };

    const first = start();
    const firstEnd = ended(first);
    await until('the first call', () => existsSync(called));
    assert.deepEqual(await ended(start()), refused);
    first.kill('SIGKILL');
    await firstEnd;
    rmSync(called);

    const both = [start(), start()];
    const ends = both.map((each) => ended(each));
    await until('one call of the two', () => existsSync(called));
    assert.deepEqual(await Promise.race(ends), refused);
    for (const each of both) each.kill('SIGKILL');
    await Promise.all(ends);

    assert.equal((await ask(bench, argvOf(PISTONS), { lock: kernelLock, call: provider(GOOD).call })).code, 0);
    assert.deepEqual(toldIn(bench, 'trials'), stoppedAt(CAPTURED_AT_MS, CAPTURED_AT_MS));
  }));
