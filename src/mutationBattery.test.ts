import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOOL = join(dirname(dirname(fileURLToPath(import.meta.url))), 'tools', 'mutation-battery.py');
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const A_ROW = 'M275-a-third-call-is-made';
const CONTROL = 'M00-control (no mutation): ';

/** Runs the tool's own `main` with the names it is given. In the place of each run of tests stands one that fails, so it stops at the control. */
const STOPPED_AT_THE_CONTROL = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location('battery', sys.argv[1])
battery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(battery)
battery.run = lambda files: 'FAIL'
sys.argv = sys.argv[1:]
battery.main()
`;

const batteryOf = (...names: string[]): { status: number | null; out: string; err: string } => {
  const { status, stdout, stderr } = spawnSync(PYTHON, ['-B', '-c', STOPPED_AT_THE_CONTROL, TOOL, ...names], { encoding: 'utf8' });
  return { status, out: stdout.trimEnd(), err: stderr.trimEnd() };
};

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
