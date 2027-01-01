import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { CLOSED_BY, closing, countFile, filesUnder, forget, marketsAsked, PISTONS, publicIn, readJson, SEARCH } from './testFixtures/askBench.js';
import { atEachStop, CALL_TIME, faulted, lastRead, NO_NUMBER, Scene, STARTS, type Board, type Model } from './testFixtures/askScene.js';
import { MINUTE, numbersOf, SECOND } from './testFixtures/picksBench.js';
import { stoppedAt } from './testFixtures/stoppedAt.js';

const MOST_CALLS = 2;
const PASSES = 10;
const LATER_RUNS = 3;
const NOTHING_LEFT = `No market of game ${PISTONS} is left to ask.`;

/** The file of a market's calls. */
const fileOf = ({ bench }: Scene, market: string, folder = 'answers'): string => countFile(bench, market, { folder });

/** What the parts of that file are that the cases read. */
interface Counted {
  calls: { at: string; end: string }[];
  closed: { how: string; why: string | null } | null;
}

const countedIn = (scene: Scene, market: string, folder?: string): Counted => JSON.parse(readFileSync(fileOf(scene, market, folder), 'utf8')) as Counted;

/** The lines that say that a market is closed. */
const closedIn = ({ err }: { err: string[] }, market: string): string[] => err.filter((line) => line.startsWith(`The ${market} is closed`));

/** What a run says of all but the spread, which the board has no number for in a scene of the total alone. */
const saidBesideTheSpread = ({ err }: { err: string[] }): string[] => err.filter((line) => !line.startsWith('The spread is not asked: '));

const NEVER_CONNECTED = { status: null, id: null, body: '', broken: 'a made-up end', isConnected: false };
const PROVIDER_ERROR = { status: 529 };

/** The folder of all that the asks keep, and a place beside it for a copy. */
const answersOf = ({ bench }: Scene): string => join(bench.home, 'answers');
const copyOf = (scene: Scene): string => `${answersOf(scene)}.kept`;

/** Puts the records of a copy beside those that are there. */
function bringsBack(scene: Scene): void {
  for (const folder of ['records', 'public']) cpSync(join(copyOf(scene), folder), join(answersOf(scene), folder), { recursive: true });
}

/** Makes an ask, and takes the disk back to its last look at the board: its last call came back, and no record tells of the ask yet. */
async function stopsUnrecorded(scene: Scene, run: () => Promise<unknown>): Promise<void> {
  scene.atRead = () => {
    rmSync(copyOf(scene), { recursive: true, force: true });
    if (existsSync(answersOf(scene))) cpSync(answersOf(scene), copyOf(scene), { recursive: true });
  };
  await run();
  scene.atRead = () => undefined;
  forget(scene.bench);
  renameSync(copyOf(scene), answersOf(scene));
  assert.ok(scene.waiting(PISTONS, 'total') !== null, 'no ask waits');
}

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

test('never the second call in the run whose first one did not reach the model, also where the number moved: the next run makes it, at the number that then stands', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const first = await scene.ask(PISTONS, { thinks: () => scene.moves(PISTONS, 'total'), gives: () => NEVER_CONNECTED });
    scene.passes(MINUTE);
    const second = await scene.ask(PISTONS);
    const [voided, made] = scene.records();
    assert.deepEqual([first.sent.length, second.sent.length, second.code], [1, 1, 0]);
    assert.deepEqual([lastRead(voided).end, made?.after], ['moved', voided?.sha256]);
  }));

/** What the file of a market says of each call and of how the market ended, by what came of its calls. */
const ENDS: Record<string, { gives: Model['gives']; isMoved?: boolean; runs?: number; ends: string[]; closed: Counted['closed'] }> = {
  'a pick at once': { gives: () => undefined, ends: ['pick'], closed: { how: 'pick', why: null } },
  'a fault, then a pick': { gives: (turn) => (turn.number === 1 ? faulted(PISTONS)(turn) : undefined), ends: ['faults', 'pick'], closed: { how: 'pick', why: null } },
  'two answers whose numbers moved': { gives: () => undefined, isMoved: true, ends: ['voided', 'voided'], closed: { how: 'no pick', why: 'calls used up' } },
  'no answer, then a fault': { gives: (turn) => (turn.number === 1 ? { broken: 'a made-up end' } : faulted(PISTONS)(turn)), ends: ['no answer', 'faults'], closed: { how: 'no pick', why: 'calls used up' } },
  'an outage of two runs': { gives: () => NEVER_CONNECTED, runs: 2, ends: ['not reached', 'not reached'], closed: { how: 'no pick', why: 'calls used up' } },
  'one call that did not reach the model': { gives: () => PROVIDER_ERROR, ends: ['not reached'], closed: null },
};

for (const [name, { gives, isMoved = false, runs = 1, ends, closed }] of Object.entries(ENDS)) {
  test(`what came of each call, and how the market ended, can be read from the disk: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      for (let run = 0; run < runs; run += 1) await scene.ask(PISTONS, { thinks: () => (isMoved ? scene.moves(PISTONS, 'total') : undefined), ...(gives === undefined ? {} : { gives }) });
      const said = countedIn(scene, 'total');
      assert.deepEqual([said.calls.map(({ end }) => end), said.closed], [ends, closed]);
    }));
}

test('a game that has started closes each market that a call was made for, once and with a line, and a market that was never asked has no file', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    await scene.ask(PISTONS, { gives: () => NEVER_CONNECTED });
    scene.passes(Number(scene.listed(PISTONS).start) * SECOND - scene.now);
    const started = `Game ${PISTONS} has started.`;
    const lines = [];
    for (let run = 0; run < 2; run += 1) {
      const { code, sent, err } = await scene.ask(PISTONS);
      assert.deepEqual([code, sent], [1, []]);
      lines.push(err);
      scene.passes(MINUTE);
    }
    assert.deepEqual(lines, [[closing('total', CLOSED_BY.started), started], [started]]);
    assert.deepEqual(countedIn(scene, 'total').closed, { how: 'no pick', why: 'game started' });
    assert.equal(existsSync(fileOf(scene, 'spread')), false);
  }));

test('--show counts nothing: it makes no file, changes none, and shows a market that is closed as any other', async () => {
  for (const { folder, extra } of STARTS) {
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      const before = await scene.ask(PISTONS, {}, '--show');
      assert.equal(existsSync(fileOf(scene, 'total', folder)), false, folder);
      await scene.ask(PISTONS, { gives: faulted(PISTONS) }, ...extra);
      const file = readFileSync(fileOf(scene, 'total', folder), 'utf8');
      const after = await scene.ask(PISTONS, {}, '--show');
      assert.deepEqual([before.code, after.code, before.sent, after.sent], [0, 0, [], []], folder);
      assert.equal(readFileSync(fileOf(scene, 'total', folder), 'utf8'), file, folder);
    });
  }
});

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
      assert.deepEqual([last.sent.length, last.err], [0, []]);
    }));
}

/** The records of an ask that can be left when the file of its count is gone. */
const LEFT: Record<string, string[]> = { 'its public record alone': ['records'], 'its own record alone': ['public'] };
for (const [name, gone] of Object.entries(LEFT)) {
  test(`never a call for a market whose count is gone while a record names a call: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      await scene.ask(PISTONS, { gives: () => NEVER_CONNECTED });
      rmSync(fileOf(scene, 'total'));
      for (const folder of gone) rmSync(join(scene.bench.home, 'answers', folder), { recursive: true });
      const run = await scene.ask(PISTONS);
      assert.deepEqual([run.sent, saidBesideTheSpread(run)], [[], [closing('total', CLOSED_BY.notRead)]]);
    }));
}

/** Makes an ask whose one call never connected and took less than a second, so that the next one can start in the same second. The board stays as it is. */
const failsAtOnce = (scene: Scene, took: number): ReturnType<Scene['ask']> =>
  scene.ask(PISTONS, {
    thinks: () => {
      const sentAt = scene.now - CALL_TIME;
      scene.passes(-CALL_TIME - (sentAt % SECOND));
      scene.now = sentAt + took;
    },
    gives: () => NEVER_CONNECTED,
  });

/** Lets time pass until a whole second that is a minute away. */
const passesToAWholeSecond = (scene: Scene): void => scene.passes(MINUTE - (scene.now % SECOND));

/** The own records of the asks. What a stop left half made beside them is none. */
const ownRecordsIn = ({ bench }: Scene): string[] =>
  filesUnder(bench)
    .filter((path) => path.startsWith('answers/records/') && path.endsWith('.json'))
    .map((path) => join(bench.home, path));

/** Two asks of one second: how long the call of each took, in milliseconds, how many public records they have, whether their own records say how many calls went before, and which of the two own records is gone. */
const ONE_SECOND: Record<string, { took: [number, number]; records: number; isOld?: boolean; gone?: number }> = {
  'each has a public record of its own': { took: [200, 300], records: 2 },
  'both went out in the same millisecond': { took: [0, 300], records: 2 },
  'their public records have the same bytes': { took: [0, 0], records: 1 },
  'their own records do not say how many calls went before': { took: [0, 300], records: 2, isOld: true },
  'the own record of the second is gone': { took: [200, 300], records: 2, gone: 1 },
  'the own record of the first is gone, and their public records have the same bytes': { took: [0, 0], records: 1, gone: 0 },
};
for (const [name, { took, records, isOld = false, gone }] of Object.entries(ONE_SECOND)) {
  test(`never a third call where two asks of one second are in the records and the count has only the first: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      passesToAWholeSecond(scene);
      const path = fileOf(scene, 'total');
      const first = await failsAtOnce(scene, took[0]);
      const short = readFileSync(path, 'utf8');
      const second = await failsAtOnce(scene, took[1]);
      const times = countedIn(scene, 'total').calls.map(({ at }) => Math.floor(Date.parse(at) / SECOND));
      assert.deepEqual([first.sent.length, second.sent.length, new Set(times).size, scene.records().length, ownRecordsIn(scene).length], [1, 1, 1, records, 2]);
      if (isOld) for (const own of ownRecordsIn(scene)) writeFileSync(own, JSON.stringify({ ...readJson(own), callsBefore: undefined }));
      if (gone !== undefined) rmSync(ownRecordsIn(scene).sort()[gone] ?? assert.fail(name));
      writeFileSync(path, short);
      passesToAWholeSecond(scene);
      const third = await scene.ask(PISTONS);
      assert.deepEqual([third.sent.length, saidBesideTheSpread(third)[0]], [0, closing('total', CLOSED_BY.notRead)]);
    }));
}

test('never a third call where the second of two asks with the same public record was stopped at any step after its call, and the count then has only the first', async () => {
  let ended = 0;
  let steps = 0;
  for (let isStopped = true; isStopped; ) {
    steps += 1;
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      passesToAWholeSecond(scene);
      const path = fileOf(scene, 'total');
      await failsAtOnce(scene, 200);
      const short = readFileSync(path, 'utf8');
      isStopped = await stoppedAt(steps, () => failsAtOnce(scene, 200));
      if (countedIn(scene, 'total').calls[1]?.end !== 'not reached') return;
      ended += 1;
      const place = `stopped at step ${steps}`;
      passesToAWholeSecond(scene);
      assert.equal((await scene.ask(PISTONS)).sent.length, 0, place);
      assert.deepEqual([scene.records().length, ownRecordsIn(scene).length], [1, 2], place);
      writeFileSync(path, short);
      assert.equal((await scene.ask(PISTONS)).sent.length, 0, place);
    });
  }
  assert.ok(ended > 1, String(ended));
});

for (const [name, waits] of Object.entries({ 'a minute lies between the two asks': passesToAWholeSecond, 'both asks are of one second': () => undefined })) {
  test(`never a call beside a record whose call is not in the count: the records of an earlier ask come back to a count that began without them, and ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      passesToAWholeSecond(scene);
      await failsAtOnce(scene, 200);
      renameSync(answersOf(scene), copyOf(scene));
      waits(scene);
      const second = await failsAtOnce(scene, 300);
      bringsBack(scene);
      passesToAWholeSecond(scene);
      const third = await scene.ask(PISTONS);
      assert.deepEqual([second.sent.length, third.sent.length, saidBesideTheSpread(third)[0]], [1, 0, closing('total', CLOSED_BY.notRead)]);
    }));
}

/** While which market's call a record comes back, and how many calls the run then makes. */
const COMES_BACK: Record<string, { during: string; asked: string[][] }> = {
  'while the call of the other market is out': { during: 'spread', asked: [['spread']] },
  'while its own call is out, whose number moves': { during: 'total', asked: [['spread'], ['total']] },
};
for (const [name, { during, asked }] of Object.entries(COMES_BACK)) {
  test(`never a call on a check that was made before a record was added: one comes back ${name}`, () =>
    Scene.use(async (scene) => {
      await scene.ask(PISTONS, { gives: () => NEVER_CONNECTED });
      renameSync(answersOf(scene), copyOf(scene));
      scene.passes(MINUTE);
      const { sent } = await scene.ask(PISTONS, {
        thinks: ({ markets }) => {
          if (!markets.includes(during)) return;
          bringsBack(scene);
          scene.moves(PISTONS, 'total');
        },
      });
      const later = await scene.ask(PISTONS);
      assert.deepEqual([sent.map(marketsAsked), later.sent, countedIn(scene, 'total').closed], [asked, [], { how: 'no pick', why: 'count not read' }]);
    }));
}

test('never a call where the ask that waits says itself that a call went before it, and the count has none: it is held against the record that the ask then gets', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const model = { gives: () => NEVER_CONNECTED };
    await scene.ask(PISTONS, model);
    for (const folder of ['records', 'public']) rmSync(join(answersOf(scene), folder), { recursive: true });
    scene.passes(MINUTE);
    await stopsUnrecorded(scene, () => scene.ask(PISTONS, model));
    const path = fileOf(scene, 'total');
    writeFileSync(path, JSON.stringify({ ...readJson(path), calls: countedIn(scene, 'total').calls.slice(1) }));
    const third = await scene.ask(PISTONS);
    assert.deepEqual([third.sent, ownRecordsIn(scene).length, countedIn(scene, 'total').closed?.why], [[], 1, 'count not read']);
  }));

test('two own records of one ask, which a stop can leave, count as one: the call that is left goes out', async () => {
  let name = '';
  const model = { gives: () => PROVIDER_ERROR };
  await Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    await scene.ask(PISTONS, model);
    name = publicIn(scene.bench)[0] ?? assert.fail('no public record');
  });
  let twice = 0;
  const nameIsTaken = ({ bench }: Scene): Model => {
    const taken = join(bench.home, name);
    mkdirSync(dirname(taken), { recursive: true });
    writeFileSync(taken, 'other bytes');
    return model;
  };
  await atEachStop(nameIsTaken, async (scene, { place }) => {
    if (!existsSync(fileOf(scene, 'total')) || countedIn(scene, 'total').calls[0]?.end !== 'not reached') return;
    const { line, overOddsAmerican, underOddsAmerican } = numbersOf(scene.listed(PISTONS))['total'] ?? assert.fail('no total');
    scene.change(PISTONS, 'total', NO_NUMBER);
    assert.equal((await scene.ask(PISTONS)).sent.length, 0, place);
    twice += Number(ownRecordsIn(scene).length === 2);
    scene.change(PISTONS, 'total', { line, overOddsAmerican, underOddsAmerican });
    scene.passes(MINUTE);
    const { sent, code } = await scene.ask(PISTONS);
    assert.deepEqual([sent.length, code, countedIn(scene, 'total').closed?.how], [1, 0, 'pick'], place);
  });
  assert.ok(twice > 0, 'no stop left two own records of one ask');
});

test('the call that is left goes out where the public record of the first ask could be made only in the second run, and that run was stopped at any step after it', async () => {
  const model = { gives: () => PROVIDER_ERROR };
  let name = '';
  let between = 0;
  for (let step = 1, isStopped = true; isStopped; step += 1) {
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      if (name === '') {
        await scene.ask(PISTONS, model);
        name = publicIn(scene.bench)[0] ?? assert.fail('no public record');
        return;
      }
      const taken = join(scene.bench.home, name);
      mkdirSync(dirname(taken), { recursive: true });
      writeFileSync(taken, 'other bytes');
      let waits = '';
      scene.atRead = () => void (waits = scene.waiting(PISTONS, 'total') ?? '');
      await scene.ask(PISTONS, model);
      scene.atRead = () => undefined;
      writeFileSync(fileOf(scene, 'total'), waits);
      const { line, overOddsAmerican, underOddsAmerican } = numbersOf(scene.listed(PISTONS))['total'] ?? assert.fail('no total');
      scene.change(PISTONS, 'total', NO_NUMBER);
      isStopped = await stoppedAt(step, () => scene.ask(PISTONS));
      if (publicIn(scene.bench).filter((path) => path.endsWith('.json')).length < 2) return;
      between += Number(ownRecordsIn(scene).length === 1);
      scene.change(PISTONS, 'total', { line, overOddsAmerican, underOddsAmerican });
      scene.passes(MINUTE);
      const { sent, code } = await scene.ask(PISTONS);
      assert.deepEqual([sent.length, code, countedIn(scene, 'total').closed?.how], [1, 0, 'pick'], `stopped at step ${step}`);
    });
  }
  assert.ok(between > 0, 'no stop left the public record without the own one that names it');
});

test('a market whose count is gone and that has its pick is closed with that pick: nothing is asked, nothing is said of its count, and its entry stays', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    await scene.ask(PISTONS);
    const entries = scene.bench.entries();
    rmSync(fileOf(scene, 'total'));
    const run = await scene.ask(PISTONS);
    assert.deepEqual([run.sent, saidBesideTheSpread(run), scene.bench.entries()], [[], [], entries]);
    assert.deepEqual(countedIn(scene, 'total').closed, { how: 'pick', why: null });
  }));

test('never a call, and never a file lost, where the setting aside of a file that cannot be read is stopped at any step', async () => {
  const bad = '{"version":';
  let steps = 0;
  for (let isStopped = true; isStopped; ) {
    steps += 1;
    await Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      await scene.ask(PISTONS, { gives: () => NEVER_CONNECTED });
      const path = fileOf(scene, 'total');
      writeFileSync(path, bad);
      let calls = 0;
      isStopped = await stoppedAt(steps, async () => {
        calls += (await scene.ask(PISTONS)).sent.length;
      });
      calls += (await scene.ask(PISTONS)).sent.length;
      const kept = readdirSync(dirname(path)).filter((name) => readFileSync(join(dirname(path), name), 'utf8') === bad);
      assert.deepEqual([calls, kept.length, countedIn(scene, 'total').closed?.why], [0, 1, 'count not read'], `stopped at step ${steps}`);
    });
  }
  assert.ok(steps > 5, String(steps));
});

test('an ask that follows a voided answer names its record, also where the end of a run lies between the two', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    const fitsNoEntry = { overOddsAmerican: 200_000, changedAt: new Date(scene.now + MINUTE).toISOString() };
    const first = await scene.ask(PISTONS, { thinks: () => scene.change(PISTONS, 'total', fitsNoEntry) });
    scene.change(PISTONS, 'total', { overOddsAmerican: -110 });
    scene.passes(MINUTE);
    const second = await scene.ask(PISTONS);
    const [voided, made, ...others] = scene.records();
    assert.deepEqual([first.sent.length, second.sent.length, second.code, others], [1, 1, 0, []]);
    assert.deepEqual([lastRead(voided).end, made?.after], ['moved', voided?.sha256]);
  }));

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

/** What comes of a first call whose number stood and that made no pick. */
const NO_PICK_THAT_STOOD: Record<string, () => Model> = {
  'an answer with a fault': () => ({ gives: faulted(PISTONS) }),
  'a call that never connected': () => ({ gives: () => NEVER_CONNECTED }),
};

for (const [name, model] of Object.entries(NO_PICK_THAT_STOOD)) {
  test(`never the record of an answer whose number stood as the one that was voided, over a stop at any step, and the run that ends that answer makes the call that is left: ${name}`, async () => {
    for (const { folder, extra } of STARTS) {
      let ended = 0;
      const then = async (scene: Scene, { place }: { place: string }): Promise<void> => {
        const isEnded = scene.waiting(PISTONS, 'total', folder) !== null && countedIn(scene, 'total', folder).calls.length === 1;
        scene.passes(MINUTE);
        const { sent } = await scene.ask(PISTONS, { gives: faulted(PISTONS) }, ...extra);
        assert.deepEqual(scene.records(folder).filter(({ after }) => after !== null), [], `${folder}, ${place}`);
        if (!isEnded) return;
        ended += 1;
        assert.equal(sent.length, 1, `${folder}, ${place}`);
      };
      await atEachStop(model, then, extra);
      assert.ok(ended > 0, `no stop left an answer on the disk with one call left: ${folder}`);
    }
  });
}

test('never a call for a market while its answer waits, also where the board can be read again later in the same run', () =>
  Scene.use(async (scene) => {
    await scene.ask(PISTONS, { gives: ({ markets }) => (markets.includes('spread') ? NEVER_CONNECTED : undefined), thinks: ({ markets }) => void (markets.includes('total') && scene.change(PISTONS, 'total', { overOddsAmerican: null })) });
    const kept = scene.waiting(PISTONS, 'total');
    assert.ok(kept !== null, 'the answer on the total does not wait');
    scene.passes(MINUTE);
    const { sent } = await scene.ask(PISTONS, { thinks: () => scene.change(PISTONS, 'total', { overOddsAmerican: -110 }) });
    assert.deepEqual([sent.flatMap(marketsAsked), scene.waiting(PISTONS, 'total')], [['spread'], kept]);
  }));

/** A market's file in the form that it had before its calls were counted. */
const oldForm = (stopped: string[], came: unknown = null): string => JSON.stringify({ version: 'open-ask-v1', stopped, came });

const withoutNumber = (own: object): object => ({ ...own, callsBefore: undefined });

/** Leaves an own record with no number of the calls that went before it, as each was before the calls were counted. */
function leavesOldRecords(scene: Scene): void {
  for (const own of ownRecordsIn(scene)) writeFileSync(own, JSON.stringify(withoutNumber(readJson(own))));
}

/** Leaves what there would be of the total before its calls were counted: such own records, and a file only where an ask waits in it. */
function leavesAllOld(scene: Scene, folder = 'answers'): void {
  leavesOldRecords(scene);
  const path = fileOf(scene, 'total', folder);
  const { stopped, came } = readJson(path) as { stopped: string[]; came: { own: object } | null };
  if (came === null) rmSync(path);
  else writeFileSync(path, oldForm(stopped, { ...came, own: withoutNumber(came.own) }));
}

/** Two asks of one second from before the count: how long the call of each took, in milliseconds, and how many public records they have. */
const OLD_ASKS: Record<string, { took: [number, number]; records: number }> = {
  'each has a public record of its own': { took: [200, 300], records: 2 },
  'their public records have the same bytes': { took: [200, 200], records: 1 },
};
for (const [name, { took, records }] of Object.entries(OLD_ASKS)) {
  test(`never a call where an ask from before the count waits beside the records of another one of the same second, and it gets its own record: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      passesToAWholeSecond(scene);
      await failsAtOnce(scene, took[0]);
      await stopsUnrecorded(scene, () => failsAtOnce(scene, took[1]));
      leavesAllOld(scene);
      passesToAWholeSecond(scene);
      const third = await scene.ask(PISTONS);
      const fourth = await scene.ask(PISTONS);
      assert.deepEqual([third.sent, closedIn(third, 'total'), fourth.sent, saidBesideTheSpread(fourth)], [[], [closing('total', CLOSED_BY.notRead)], [], []]);
      assert.deepEqual([scene.records().length, ownRecordsIn(scene).length, countedIn(scene, 'total').closed], [records, 2, { how: 'no pick', why: 'count not read' }]);
    }));
}

/** What becomes of an answer that waits in a file from before the count, by whether its number moved. */
const OLD_ANSWERS: Record<string, { isMoved: boolean; end: string; closed: Counted['closed'] }> = {
  'its number stands, and it is a pick': { isMoved: false, end: 'stood', closed: { how: 'pick', why: null } },
  'its number moved, and it is none': { isMoved: true, end: 'moved', closed: { how: 'no pick', why: 'count not read' } },
};
for (const [name, { isMoved, end, closed }] of Object.entries(OLD_ANSWERS)) {
  test(`an answer that waits in a file from before the count is settled once the board can be read, and no call follows: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      let copy: Board | undefined;
      scene.blocked = (board) => (copy ??= board);
      const calls = [(await scene.ask(PISTONS, { thinks: () => scene.passes(3 * MINUTE) })).sent.length];
      leavesAllOld(scene);
      calls.push((await scene.ask(PISTONS)).sent.length);
      assert.ok(scene.waiting(PISTONS, 'total') !== null, 'the answer does not wait');
      scene.blocked = null;
      if (isMoved) scene.moves(PISTONS, 'total');
      for (let run = 0; run < LATER_RUNS; run += 1) {
        scene.passes(MINUTE);
        calls.push((await scene.ask(PISTONS)).sent.length);
      }
      assert.deepEqual([calls, scene.records().map((record) => lastRead(record).end)], [[1, 0, 0, 0, 0], [end]]);
      assert.deepEqual([scene.entry(PISTONS, 'total') !== null, countedIn(scene, 'total').closed], [!isMoved, closed]);
    }));
}

test('a file from before the count closes a trial too, once the answer that waits in it is settled, and the trial is started over by setting that file aside', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    let copy: Board | undefined;
    scene.blocked = (board) => (copy ??= board);
    await scene.ask(PISTONS, { thinks: () => scene.passes(3 * MINUTE) }, '--trial');
    leavesAllOld(scene, 'trials');
    scene.blocked = null;
    scene.moves(PISTONS, 'total');
    const next = await scene.ask(PISTONS, {}, '--trial');
    const last = await scene.ask(PISTONS, {}, '--trial');
    assert.deepEqual([next.sent, closedIn(next, 'total'), last.sent, last.err.at(-1)], [[], [closing('total', CLOSED_BY.notRead)], [], NOTHING_LEFT]);
    assert.deepEqual(scene.records('trials').map((record) => lastRead(record).end), ['moved']);
    const path = fileOf(scene, 'total', 'trials');
    renameSync(path, `${path}.aside`);
    assert.equal((await scene.ask(PISTONS, {}, '--trial')).sent.length, 1);
  }));

/** What an ask from before the count can have left with nothing that waits. */
const FROM_BEFORE: Record<string, (scene: Scene) => void> = {
  'its records, and no file of the market': (scene) => leavesAllOld(scene),
  'its records, beside a count that has its call': leavesOldRecords,
  'an own record of the first form, which has no calls': (scene) => {
    rmSync(fileOf(scene, 'total'));
    rmSync(join(answersOf(scene), 'public'), { recursive: true });
    for (const own of ownRecordsIn(scene)) writeFileSync(own, JSON.stringify({ version: 'ask-record-v1', game: PISTONS, markets: ['spread', 'total'] }));
  },
  'a file of the market with the time of a stopped call': (scene) => {
    const [call] = countedIn(scene, 'total').calls;
    forget(scene.bench);
    mkdirSync(dirname(fileOf(scene, 'total')), { recursive: true });
    writeFileSync(fileOf(scene, 'total'), oldForm([call?.at ?? assert.fail('no call')]));
  },
  'a file of the game with the time of a stopped call': (scene) => {
    const [call] = countedIn(scene, 'total').calls;
    forget(scene.bench);
    mkdirSync(dirname(fileOf(scene, 'total')), { recursive: true });
    writeFileSync(join(dirname(fileOf(scene, 'total')), `${SEARCH}.${PISTONS}.open.json`), JSON.stringify([call?.at]));
  },
};
for (const [name, leaves] of Object.entries(FROM_BEFORE)) {
  test(`never a call for a market that was asked before the count, which is said once: ${name}`, () =>
    Scene.use(async (scene) => {
      scene.only(PISTONS, 'total');
      await scene.ask(PISTONS, { gives: () => NEVER_CONNECTED });
      leaves(scene);
      const left = filesUnder(scene.bench).map((path) => readFileSync(join(scene.bench.home, path), 'utf8'));
      scene.passes(MINUTE);
      const next = await scene.ask(PISTONS);
      const last = await scene.ask(PISTONS);
      assert.deepEqual([next.sent, closedIn(next, 'total'), last.sent, saidBesideTheSpread(last)], [[], [closing('total', CLOSED_BY.notRead)], [], []]);
      const kept = new Set(filesUnder(scene.bench).map((path) => readFileSync(join(scene.bench.home, path), 'utf8')));
      assert.ok(left.every((text) => kept.has(text)), 'a file that was there is not kept');
    }));
}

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
