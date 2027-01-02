import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BASELINE_RULES_PARTICIPANTS } from './baselineRules.js';
import { ENTRANTS_FILE, isPerson, readEntrants, rowsAt, type EntrantRow } from './entrants.js';
import { MODEL_ENTRANTS } from './modelEntrants.js';
import { TEST_AUTHOR } from './testFixtures/picksBench.js';

const OTHER_ADDRESS = `0x${'ab'.repeat(20)}`;
const ROW: EntrantRow = { entrant: 'made-up-person', address: TEST_AUTHOR, first: 100, last: null };

function readText(text: string): EntrantRow[] | string {
  const folder = mkdtempSync(join(tmpdir(), 'entrants-'));
  try {
    const path = join(folder, 'addresses.json');
    writeFileSync(path, text);
    return readEntrants(path);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const readRows = (...rows: unknown[]): EntrantRow[] | string => readText(JSON.stringify(rows));

/** The address that signs the operator's entries, with the capitals of its checksum. */
const OPERATORS_ADDRESS = '0xa5FE2d1dd5Ed1F8E651E579C20B776c1aEd23305';

/** The block in which the recorder was made. */
const RECORDERS_BLOCK = 100086254;

test("the list of this repo can be used, and holds no published test address", () => {
  const rows = readEntrants(ENTRANTS_FILE);
  assert.ok(typeof rows !== 'string', String(rows));
  assert.equal(rows.some(({ address }) => address === TEST_AUTHOR), false);
});

test("the list of this repo holds the operator's row and no other: the address is its checksum's in small letters, and it counts from the recorder's block on", () => {
  assert.deepEqual(readEntrants(ENTRANTS_FILE), [{ entrant: 'vince', address: OPERATORS_ADDRESS.toLowerCase(), first: RECORDERS_BLOCK, last: null }]);
});

test('a row counts from its first block to its last one, both included, and one that has ended stays in the list', () => {
  const ended = { ...ROW, first: 100, last: 199 };
  const next = { ...ROW, address: OTHER_ADDRESS, first: 200, last: null };
  const rows = readRows(ended, next);
  assert.ok(typeof rows !== 'string', String(rows));
  const addressesAt = (block: number): string[] => rowsAt(rows, block).map(({ address }) => address);
  assert.deepEqual([99, 100, 199, 200, 1e9].map(addressesAt), [[], [TEST_AUTHOR], [TEST_AUTHOR], [OTHER_ADDRESS], [OTHER_ADDRESS]]);
  assert.equal(rows.length, 2);
});

const USED: Record<string, unknown[]> = {
  'no row': [],
  'one block alone': [{ ...ROW, last: 100 }],
  'two entrants with two addresses': [ROW, { ...ROW, entrant: 'another-person', address: OTHER_ADDRESS }],
  'one address that passes to another entrant': [{ ...ROW, last: 199 }, { ...ROW, entrant: 'another-person', first: 200 }],
};
for (const [name, rows] of Object.entries(USED)) test(`a list that can be used: ${name}`, () => assert.deepEqual(readRows(...rows), rows));

const REFUSED: [string, unknown[], RegExp][] = [
  ['an address with an upper-case letter', [{ ...ROW, address: TEST_AUTHOR.replace('f', 'F') }], /0\.address: /],
  ['an address that is too short', [{ ...ROW, address: TEST_AUTHOR.slice(0, -1) }], /0\.address: /],
  ['a name with a dot', [{ ...ROW, entrant: 'made.up' }], /0\.entrant: /],
  ['a name that is too long', [{ ...ROW, entrant: 'a'.repeat(65) }], /0\.entrant: /],
  ['a first block of 0', [{ ...ROW, first: 0 }], /0\.first: /],
  ['a first block as a text', [{ ...ROW, first: '100' }], /0\.first: /],
  ['a last block before the first', [{ ...ROW, last: 99 }], /its last block is before its first/],
  ['no last block', [{ entrant: ROW.entrant, address: ROW.address, first: 100 }], /0\.last: Required/],
  ['a field too many', [{ ...ROW, name: 'A name' }], /0: Unrecognized key/],
  ['one entrant with two addresses at one block', [{ ...ROW, last: 200 }, { ...ROW, address: OTHER_ADDRESS, first: 200 }], /count at one block/],
  ['one address of two entrants at one block', [{ ...ROW, entrant: 'another-person', first: 5000 }, ROW], /count at one block/],
];
for (const [name, rows, why] of REFUSED) {
  test(`a list that is refused whole: ${name}`, () => {
    const read = readRows({ entrant: 'a-good-one', address: `0x${'cd'.repeat(20)}`, first: 1, last: null });
    assert.equal(read.length, 1);
    assert.match(String(readRows(...rows)), why);
  });
}

test('a list that is refused whole: no JSON, no list, and no file', () => {
  assert.match(String(readText('[')), /^The list of entrants cannot be read \(SyntaxError/);
  assert.match(String(readText('{}')), /^The list of entrants cannot be used \(Expected array/);
  assert.match(String(readEntrants(join(tmpdir(), 'no-such-folder', 'addresses.json'))), /^The list of entrants cannot be read \(Error: ENOENT/);
});

test("a person is an entrant that is no rule and no model's", () => {
  const isOne = (entrant: string): boolean => isPerson({ ...ROW, entrant });
  assert.deepEqual([...BASELINE_RULES_PARTICIPANTS, ...MODEL_ENTRANTS].filter(isOne), []);
  assert.equal(isOne('made-up-person'), true);
});
