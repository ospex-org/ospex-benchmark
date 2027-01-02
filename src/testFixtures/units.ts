import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/** The line by which a unit starts this source of the repo, with what follows it: by the Node that `.node-version` names, and by no other. */
export const startLine = (source: string): string =>
  `ExecStart=/bin/sh -c 'exec "$$\{OSPEX_NODEJS_HOME}/node-v$$(cat .node-version)-linux-x64/bin/node" --import tsx ${source}'`;

const OWNER_ALONE_WRITES = 0o644;

/** Whether a case can have systemd read a unit here, as the `skip` of that case. */
export const withSystemd = { skip: spawnSync('systemd-analyze', ['--version']).status === 0 ? false : 'this system has no systemd-analyze' };

/** What systemd says against these unit files, with their text changed where a change is given. It reads copies of them, for it also speaks against a file that everyone can write, as the files of a checkout may be. */
export function complaintsOf(units: readonly string[], change = (text: string): string => text): string[] {
  const folder = mkdtempSync(join(tmpdir(), 'units-'));
  try {
    const copies = units.map((path) => join(folder, basename(path)));
    units.forEach((path, at) => writeFileSync(copies[at] as string, change(readFileSync(path, 'utf8')), { mode: OWNER_ALONE_WRITES }));
    const { stdout, stderr } = spawnSync('systemd-analyze', ['verify', ...copies], { encoding: 'utf8' });
    return `${stdout}${stderr}`.split('\n').filter((line) => units.some((path) => line.includes(basename(path))));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
