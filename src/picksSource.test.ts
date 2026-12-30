import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isFileModule, namesIt, reachedFrom, readSource, WAYS_TO_START, type SourceRead } from './testFixtures/sourceReader.js';

const SOURCE = dirname(fileURLToPath(import.meta.url));
const ENTRY = 'picksMain.ts';
const BY_HAND_RUN = 'byHandRun.ts';
const LOCK_STEP = 'kernelGuard.ts';
/** The one file that names each of these. */
const HOME_OF_SECRET: Record<string, string> = { secrets: BY_HAND_RUN, 'agents-keystores': BY_HAND_RUN, OSPEX_TAKE_PASSWORD_FILE: 'takeRun.ts' };
const SECRET_NAMES = Object.keys(HOME_OF_SECRET);
const STARTERS = ['child_process', 'cluster', 'worker_threads'];
const OUTSIDE_MODULES = ['child_process', 'crypto', 'fs', 'path', 'readline', 'url', 'util', 'zod'];
const NOT_A_WAY_TO_START = ['ChildProcess', '_forkChild', 'default'];

const program = (): Map<string, SourceRead> => reachedFrom(ENTRY, (file) => readFileSync(join(SOURCE, file), 'utf8'));

function readOf(reached: Map<string, SourceRead>, file: string): SourceRead {
  const read = reached.get(file);
  assert.ok(read, `${file} is not among ${[...reached.keys()].join(' ')}`);
  return read;
}

/** Every start that cannot be read, by its file, in every file of a reached graph, whatever modules that file names. */
const unreadIn = (reached: Map<string, SourceRead>): string[] =>
  [...reached].flatMap(([file, { unreadStarts }]) => unreadStarts.map((form) => `${file}: ${form}`));

/** Every module from outside this repo that a reached graph brings in, once, by its name's order. */
const outsideModulesOf = (reached: Map<string, SourceRead>): string[] =>
  [...new Set([...reached.values()].flatMap(({ modules }) => modules))].filter((name) => !name.startsWith('.')).sort();

test("by the source, read as TypeScript reads it: neither the file that starts by-hand nor the one that asks for take brings in a module of files", () => {
  const reached = program();
  const outsideOf = (file: string): string[] => readOf(reached, file).modules.filter((name) => !name.startsWith('.')).sort();
  assert.deepEqual([...outsideOf(BY_HAND_RUN), ...outsideOf('takeRun.ts')].filter(isFileModule), []);
  assert.deepEqual([outsideOf(BY_HAND_RUN), outsideOf('takeRun.ts')], [['child_process', 'path', 'readline'], ['path', 'zod']]);
  assert.deepEqual(readOf(reached, 'pickFile.ts').modules.filter(isFileModule), ['fs']);
});

test('by the source, read as TypeScript reads it: one start in the file that runs by-hand, one in the lock, and none elsewhere', () => {
  const starting = [...program()].filter(([, { modules }]) => modules.some((name) => STARTERS.includes(name)));
  assert.deepEqual(new Map(starting.map(([file, { starts }]) => [file, starts])), new Map([[BY_HAND_RUN, ['spawn']], [LOCK_STEP, ['spawnSync']]]));
  assert.deepEqual(unreadIn(program()), []);
  assert.deepEqual(Object.keys(childProcess).filter((name) => !NOT_A_WAY_TO_START.includes(name)).sort(), WAYS_TO_START);
});

test('by the source, read as TypeScript reads it: every module is brought in by a plain name', () => {
  const unnamed = [...program()].flatMap(([file, { unnamedLoads }]) => unnamedLoads.map((load) => `${file}: ${load}`));
  assert.deepEqual(unnamed, []);
  assert.deepEqual(outsideModulesOf(program()), OUTSIDE_MODULES);
});

for (const [name, home] of Object.entries(HOME_OF_SECRET)) {
  test(`by the source, read as TypeScript reads it: one file names ${name}`, () => {
    const naming = [...program()].filter(([, read]) => namesIt(read, name));
    assert.deepEqual(naming.map(([file]) => file), [home]);
  });
}

const fileModulesOf = (text: string): string[] => readSource(text).modules.filter(isFileModule);
const startsOf = (text: string): string[] => readSource(text).starts;
const unreadOf = (text: string): string[] => readSource(text).unreadStarts;
const unnamedOf = (text: string): string[] => readSource(text).unnamedLoads;
const secretsOf = (text: string): string[] => SECRET_NAMES.filter((name) => namesIt(readSource(text), name));

/** A made-up text with the shape that the reader is there to catch, and one that differs in that shape alone. */
interface Control {
  shape: string;
  read: (text: string) => string[];
  text: string;
  caught: string[];
  beside: string;
  passes: string[];
}

const FROM_CHILD_PROCESS = "from 'node:child_process';\n";
const ONE_START = `import { spawn } ${FROM_CHILD_PROCESS}spawn('a');`;
const UNREAD_FORMS = [
  "import * as programs from 'node:child_process';",
  "import all from 'node:child_process';",
  "import same, { spawn } from 'node:child_process';",
  "import { default as again } from 'node:child_process';",
  "export * from 'node:child_process';",
  "import('child_process')",
  "require('child_process')",
];

const CONTROLS: Control[] = [
  {
    shape: 'an import in double quotes',
    read: fileModulesOf,
    text: 'import { readFileSync } from "node:fs";',
    caught: ['fs'],
    beside: 'import { join } from "node:path";',
    passes: [],
  },
  {
    shape: 'a bare fs',
    read: fileModulesOf,
    text: "import { readFileSync } from 'fs';",
    caught: ['fs'],
    beside: "import { join } from 'path';",
    passes: [],
  },
  {
    shape: 'a part of fs',
    read: fileModulesOf,
    text: "import { readFile } from 'node:fs/promises';",
    caught: ['fs/promises'],
    beside: "import { setTimeout } from 'node:timers/promises';",
    passes: [],
  },
  {
    shape: 'an import( of fs inside a template',
    read: fileModulesOf,
    text: 'const text = `${(await import("fs")).readFileSync(path)}`;',
    caught: ['fs'],
    beside: 'const text = `${(await import("path")).basename(path)}`;',
    passes: [],
  },
  {
    shape: 'a require( of fs inside a template',
    read: fileModulesOf,
    text: "const text = `${require('fs').readFileSync(path)}`;",
    caught: ['fs'],
    beside: "const text = `${require('path').basename(path)}`;",
    passes: [],
  },
  {
    shape: 'a second kind of start',
    read: startsOf,
    text: `import { execFile, spawn } ${FROM_CHILD_PROCESS}spawn('a');\nexecFile('b');`,
    caught: ['spawn', 'execFile'],
    beside: ONE_START,
    passes: ['spawn'],
  },
  {
    shape: 'a start by another name',
    read: startsOf,
    text: `import { spawn, exec as run } ${FROM_CHILD_PROCESS}spawn('a');\nrun('b');`,
    caught: ['spawn', 'exec'],
    beside: `import { spawn, exec as run } ${FROM_CHILD_PROCESS}spawn('a');`,
    passes: ['spawn'],
  },
  {
    shape: 'a start by the whole module',
    read: startsOf,
    text: `import * as programs ${FROM_CHILD_PROCESS}programs.fork('a');\nprograms['execSync']('b');`,
    caught: ['fork', 'execSync'],
    beside: `import * as programs ${FROM_CHILD_PROCESS}programs.fork('a');`,
    passes: ['fork'],
  },
  {
    shape: 'a way to start that is handed on',
    read: startsOf,
    text: `import { spawn } ${FROM_CHILD_PROCESS}const go = spawn;\ngo('a');\ngo('b');`,
    caught: ['spawn, handed on'],
    beside: ONE_START,
    passes: ['spawn'],
  },
  {
    shape: 'a start by a key that is worked out, at the import of the whole module',
    read: unreadOf,
    text: [...UNREAD_FORMS, "programs[how]('a');"].join('\n'),
    caught: UNREAD_FORMS,
    beside: `import { spawn, type ChildProcess } ${FROM_CHILD_PROCESS}import type * as programs ${FROM_CHILD_PROCESS}spawn('a');`,
    passes: [],
  },
  {
    shape: "a folder's name in double quotes",
    read: secretsOf,
    text: 'const folder = join(home, "secrets");',
    caught: ['secrets'],
    beside: 'const folder = join(home, "secretary");',
    passes: [],
  },
  {
    shape: "a folder's name in a template",
    read: secretsOf,
    text: 'const folder = join(home, `agents-keystores`);',
    caught: ['agents-keystores'],
    beside: 'const folder = join(home, `agents`);',
    passes: [],
  },
  {
    shape: "a folder's name between two parts of a template",
    read: secretsOf,
    text: 'const file = `${home}/secrets/${label}.password`;',
    caught: ['secrets'],
    beside: 'const file = `${home}/picks/${label}.password`;',
    passes: [],
  },
  {
    shape: "a folder's name at the start of a template",
    read: secretsOf,
    text: 'const file = `secrets/${label}.password`;',
    caught: ['secrets'],
    beside: 'const file = `picks/${label}.password`;',
    passes: [],
  },
  {
    shape: "the setting's name with no quotes",
    read: secretsOf,
    text: 'const file = process.env.OSPEX_TAKE_PASSWORD_FILE;',
    caught: ['OSPEX_TAKE_PASSWORD_FILE'],
    beside: 'const file = process.env.OSPEX_TAKE_MAIN;',
    passes: [],
  },
  {
    shape: 'a require( of a name that is not a plain string',
    read: unnamedOf,
    text: "const files = require('f' + 's');",
    caught: ["require('f' + 's')"],
    beside: "const paths = require('path');",
    passes: [],
  },
  {
    shape: 'an import( of a name that is not a plain string',
    read: unnamedOf,
    text: 'const files = await import(`${name}`);',
    caught: ['import(`${name}`)'],
    beside: 'const paths = await import(`path`);',
    passes: [],
  },
  {
    shape: 'a module asked of Node itself',
    read: unnamedOf,
    text: "const files = process.getBuiltinModule('fs');",
    caught: ['getBuiltinModule'],
    beside: "const version = process.versions['node'];",
    passes: [],
  },
  {
    shape: 'a module asked of Node itself, by a string key',
    read: unnamedOf,
    text: 'const files = process["getBuiltinModule"]("fs");\nconst load = module["createRequire"](path);',
    caught: ['"getBuiltinModule"', '"createRequire"'],
    beside: 'const version = process["version"];\nconst file = module["filename"];',
    passes: [],
  },
  {
    shape: 'a require that is not the plain callee of a load',
    read: unnamedOf,
    text: '(require)("fs");\n(0, require)("fs");\nmodule["require"]("fs");\nconst load = require;',
    caught: ['require', 'require', '"require"', 'require'],
    beside: 'require("path");',
    passes: [],
  },
  {
    shape: 'each way to run text as a program',
    read: unnamedOf,
    text: 'eval("import(\'fs\')");\nnew Function("return import(\'fs\')");\nload.constructor("return import(\'fs\')");',
    caught: ['eval', 'Function', 'constructor'],
    beside: 'const text = "import(\'fs\')";\nload.name;',
    passes: [],
  },
];

for (const { shape, read, text, caught, beside, passes } of CONTROLS) {
  test(`by the source, the control: the reader catches ${shape}`, () => {
    assert.deepEqual(read(text), caught);
    assert.deepEqual(read(beside), passes);
  });
}

/** A made-up program of two files, the second of them with the given text. */
function graphOf(helper: string): Map<string, SourceRead> {
  const files: Record<string, string> = { 'main.ts': "import './helper.js';", 'helper.ts': helper };
  return reachedFrom('main.ts', (file) => files[file] ?? assert.fail(`${file} was asked for`));
}

test('by the source, the control: a module from outside that is not on the list is refused, whatever file brings it in', () => {
  const listed = OUTSIDE_MODULES.map((name) => `import '${name}';`).join('\n');
  assert.deepEqual(outsideModulesOf(graphOf(`${listed}\nimport 'node:vm';`)), [...OUTSIDE_MODULES, 'vm'].sort());
  assert.deepEqual(outsideModulesOf(graphOf(listed)), OUTSIDE_MODULES);
});

test('by the source, the control: a start that cannot be read is found in a reached file whose modules name no starter', () => {
  const hidden = graphOf("const how = 'getBuiltin' + 'Module';\nprocess[how]('node:child_process').spawn('a');");
  assert.deepEqual(readOf(hidden, 'helper.ts').modules, []);
  assert.deepEqual(unreadIn(hidden), ["helper.ts: process[how]('node:child_process')"]);
  assert.deepEqual(unreadIn(graphOf(ONE_START)), []);
});

test('by the source, the control: the reader follows an import whatever its quotes and its form, and none for types alone', () => {
  const files: Record<string, string> = {
    'main.ts': [
      'import { a } from "./one.js";',
      "export * from './folder/two.js';",
      'await import(`./three.js`);',
      'import "node:path";',
      'import type { b } from "./five.js";',
    ].join('\n'),
    'one.ts': 'export const a = 1;',
    'folder/two.ts': 'import "../four.js";',
    'three.ts': 'import { a } from "./main.js";',
    'four.ts': '',
    'five.ts': '',
  };
  const reached = reachedFrom('main.ts', (file) => files[file] ?? assert.fail(`${file} was asked for`));
  assert.deepEqual([...reached.keys()].sort(), ['folder/two.ts', 'four.ts', 'main.ts', 'one.ts', 'three.ts']);
});
