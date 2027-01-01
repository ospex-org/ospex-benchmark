import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PAGE = 'RULES.md';

const TITLE = '# The Ospex benchmark: the rules';
const OPERATORS_TOP =
  '> AI models, six baselines (always home team, always under, etc.) and one person pick NBA and NHL games. Every pick is recorded on chain before the game starts. One value says how each did against the closing number: "Beats a X% vig." Nothing is bet. For every pick, what Ospex gave the model and what the model answered is public.';

const TARGETS = [
  'docs/ASK.md',
  'docs/ENTRIES.md',
  'docs/ENTRIES.md#the-list-of-entrants',
  'docs/PICKS.md',
  'docs/PUBLIC-RECORD.md',
  'operations/day-cap.json',
  'prices/models.json',
  'prompts/',
  'src/baselineRules.ts',
  'src/marketNumber.ts',
];
const STILL_TO_COME = 15;
const NEVER_A_SEARCH = 'it is never called a search';

const LINK_TARGET = /(?<=\]\()[^()]+(?=\))/g;
const HEADING = /^#{1,6} (.+)$/;
const NOT_IN_AN_ANCHOR = /[^\p{L}\p{N} _-]/gu;
const SEARCH_WITHOUT_WEB = /(?<!\bweb\s)\bsearch\w*/gi;

const textOf = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const linesOf = (path: string): string[] => textOf(path).split(/\r?\n/);
const timesIn = (text: string, words: string): number => text.split(words).length - 1;

/** The anchors that GitHub gives a page's headings. */
const anchorsOf = (path: string): string[] =>
  linesOf(path).flatMap((line) => {
    const heading = HEADING.exec(line)?.[1];
    return heading === undefined ? [] : [heading.toLowerCase().replace(NOT_IN_AN_ANCHOR, '').replaceAll(' ', '-')];
  });

/** Whether a target names a file, a folder where it ends in a slash, or a heading, that the repo has. */
function leadsSomewhere(target: string): boolean {
  const [path = '', anchor] = target.split('#');
  const there = statSync(join(ROOT, path), { throwIfNoEntry: false });
  const isThere = path.endsWith('/') ? there?.isDirectory() : there?.isFile();
  return isThere === true && (anchor === undefined || anchorsOf(path).includes(anchor));
}

test('the rules link the ten places that prove them, and no other', () => {
  const linked = textOf(PAGE).match(LINK_TARGET) ?? [];
  assert.deepEqual([...new Set(linked)].sort(), TARGETS);
});

for (const target of TARGETS) {
  test(`a link of the rules leads to what is there: ${target}`, () => {
    assert.ok(leadsSomewhere(target), `${target} is not in this repo`);
  });
}

test("the operator's own words stand under the title, unchanged", () => {
  assert.deepEqual(linesOf(PAGE).slice(0, 4), [TITLE, '', OPERATORS_TOP, '']);
});

test('no rule is open', () => {
  assert.equal(timesIn(textOf(PAGE), 'OPEN'), 0);
});

test('the rules say "to come" fifteen times', () => {
  assert.equal(timesIn(textOf(PAGE), 'TO COME'), STILL_TO_COME);
});

test('"search" stands once without "web", in what is never called one', () => {
  const page = textOf(PAGE);
  const bare = [...page.matchAll(SEARCH_WITHOUT_WEB)].map(({ 0: word, index }) => page.slice(0, index + word.length).slice(-NEVER_A_SEARCH.length));
  assert.deepEqual(bare, [NEVER_A_SEARCH]);
});
