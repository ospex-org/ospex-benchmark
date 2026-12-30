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

/** For each market the time of each stopped call that its newest record in a folder tells of, and what is said of its cost. */
function toldIn(bench: Bench, folder: string): Record<string, unknown> {
  const records = join(bench.home, folder, 'records');
  return Object.fromEntries(
    readdirSync(records)
      .sort()
      .map((name) => readJson(join(records, name)))
      .map(({ markets, stoppedBefore }) => [String(markets), stoppedBefore]),
  );
}
const stoppedAt = (...times: number[]): unknown => times.map((at) => ({ at: new Date(at).toISOString(), cost: 'not known' }));

/** An ask that is stopped while its model is asked, once for each market. */
async function stop(bench: Bench, at: number): Promise<void> {
  const { code, out, err } = await ask(bench, argvOf(PISTONS), { ...scored(bench), clock: () => at, call: () => Promise.reject(new Error('stopped here')) });
  assert.deepEqual([code, out, err.map((line) => line.includes('stopped here'))], [1, [], [true, true]]);
}

test('never two asks of one entrant and one game at once: the second makes no call, and another entrant or game is not held up', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const { call, sent } = provider(PISTONS_ANSWER);
    let answerNow = (): void => undefined;
    const waits = new Promise<void>((resolve) => (answerNow = resolve));
    const first = ask(bench, argvOf(PISTONS), { ...over, call: (...args) => waits.then(() => call(...args)) });
    assert.deepEqual(await ask(bench, argvOf(PISTONS), over), { code: 1, out: [], err: [RUNNING] });
    assert.equal((await ask(bench, argvOf(PISTONS, PLAIN), { ...over, call: provider(PISTONS_ANSWER).call })).code, 0);
    assert.equal((await ask(bench, argvOf(CANADIENS), { ...over, call: provider(CANADIENS_ANSWER).call })).code, 0);
    answerNow();
    assert.deepEqual([(await first).code, sent.length], [0, 2]);
  }));

test('an ask that was stopped does not stop the next one, whose record tells of it with its time and a cost that is not known; the one after tells of none', () =>
  Bench.use(async (bench) => {
    const over = { ...scored(bench), call: provider('{}').call };
    await stop(bench, CAPTURED_AT_MS);
    assert.deepEqual(filesUnder(bench), []);
    await stop(bench, CAPTURED_AT_MS + 1000);
    for (const [at, told] of [[2000, stoppedAt(CAPTURED_AT_MS, CAPTURED_AT_MS + 1000)], [3000, []]] as const) {
      assert.equal((await ask(bench, argvOf(PISTONS), { ...over, clock: () => CAPTURED_AT_MS + at })).code, 1);
      assert.deepEqual(toldIn(bench, 'answers'), { spread: told, total: told });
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
    assert.equal((await ask(bench, argvOf(PISTONS), { ...over, call: provider(PISTONS_ANSWER).call })).code, 0);
    assert.deepEqual(toldIn(bench, 'answers'), { spread: stoppedAt(CAPTURED_AT_MS), total: stoppedAt(CAPTURED_AT_MS) });
  }));

test('two asks at once after one that was stopped: one goes on and tells of it, and one stops', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(PISTONS_ANSWER);
    const over = { ...scored(bench), call };
    await stop(bench, CAPTURED_AT_MS);
    const ends = await Promise.all([ask(bench, argvOf(PISTONS), over), ask(bench, argvOf(PISTONS), over)]);
    assert.deepEqual([ends.map(({ code }) => code).sort(), ends.flatMap(({ err }) => err), sent.length], [[0, 1], [RUNNING], 2]);
    assert.deepEqual(toldIn(bench, 'answers'), { spread: stoppedAt(CAPTURED_AT_MS), total: stoppedAt(CAPTURED_AT_MS) });
  }));

test('never a call when the times of the stopped asks cannot be read', () =>
  Bench.use(async (bench) => {
    await stop(bench, CAPTURED_AT_MS);
    const files = ['spread', 'total'].map((market) => join('answers', 'locks', `${SEARCH}.769.${market}.open.json`));
    for (const text of ['', '{}', '["yesterday"]', '{"version":"open-ask-v1","stopped":["yesterday"],"came":null}']) {
      for (const file of files) writeFileSync(join(bench.home, file), text);
      assert.deepEqual(await ask(bench, argvOf(PISTONS), scored(bench)), { code: 1, out: [], err: files.map((file) => `The file ${file} cannot be read.`) });
      for (const file of files) assert.equal(readFileSync(join(bench.home, file), 'utf8'), text);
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

    assert.equal((await ask(bench, argvOf(PISTONS), { lock: kernelLock, call: provider(PISTONS_ANSWER).call })).code, 0);
    assert.deepEqual(toldIn(bench, 'trials'), { spread: stoppedAt(CAPTURED_AT_MS, CAPTURED_AT_MS), total: [] });
  }));
