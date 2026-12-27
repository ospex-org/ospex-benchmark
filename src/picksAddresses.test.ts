import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Bench, changed, ended, gameOf, page, type PageAnswer, type StandInAnswer } from './testFixtures/picksBench.js';

const GAME = '769';
const WHOLE_GAME = ['--game', GAME];
const ENTRANTS = ['baseline-home', 'baseline-away', 'baseline-favorite', 'baseline-underdog', 'baseline-over', 'baseline-under'];
const FAVORITE = [...WHOLE_GAME, '--entrant', 'baseline-favorite'];
const FAVORITE_PICK = `baseline-favorite.${GAME}.spread`;

const NODE_MARK = 'https://node.example/a-made-up-node-key';
const COURIER_MARK = 'https://courier.example/a-made-up-courier-key';
const ADDRESSES = { POLYGON_RPC_URL: NODE_MARK, OSPEX_COURIER_URL: COURIER_MARK };
const BOTH_MARKS = `asked ${NODE_MARK} and ${COURIER_MARK}`;
const BOTH_REDACTED = 'asked [REDACTED] and [REDACTED]';

/** The time that a run gets which is to be stopped: long enough for the stand-in to start and write on a slow machine. */
const STOPPED_AFTER_MS = 5_000;
const NO_FLOCK = "the program's own entry needs /usr/bin/flock, which this system does not have";

/** One way for a run to end, with both addresses in what it writes; the pick's status then, and what a next pass does with it. */
interface Ending {
  name: string;
  answer: StandInAnswer;
  status: string;
  next: string;
  stopped?: true;
}

const marked = (result: Record<string, unknown>): StandInAnswer => ({ words: BOTH_MARKS, result: { ...result, note: BOTH_MARKS } });
const refused = (refusal: string, more: Record<string, unknown> = {}): StandInAnswer => marked({ state: 'refused', refusal, ...more });
const NOT_KNOWN = marked({ state: 'not known', refusal: 'DEADLINE' });
const ORDER = { hash: `0x${'ab'.repeat(32)}`, oddsTick: 200 };

const RUNS_AGAIN = 'ran take';
const ENDINGS: Ending[] = [
  { name: 'filled', answer: marked({ state: 'filled', order: ORDER, filled: '10000' }), status: 'final', next: 'final already' },
  { name: 'started', answer: marked({ state: 'started' }), status: 'final', next: 'final already' },
  { name: 'not filled', answer: marked({ state: 'not filled', order: ORDER }), status: 'fixed', next: RUNS_AGAIN },
  { name: 'not known', answer: NOT_KNOWN, status: 'fixed', next: RUNS_AGAIN },
  { name: 'no quote', answer: marked({ state: 'no quote' }), status: 'free', next: RUNS_AGAIN },
  { name: 'refused with ANOTHER_PICK', answer: refused('ANOTHER_PICK'), status: 'for a person', next: 'for a person' },
  { name: 'refused with ARGUMENTS', answer: refused('ARGUMENTS', { decision: null }), status: 'for a person', next: 'for a person' },
  { name: 'refused with RECORD_NOT_SAVED', answer: refused('RECORD_NOT_SAVED'), status: 'fixed', next: RUNS_AGAIN },
  { name: 'refused with WITHHELD', answer: refused('WITHHELD', { decision: null }), status: 'fixed', next: RUNS_AGAIN },
  { name: 'refused with SETTINGS', answer: refused('SETTINGS'), status: 'free', next: RUNS_AGAIN },
  { name: 'a line that is not JSON', answer: { words: BOTH_MARKS, text: BOTH_MARKS, code: 0 }, status: 'fixed', next: RUNS_AGAIN },
  { name: 'stopped at its limit', answer: { words: BOTH_MARKS, holds: true }, status: 'fixed', next: RUNS_AGAIN, stopped: true },
];

/** Makes the stand-in write both addresses to its stdout for one account, before anything else that it does. */
function writesFirst(bench: Bench, entrant: string): void {
  const first = `if (process.argv.includes('ospex-${entrant}')) require('node:fs').writeSync(1, ${JSON.stringify(BOTH_MARKS)});\n`;
  writeFileSync(bench.main, first + readFileSync(bench.main, 'utf8'));
}

const unshownBoard = (why: string): PageAnswer[] => [
  page(
    changed('nba', (listing) => {
      gameOf(listing, GAME).markets = { shown: false, why };
    }),
  ),
];

function assertNoMark(texts: Record<string, string>): void {
  for (const [where, text] of Object.entries(texts)) {
    for (const mark of [NODE_MARK, COURIER_MARK]) assert.equal(text.includes(mark), false, `${mark} in ${where}`);
  }
}

const keptBy = (bench: Bench): Record<string, string> => ({
  "the picks' files": readdirSync(bench.picks).map((name) => readFileSync(join(bench.picks, name), 'utf8')).join('\n'),
  "take's arguments": bench.calls().flatMap(({ argv }) => argv).join('\n'),
});

function assertHandedOn(bench: Bench, runs: number): void {
  const given = bench.calls().map(({ env }) => [env.POLYGON_RPC_URL, env.OSPEX_COURIER_URL]);
  assert.deepEqual(given, Array.from({ length: runs }, () => [NODE_MARK, COURIER_MARK]));
}

for (const { name, answer, status, next, stopped } of ENDINGS) {
  test(`never a secret, on every ending: neither address is in a pass's lines, a pick's file or an argument: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = ADDRESSES;
      bench.answers(answer, NOT_KNOWN);
      if (stopped) writesFirst(bench, 'baseline-favorite');
      const first = await bench.pass(FAVORITE, stopped ? { runLimitMs: STOPPED_AFTER_MS } : {});
      const second = await bench.pass(FAVORITE);
      assertNoMark({ "the passes' lines": JSON.stringify([first.out, second.out]), ...keptBy(bench) });
      assert.deepEqual([first.out[0]?.status, second.out[0]?.done], [status, next]);
      assert.ok(bench.pick(FAVORITE_PICK).asked[0]?.endings[0]?.line.includes(BOTH_REDACTED));
      assertHandedOn(bench, next === RUNS_AGAIN ? 2 : 1);
    }));
}

test("never a secret, on every ending: neither address is in a pass's lines, a pick's file or an argument: a pick with no bet", () =>
  Bench.use(async (bench) => {
    bench.environment = ADDRESSES;
    bench.answers(marked({ state: 'no quote' }));
    const first = await bench.pass(FAVORITE);
    bench.board.nba = unshownBoard('courier-busy');
    const second = await bench.pass(FAVORITE);
    assertNoMark({ "the passes' lines": JSON.stringify([first.out, second.out]), ...keptBy(bench) });
    assert.deepEqual([...first.out, ...second.out].map(({ done }) => done), [RUNS_AGAIN, 'no bet']);
    assert.equal(bench.pick(FAVORITE_PICK).noBet.length, 1);
    assertHandedOn(bench, 1);
  }));

/** A case of the program's own entry, which takes the system's lock. */
const entryCase = (name: string, body: (bench: Bench) => Promise<void>): Promise<void> =>
  test(`never a secret, by the program's own entry: ${name}`, async (t) => {
    if (process.platform !== 'linux') return t.skip(NO_FLOCK);
    await Bench.use(body);
  });

const SHORT_LIMIT = `
const childProcess = require('node:child_process');
const { spawn } = childProcess;
childProcess.spawn = (...given) => {
  const options = given.pop();
  return spawn(...given, options.timeout === undefined ? options : { ...options, timeout: ${STOPPED_AFTER_MS} });
};
require('node:module').syncBuiltinESMExports();
`;

/** The environment in which the entry's own limit on a run is a short one, and nothing else of it is changed. */
function withShortLimit(bench: Bench): Record<string, string> {
  const preload = join(bench.root, 'shortLimit.cjs');
  writeFileSync(preload, SHORT_LIMIT);
  return { NODE_OPTIONS: `--require ${preload}` };
}

const reportsOf = (out: string): Record<string, unknown>[] =>
  out.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

const byEntrant = (out: string, field: string): Record<string, unknown> =>
  Object.fromEntries(reportsOf(out).map((report) => [report.entrant, report[field]]));

const forEntrants = (values: string[]): Record<string, unknown> => Object.fromEntries(values.map((value, i) => [ENTRANTS[i], value]));

const GROUPS = [ENDINGS.slice(0, ENTRANTS.length), ENDINGS.slice(ENTRANTS.length)];

for (const endings of GROUPS) {
  entryCase(`what take writes is taken out of stdout and stderr: ${endings.map(({ name }) => name).join(', ')}`, async (bench) => {
    const stopped = ENTRANTS[endings.findIndex((ending) => ending.stopped)];
    bench.environment = { ...ADDRESSES, ...(stopped === undefined ? {} : withShortLimit(bench)) };
    if (stopped !== undefined) writesFirst(bench, stopped);
    bench.answers(...endings.map(({ answer }) => answer));
    const first = await ended(bench.command(WHOLE_GAME));
    bench.board.nba = unshownBoard('courier-busy');
    bench.answers(NOT_KNOWN);
    const second = await ended(bench.command(WHOLE_GAME));

    assertNoMark({ stdout: first.out + second.out, stderr: first.err + second.err, ...keptBy(bench) });
    assert.deepEqual([first.code, second.code], [0, 0], first.err + second.err);
    assert.deepEqual(byEntrant(first.out, 'status'), forEntrants(endings.map(({ status }) => status)));
    assert.deepEqual(byEntrant(second.out, 'done'), forEntrants(endings.map(({ status, next }) => (status === 'free' ? 'no bet' : next))));
    assert.equal(first.err.split('\n').filter((line) => line === BOTH_REDACTED).length, endings.length);
  });
}

entryCase("what reaches stdout by no run of take is taken out there too: the board's own words", async (bench) => {
  bench.environment = ADDRESSES;
  bench.board.nba = unshownBoard(BOTH_MARKS);
  const { code, out, err } = await ended(bench.command(FAVORITE));
  assertNoMark({ stdout: out, stderr: err });
  assert.equal(code, 0, err);
  assert.deepEqual([out, err].map((text) => text.includes(BOTH_REDACTED)), [true, true]);
  assert.deepEqual(bench.calls(), []);
});
