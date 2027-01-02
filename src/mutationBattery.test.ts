import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOOL = join(dirname(dirname(fileURLToPath(import.meta.url))), 'tools', 'mutation-battery.py');
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const A_ROW = 'M275-a-third-call-is-made';
const CONTROL = 'M00-control (no mutation): ';

const WITH_THE_TOOL = `
import importlib.util, os, sys, time
spec = importlib.util.spec_from_file_location('battery', sys.argv[1])
battery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(battery)
sys.argv = sys.argv[1:]
`;

/** Runs the tool's own `main` with the names it is given. In the place of each run of tests stands one that fails, so it stops at the control. */
const STOPPED_AT_THE_CONTROL = `${WITH_THE_TOOL}
battery.run = lambda files, limit: 'FAIL'
battery.main()
`;

/** Gives the tool's own \`run\` a test that never ends, and a limit of a second. */
const PAST_ITS_LIMIT = `${WITH_THE_TOOL}
print(battery.run([sys.argv[1]], 1))
`;

/** Ends a run as the tool does, once the test in it has started a program of its own and written that one's id. */
const ENDED_AS_A_TREE = `${WITH_THE_TOOL}
proc = battery.start([sys.argv[1]])
while proc.poll() is None and not os.path.exists(sys.argv[2]):
    time.sleep(0.1)
print('running' if proc.poll() is None else 'over')
battery.end_tree(proc)
`;

/** This environment without the runner's own mark: a run of tests that finds the mark takes itself for a part of this one, and runs no file. */
const { NODE_TEST_CONTEXT: _mark, ...OF_ITS_OWN } = process.env;

const python = (script: string, ...given: string[]): { status: number | null; out: string; err: string } => {
  const { status, stdout, stderr } = spawnSync(PYTHON, ['-B', '-c', script, TOOL, ...given], { encoding: 'utf8', env: OF_ITS_OWN });
  return { status, out: stdout.trimEnd(), err: stderr.trimEnd() };
};

const batteryOf = (...names: string[]): ReturnType<typeof python> => python(STOPPED_AT_THE_CONTROL, ...names);

/** Names that are no row's id, each with how the error writes it. */
const NO_ROW: [string, string][] = [
  ['M00-a-made-up-row', "'M00-a-made-up-row'"],
  ['M275', "'M275'"],
  [A_ROW.toLowerCase(), `'${A_ROW.toLowerCase()}'`],
  [`${A_ROW} `, `'${A_ROW} '`],
  [`${A_ROW}\r`, `'${A_ROW}\\r'`],
  ['', "''"],
];

for (const [name, written] of NO_ROW) {
  test(`never a battery that runs as if it were clean when no row has a name that it was given: ${JSON.stringify(name)}`, () => {
    const refused = { status: 1, out: '', err: `REFUSING: no row has the id ${written}` };
    assert.deepEqual(batteryOf(name), refused);
    assert.deepEqual(batteryOf(A_ROW, name), refused);
  });
}

test('each name that no row has is named, in the order in which they were given', () => {
  assert.equal(batteryOf('M2', A_ROW, 'M1').err, "REFUSING: no row has the id 'M2', 'M1'");
});

for (const names of [[], [A_ROW], [A_ROW, A_ROW]]) {
  test(`a battery whose every name is a row's id goes on to the control: ${names.length} given`, () => {
    const { out, err } = batteryOf(...names);
    assert.deepEqual([out, err], [`${CONTROL}FAIL`, 'REFUSING: the unmutated suite is not green; no verdict is trustworthy']);
  });
}

/** A test file that starts a program of its own, writes that one's id, and never ends. */
const neverEnds = (idFile: string): string => `
import { spawn } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(`${idFile}.part`)}, String(child.pid));
renameSync(${JSON.stringify(`${idFile}.part`)}, ${JSON.stringify(idFile)});
setInterval(() => {}, 1000);
`;

const isRunning = (id: number): boolean => {
  try {
    return process.kill(id, 0);
  } catch {
    return false;
  }
};

const TEN_SECONDS = 10_000;

const withOneThatNeverEnds = async (body: (testFile: string, idFile: string) => void | Promise<void>): Promise<void> => {
  const folder = mkdtempSync(join(tmpdir(), 'battery-'));
  const testFile = join(folder, 'never-ends.test.mjs');
  const idFile = join(folder, 'id');
  writeFileSync(testFile, neverEnds(idFile));
  try {
    await body(testFile, idFile);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

test('a run that passes its limit is told as hung, and the battery goes on', () =>
  withOneThatNeverEnds((testFile) => {
    assert.deepEqual(python(PAST_ITS_LIMIT, testFile), { status: 0, out: 'HUNG', err: '' });
  }));

test('never a program of a run that is left when the run was ended', () =>
  withOneThatNeverEnds(async (testFile, idFile) => {
    assert.deepEqual(python(ENDED_AS_A_TREE, testFile, idFile), { status: 0, out: 'running', err: '' });
    const id = Number(readFileSync(idFile, 'utf8'));
    for (const end = Date.now() + TEN_SECONDS; isRunning(id) && Date.now() < end; ) await new Promise((next) => setTimeout(next, 100));
    const isLeft = isRunning(id);
    if (isLeft) process.kill(id);
    assert.equal(isLeft, false);
  }));

test('incomplete rows fail the process without changing verdicts or leaving mutations behind', () => {
  const result = python(`${WITH_THE_TOOL}
import tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as folder:
    path = Path(folder) / 'source'
    path.write_text('original', encoding='utf-8')
    battery.REPO = folder
    battery.MUTANTS = [('row', 'source', 'original', 'changed', ['test'])]
    for outcome, expected in [('FAIL', 0), ('PASS', 0), ('HUNG', 1)]:
        calls = iter(['PASS', outcome])
        battery.run = lambda files, limit: next(calls)
        sys.argv = ['battery']
        status = battery.main()
        assert status == expected, (outcome, status)
        assert path.read_text(encoding='utf-8') == 'original'
    battery.MUTANTS = [('invalid', 'source', 'missing', 'changed', ['test'])]
    battery.run = lambda files, limit: 'PASS'
    assert battery.main() == 1
    assert path.read_text(encoding='utf-8') == 'original'
`);
  assert.equal(result.status, 0, result.err);
  assert.match(result.out, /KILLED\s+1/);
  assert.match(result.out, /SURVIVED\s+1/);
  assert.match(result.out, /HUNG\s+1/);
  assert.match(result.out, /INVALID\s+1/);
});
