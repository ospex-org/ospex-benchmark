import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { marketsAsked, PISTONS, SEARCH } from './testFixtures/askBench.js';
import { atEachStop, faulted, lastRead, Scene, type Board, type Model } from './testFixtures/askScene.js';
import { CAPTURED_AT_MS, MINUTE, SECOND } from './testFixtures/picksBench.js';

const MOST_CALLS = 2;
const PASSES = 10;
const LATER_RUNS = 3;
const NOTHING_LEFT = `No market of game ${PISTONS} is left to ask.`;

/** The file of a market's calls. */
const fileOf = ({ bench }: Scene, market: string, folder = 'answers'): string => join(bench.home, folder, 'locks', `${SEARCH}.${PISTONS}.${market}.open.json`);

/** What the parts of that file are that the cases read. */
interface Counted {
  calls: { at: string; end: string }[];
  closed: { how: string; why: string | null } | null;
}

const countedIn = (scene: Scene, market: string): Counted => JSON.parse(readFileSync(fileOf(scene, market), 'utf8')) as Counted;

/** The lines that say that a market is closed. */
const closedIn = ({ err }: { err: string[] }, market: string): string[] => err.filter((line) => line.startsWith(`The ${market} is closed`));

const NEVER_CONNECTED = { status: null, id: null, body: '', broken: 'a made-up end', isConnected: false };
const PROVIDER_ERROR = { status: 529 };

/** Ways in which every call of a market ends with no pick. */
const FAILS: Record<string, (scene: Scene) => Model> = {
  'an answer with a fault': () => ({ gives: faulted(PISTONS) }),
  'an answer whose number moved': (scene) => ({ thinks: () => scene.moves(PISTONS, 'total') }),
  'an error of the provider': () => ({ gives: () => PROVIDER_ERROR }),
  'a call that broke off': () => ({ gives: () => ({ broken: 'a made-up end' }) }),
  'a call that never connected': () => ({ gives: () => NEVER_CONNECTED }),
};

for (const [name, fails] of Object.entries(FAILS)) {
  test(`never a third call for a market, however many passes come: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      let calls = 0;
      let closings = 0;
      for (let pass = 0; pass < PASSES; pass += 1) {
        scene.passes(MINUTE);
        const run = await scene.ask(PISTONS, fails(scene));
        calls += run.sent.length;
        closings += closedIn(run, 'total').length;
      }
      assert.deepEqual([calls, closings, scene.bench.entries()], [MOST_CALLS, 1, {}]);
      const { calls: rows, closed } = countedIn(scene, 'total');
      assert.deepEqual([rows.length, closed?.how], [MOST_CALLS, 'no pick']);
    }));
}

for (const name of ['an answer with a fault', 'an answer whose number moved']) {
  test(`never a third call for a market over a stop at any step and every later run: ${name}`, async () => {
    const model = FAILS[name] ?? assert.fail(name);
    await atEachStop(model, async (scene, { place, calls }) => {
      let all = calls;
      for (let run = 0; run < LATER_RUNS; run += 1) {
        scene.passes(MINUTE);
        all += (await scene.ask(PISTONS, model(scene))).sent.length;
      }
      assert.ok(all <= MOST_CALLS, `${place}: ${all} calls`);
    });
  });
}

test('each call is counted on the disk before it goes out', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const counted: number[] = [];
    await scene.ask(PISTONS, { thinks: () => counted.push(countedIn(scene, 'total').calls.length), gives: faulted(PISTONS) });
    assert.deepEqual(counted, [1, 2]);
  }));

for (const [name, came] of Object.entries({ 'it never connected': NEVER_CONNECTED, 'the provider answered with an error': PROVIDER_ERROR })) {
  test(`a first call that did not reach the model leaves the second one for the next run, which makes it and gets its pick: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      const first = await scene.ask(PISTONS, { gives: () => came });
      scene.passes(MINUTE);
      const second = await scene.ask(PISTONS);
      assert.deepEqual([first.sent.length, second.sent.length, second.code], [1, 1, 0]);
      assert.equal(countedIn(scene, 'total').closed?.how, 'pick');
    }));
}

test('a first call that reached the model is followed by the second one in the same run: its connection stood, and then it broke off', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const { code, sent } = await scene.ask(PISTONS, { gives: ({ number }) => (number === 1 ? { ...NEVER_CONNECTED, isConnected: true } : undefined) });
    assert.deepEqual([code, sent.length, countedIn(scene, 'total').calls.map(({ end }) => end)], [0, 2, ['no answer', 'pick']]);
  }));

/** Ways in which the count of a market that was called once can be lost. */
const LOST: Record<string, (path: string) => void> = {
  'its file is gone': (path) => rmSync(path, { force: true }),
  'its file is empty': (path) => writeFileSync(path, ''),
  'its file is cut off': (path) => writeFileSync(path, '{"version":'),
  'its file says that no call was made': (path) => {
    assert.ok(existsSync(path), 'the market has no file');
    writeFileSync(path, JSON.stringify({ ...(JSON.parse(readFileSync(path, 'utf8')) as object), calls: [] }));
  },
};

for (const [name, loses] of Object.entries(LOST)) {
  test(`never a call for a market whose count cannot be read, which is said once, and the other market is asked all the same: ${name}`, () =>
    Scene.use(async (scene) => {
      await scene.ask(PISTONS, { gives: () => NEVER_CONNECTED });
      const path = fileOf(scene, 'total');
      loses(path);
      const lost = existsSync(path) ? readFileSync(path, 'utf8') : null;
      scene.passes(MINUTE);
      const next = await scene.ask(PISTONS);
      assert.deepEqual([next.sent.flatMap(marketsAsked), closedIn(next, 'total').length, scene.entry(PISTONS, 'total')], [['spread'], 1, null]);
      const left = readdirSync(dirname(path)).map((each) => readFileSync(join(dirname(path), each), 'utf8'));
      assert.ok(lost === null || left.includes(lost), 'the file that cannot be read is not kept');
      scene.passes(MINUTE);
      const last = await scene.ask(PISTONS);
      assert.deepEqual([last.sent.length, last.err], [0, [NOTHING_LEFT]]);
    }));
}

test('an ask that follows a voided answer names its record, over a stop at any step between the two', async () => {
  let named = 0;
  const model = (scene: Scene): Model => ({ thinks: ({ number }) => (number === 1 ? scene.moves(PISTONS, 'total') : undefined) });
  await atEachStop(model, async (scene, { place }) => {
    scene.passes(MINUTE);
    await scene.ask(PISTONS);
    const [first, second, ...others] = scene.records();
    assert.deepEqual([first?.after ?? null, others], [null, []], place);
    if (second === undefined) return;
    named += 1;
    assert.deepEqual([lastRead(first).end, second.after], ['moved', first?.sha256], place);
  });
  assert.ok(named > 0, 'no stop left a second record');
});

test('never the record of an answer whose number stood as the one that was voided, over a stop at any step', async () => {
  await atEachStop(() => ({ gives: faulted(PISTONS) }), async (scene, { place }) => {
    scene.passes(MINUTE);
    await scene.ask(PISTONS, { gives: faulted(PISTONS) });
    assert.deepEqual(scene.records().filter(({ after }) => after !== null), [], place);
  });
});

/** A market's file in the form that it had before its calls were counted. */
const oldForm = (stopped: string[], came: unknown = null): string => JSON.stringify({ version: 'open-ask-v1', stopped, came });

test('a file of the form before the count is read with its calls counted: the answer that waits in it is settled with no call, and one call is left', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    let copy: Board | undefined;
    scene.blocked = (board) => (copy ??= board);
    const first = await scene.ask(PISTONS, { thinks: () => scene.passes(3 * MINUTE) });
    const path = fileOf(scene, 'total');
    const { stopped, came } = JSON.parse(readFileSync(path, 'utf8')) as { stopped: string[]; came: unknown };
    writeFileSync(path, oldForm(stopped, came));
    scene.blocked = null;
    scene.moves(PISTONS, 'total');
    const calls = [first.sent.length];
    for (let run = 0; run < LATER_RUNS; run += 1) {
      scene.passes(MINUTE);
      calls.push((await scene.ask(PISTONS, { gives: faulted(PISTONS) })).sent.length);
    }
    assert.deepEqual([calls, scene.records().map((record) => lastRead(record).end)], [[1, 1, 0, 0], ['moved', 'stood']]);
  }));

test('a call that a file of the form before the count says was stopped is one of the two', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const path = fileOf(scene, 'total');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, oldForm([new Date(CAPTURED_AT_MS).toISOString()]));
    const calls: number[] = [];
    for (let run = 0; run < LATER_RUNS; run += 1) {
      scene.passes(MINUTE);
      calls.push((await scene.ask(PISTONS, { gives: faulted(PISTONS) })).sent.length);
    }
    assert.deepEqual([calls, scene.records()[0]?.stoppedBefore], [[1, 0, 0], [CAPTURED_AT_MS / SECOND]]);
  }));

test('never a third call where two runs start at the same moment: one of them makes both calls and the other none, and a later run makes none', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const model = { gives: faulted(PISTONS) };
    const both = await Promise.all([scene.ask(PISTONS, model), scene.ask(PISTONS, model)]);
    const later = await scene.ask(PISTONS, model);
    assert.deepEqual([both.map(({ sent }) => sent.length).sort(), later.sent.length], [[0, MOST_CALLS], 0]);
  }));

/** For a trial and for an ask that is none: its flags, the folder of its files, and how many calls it has once its file is set aside. */
const SET_ASIDE = [
  { name: 'a trial, whose refusal says so', extra: ['--trial'], folder: 'trials', calls: MOST_CALLS },
  { name: 'and an ask that is none has no such way', extra: [], folder: 'answers', calls: 0 },
];
for (const { name, extra, folder, calls } of SET_ASIDE) {
  test(`a market whose calls are used up is started over by setting its file aside: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      const model = { gives: faulted(PISTONS) };
      await scene.ask(PISTONS, model, ...extra);
      const refused = await scene.ask(PISTONS, model, ...extra);
      const path = fileOf(scene, 'total', folder);
      assert.deepEqual([refused.sent.length, refused.err.some((line) => line.includes(basename(path)))], [0, calls > 0]);
      renameSync(path, `${path}.aside`);
      assert.equal((await scene.ask(PISTONS, model, ...extra)).sent.length, calls);
    }));
}

test("a trial has a count of its own: it never uses up a market's two calls, and has two itself", () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const calls: number[] = [];
    for (const extra of [['--trial'], [], ['--trial'], []]) calls.push((await scene.ask(PISTONS, { gives: faulted(PISTONS) }, ...extra)).sent.length);
    assert.deepEqual(calls, [MOST_CALLS, MOST_CALLS, 0, 0]);
  }));
