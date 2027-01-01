import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { sha256Hex } from './canonical.js';
import { kernelLock } from './kernelGuard.js';
import {
  argvOf,
  ask,
  CANADIENS,
  CANADIENS_ANSWER,
  CLOSED_BY,
  closing,
  countFile,
  filesUnder,
  forget,
  keep,
  KEYS,
  PISTONS,
  PISTONS_ANSWER,
  PLAIN,
  provider,
  readJson,
  scored,
} from './testFixtures/askBench.js';
import { Bench, CAPTURED_AT_MS, ended, until } from './testFixtures/picksBench.js';

const linuxOnly = { skip: process.platform === 'linux' ? false : 'this system has no flock' };
const notOnLinux = { skip: process.platform === 'linux' ? 'this system has flock' : false };

const RUNNING = 'Another ask of this entrant for this game is running.';
const MARKETS = ['spread', 'total'];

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
  const { code, out, err } = await keep(bench, argvOf(PISTONS), { ...scored(bench), clock: () => at, call: () => Promise.reject(new Error('stopped here')) });
  assert.deepEqual([code, out, err.map((line) => line.includes('stopped here'))], [1, [], [true, true]]);
}

test('never two asks of one entrant and one game at once: the second makes no call, and another entrant or game is not held up', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const { call, sent } = provider(PISTONS_ANSWER);
    let answerNow = (): void => undefined;
    const waits = new Promise<void>((resolve) => (answerNow = resolve));
    const first = keep(bench, argvOf(PISTONS), { ...over, call: (...args) => waits.then(() => call(...args)) });
    assert.deepEqual(await keep(bench, argvOf(PISTONS), over), { code: 1, out: [], err: [RUNNING] });
    assert.equal((await keep(bench, argvOf(PISTONS, PLAIN), { ...over, call: provider(PISTONS_ANSWER).call })).code, 0);
    assert.equal((await keep(bench, argvOf(CANADIENS), { ...over, call: provider(CANADIENS_ANSWER).call })).code, 0);
    answerNow();
    assert.deepEqual([(await first).code, sent.length], [0, 2]);
  }));

test('an ask that was stopped does not stop the next one, whose record tells of it with its time and a cost that is not known; both calls are then made, and there is no other', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider('{}');
    await stop(bench, CAPTURED_AT_MS);
    assert.deepEqual(filesUnder(bench), []);
    const told = stoppedAt(CAPTURED_AT_MS);
    for (const at of [2000, 3000]) {
      assert.equal((await keep(bench, argvOf(PISTONS), { ...scored(bench), call, clock: () => CAPTURED_AT_MS + at })).code, 1);
      assert.deepEqual([sent.length, toldIn(bench, 'answers')], [MARKETS.length, { spread: told, total: told }]);
    }
  }));

test('never a call after two that were stopped: each market is closed, a line says it, and no record tells of them', () =>
  Bench.use(async (bench) => {
    await stop(bench, CAPTURED_AT_MS);
    await stop(bench, CAPTURED_AT_MS + 1000);
    const end = await keep(bench, argvOf(PISTONS), { ...scored(bench), clock: () => CAPTURED_AT_MS + 2000 });
    assert.deepEqual(end, { code: 1, out: [], err: MARKETS.map((market) => closing(market)) });
    assert.deepEqual(filesUnder(bench), []);
    const times = [CAPTURED_AT_MS, CAPTURED_AT_MS + 1000].map((at) => new Date(at).toISOString());
    for (const market of MARKETS) assert.deepEqual(readJson(countFile(bench, market))['stopped'], times);
  }));

test('an ask that is not made is told of by no record, and what was stopped before it still is', () =>
  Bench.use(async (bench) => {
    const isNotMade = async (): Promise<void> => {
      const { code, out, err } = await keep(bench, argvOf(PISTONS), scored(bench, []));
      assert.deepEqual([code, out, err.map((line) => line.includes('is not in the list of entrants'))], [1, [], [true, true]]);
    };
    await isNotMade();
    await stop(bench, CAPTURED_AT_MS);
    await isNotMade();
    assert.equal((await keep(bench, argvOf(PISTONS), { ...scored(bench), call: provider(PISTONS_ANSWER).call })).code, 0);
    assert.deepEqual(toldIn(bench, 'answers'), { spread: stoppedAt(CAPTURED_AT_MS), total: stoppedAt(CAPTURED_AT_MS) });
  }));

test('two asks at once after one that was stopped: one goes on and tells of it, and one stops', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(PISTONS_ANSWER);
    const over = { ...scored(bench), call };
    await stop(bench, CAPTURED_AT_MS);
    const ends = await Promise.all([keep(bench, argvOf(PISTONS), over), keep(bench, argvOf(PISTONS), over)]);
    assert.deepEqual([ends.map(({ code }) => code).sort(), ends.flatMap(({ err }) => err), sent.length], [[0, 1], [RUNNING], 2]);
    assert.deepEqual(toldIn(bench, 'answers'), { spread: stoppedAt(CAPTURED_AT_MS), total: stoppedAt(CAPTURED_AT_MS) });
  }));

/** Texts that are no file of a market's calls, or say of one what cannot be. */
const NOT_READ = [
  '',
  '{}',
  '["yesterday"]',
  '{"version":"open-ask-v1","stopped":["yesterday"],"came":null}',
  '{"version":"open-ask-v1","stopped":[],"came":{"own":{}}}',
  '{"version":"market-calls-v1","calls":[{"at":"yesterday","end":"out"}],"stopped":[],"after":null,"closed":null,"came":null}',
  '{"version":"market-calls-v1","calls":[{"at":"2026-12-27T18:32:47.000Z","end":"lost"}],"stopped":[],"after":null,"closed":null,"came":null}',
  '{"version":"market-calls-v1","stopped":[],"after":null,"closed":null,"came":null}',
];

test('never a call when the file of the calls cannot be read: it stays as it was under another name, and the market is closed', () =>
  Bench.use(async (bench) => {
    for (const text of NOT_READ) {
      forget(bench);
      await stop(bench, CAPTURED_AT_MS);
      const files = MARKETS.map((market) => countFile(bench, market));
      for (const file of files) writeFileSync(file, text);
      const aside = files.map((file) => `${file}.${sha256Hex(text)}.aside`);
      const err = MARKETS.flatMap((market, index) => [closing(market, CLOSED_BY.notRead), `The file of the ${market} that cannot be used is kept as ${relative(bench.home, aside[index] ?? '')}.`]);
      assert.deepEqual(await keep(bench, argvOf(PISTONS), scored(bench)), { code: 1, out: [], err }, text);
      for (const file of aside) assert.equal(readFileSync(file, 'utf8'), text);
      for (const file of files) assert.deepEqual(readJson(file)['closed'], { how: 'no pick', why: 'count not read' }, text);
    }
  }));

test('never a call where what has the name of that file cannot be opened: a line says so, and it stays as it is', () =>
  Bench.use(async (bench) => {
    const files = MARKETS.map((market) => countFile(bench, market));
    for (const file of files) mkdirSync(file, { recursive: true });
    const err = files.map((file) => `The file ${relative(bench.home, file)} cannot be read.`);
    assert.deepEqual(await keep(bench, argvOf(PISTONS), scored(bench)), { code: 1, out: [], err });
    for (const file of files) assert.deepEqual(readdirSync(file), []);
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

    const { code, err } = await ask(bench, argvOf(PISTONS), { lock: kernelLock, call: provider(PISTONS_ANSWER).call });
    assert.deepEqual([code, err, toldIn(bench, 'trials')], [1, [closing('spread')], { total: [] }]);
  }));
