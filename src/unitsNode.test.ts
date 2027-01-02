import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startLine } from './testFixtures/unitLine.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OPERATIONS = join(ROOT, 'operations');
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const NODE_VERSION = readFileSync(join(ROOT, '.node-version'), 'utf8').trim();

/** Each unit that starts a program of this repo, with what a person types after `yarn -s` for the same one. */
const TYPED: Record<string, string> = {
  'ask-open-games.service': 'ask-open-games',
  'picks.service': 'picks --every-open-game',
  'record-entries.service': 'record-entries',
};

const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };

/** The source that a unit starts, with what follows it. */
function sourceOf(unit: string): string {
  const [script = '', ...rest] = (TYPED[unit] ?? '').split(' ');
  return [scripts[script]?.replace(/^tsx /, ''), ...rest].join(' ');
}

const lineOf = (unit: string): string | undefined =>
  readFileSync(join(OPERATIONS, unit), 'utf8').split(/\r?\n/).find((line) => line.startsWith('ExecStart='));

test('each unit starts the program that its command starts, by the one Node that the repo names', () => {
  const units = readdirSync(OPERATIONS).filter((name) => name.endsWith('.service'));
  assert.deepEqual(units.map((unit) => [unit, lineOf(unit)]), Object.keys(TYPED).map((unit) => [unit, startLine(sourceOf(unit))]));
});

test('the version of that Node stands in one file, as one exact version, and in no unit and no workflow', () => {
  assert.match(NODE_VERSION, /^\d+\.\d+\.\d+$/);
  const others = [OPERATIONS, WORKFLOWS].flatMap((folder) => readdirSync(folder).map((name) => join(folder, name)));
  assert.deepEqual(others.filter((path) => readFileSync(path, 'utf8').includes(NODE_VERSION)), []);
  assert.ok(readFileSync(join(WORKFLOWS, 'ci.yml'), 'utf8').includes("node-version-file: '.node-version'"));
});

/** Puts a program in the place of a Node of this version. It writes its own path and what it was given. */
function putNode(path: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '#!/bin/sh\necho "$0 $*"\n', { mode: 0o755 });
}

const nodeIn = (nodes: string, version: string): string => join(nodes, `node-v${version}-linux-x64`, 'bin', 'node');

/** What stands beside a unit when it starts: the folder of its checkout, and its setting. */
interface Place {
  checkout: string;
  nodes: string | undefined;
}

/** Runs a unit's own line, as systemd gives it to the shell, where another Node is the first that a shell finds. */
function starts(unit: string, root: string, { checkout, nodes }: Place): { status: number | null; ran: string } {
  const found = join(root, 'found');
  putNode(join(found, 'node'));
  const [, line = ''] = /^ExecStart=\/bin\/sh -c '(.*)'$/.exec(lineOf(unit) ?? '') ?? [];
  const env = { PATH: `${found}:/usr/bin:/bin`, ...(nodes === undefined ? {} : { OSPEX_NODEJS_HOME: nodes }) };
  const { status, stdout } = spawnSync('/bin/sh', ['-c', line.replaceAll('$$', '$')], { cwd: checkout, env, encoding: 'utf8' });
  return { status, ran: stdout.trimEnd() };
}

const ANOTHER_VERSION = '20.20.2';
const NOT_FOUND = 127;

/** Every way in which the Node of a unit is not there. */
const WITHOUT: Record<string, (root: string) => Place> = {
  'its folder is not there': (root) => ({ checkout: ROOT, nodes: join(root, 'nowhere') }),
  'its setting is missing': () => ({ checkout: ROOT, nodes: undefined }),
  'another version alone is there': (root) => {
    putNode(nodeIn(join(root, 'others'), ANOTHER_VERSION));
    return { checkout: ROOT, nodes: join(root, 'others') };
  },
  'the checkout names no version': (root) => ({ checkout: root, nodes: join(root, 'nodes') }),
};

const withFolder = (body: (root: string) => void): void => {
  const root = mkdtempSync(join(tmpdir(), 'units-'));
  try {
    putNode(nodeIn(join(root, 'nodes'), NODE_VERSION));
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const withShell = { skip: process.platform === 'win32' ? 'this system has no /bin/sh' : false };

for (const unit of Object.keys(TYPED)) {
  test(`a unit runs its program by its own Node, whatever node a shell finds: ${unit}`, withShell, () =>
    withFolder((root) => {
      const nodes = join(root, 'nodes');
      assert.deepEqual(starts(unit, root, { checkout: ROOT, nodes }), { status: 0, ran: `${nodeIn(nodes, NODE_VERSION)} --import tsx ${sourceOf(unit)}` });
    }));

  for (const [how, place] of Object.entries(WITHOUT)) {
    test(`never a unit that runs something without its own Node: ${unit}, ${how}`, withShell, () =>
      withFolder((root) => assert.deepEqual(starts(unit, root, place(root)), { status: NOT_FOUND, ran: '' })));
  }
}
