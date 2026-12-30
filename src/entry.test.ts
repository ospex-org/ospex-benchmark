import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { entryText, hasEntry, keepEntry, NotWritten, type Pick, type ReadMarket } from './entry.js';
import { HIDDEN_CHARACTERS, hiddenIn } from './hiddenCharacters.js';
import type { MarketNumber, PricedSide } from './marketNumber.js';
import type { PlannedGame } from './plannedGame.js';
import { TEST_AUTHOR } from './testFixtures/picksBench.js';
import type { MarketKey } from './types.js';

const EXAMPLES = fileURLToPath(new URL('../fixtures/entries/', import.meta.url));

const TIMES = { block: 99822831, readAt: 1798439779000, now: 1798439779000 };
const NBA_GAME: PlannedGame = { gameId: '782', league: 'nba', away: 'Harbor City Gulls', home: 'Northfield Miners', startsAt: 1798450000000, ...TIMES };
const NHL_GAME: PlannedGame = { gameId: '783', league: 'nhl', away: 'Lakeside Otters', home: 'Granite Bay Bears', startsAt: 1798450000000, ...TIMES };
const OTHER_GAME: PlannedGame = { ...NBA_GAME, league: 'league2' };

const numberOf = (lineTicks: number, first: PricedSide, second: PricedSide): MarketNumber => ({
  lineTicks,
  sides: [first, second],
  changedAt: 1798430000000,
  pollCapturedAt: 1798439740999,
  asWritten: { changedAt: '2026-12-28T04:00:00Z', pollCapturedAt: '2026-12-28T06:35:40.999Z' },
});
const teams = (lineTicks: number, away: number, home: number): MarketNumber =>
  numberOf(lineTicks, { side: 'away', price: away }, { side: 'home', price: home });
const totalOf = (lineTicks: number, over: number, under: number): MarketNumber =>
  numberOf(lineTicks, { side: 'over', price: over }, { side: 'under', price: under });

const readOf = (planned: PlannedGame, market: MarketKey, number: MarketNumber): ReadMarket => ({ planned, market, number });
const SPREAD = readOf(NBA_GAME, 'spread', teams(-40, -110, -110));
const MONEYLINE = readOf(NHL_GAME, 'moneyline', teams(0, -122, 106));
const TOTAL = readOf(NHL_GAME, 'total', totalOf(55, 103, -121));

const ruled = (rule: string, side: Pick['side']): Pick => ({ format: 'ospex.rule-pick.v1', rule, rules: 'baseline-rules-v1', side, units: 1 });
const said = (side: Pick['side'], units: number, words: string | null): Pick => ({ format: 'ospex.person-pick.v1', side, units, words });

const BOTH_TIRED = 'Both teams played last night, and the away team is deeper.';

/** What the formats' own examples hold, put in the words of this program. */
const EXAMPLE_PICKS: Record<string, [ReadMarket, Pick]> = {
  'rule-spread': [SPREAD, ruled('baseline-underdog', 'away')],
  'rule-moneyline': [MONEYLINE, ruled('baseline-favorite', 'away')],
  'rule-total': [TOTAL, ruled('baseline-under', 'under')],
  'rule-in-another-league': [readOf(OTHER_GAME, 'spread', SPREAD.number), ruled('baseline-underdog', 'away')],
  'person-with-words': [SPREAD, said('away', 5, BOTH_TIRED)],
  'person-without-words': [TOTAL, said('under', 3, null)],
  'person-beside-the-noncharacters': [SPREAD, said('away', 1, 'Made up beside them: \ufdcf \ufdf0 \ufffd.')],
};

const example = (name: string): string => readFileSync(join(EXAMPLES, `${name}.entry`), 'utf8');

for (const [name, [read, pick]] of Object.entries(EXAMPLE_PICKS)) {
  test(`the formats' own example, byte for byte: ${name}`, () => assert.equal(entryText(TEST_AUTHOR, read, pick), example(name)));
}

test("the formats' own example, byte for byte: a person's at the bounds, whose line is 0 and whose words are 800 characters", () => {
  const text = example('person-at-the-bounds');
  const { words } = JSON.parse(text) as { words: string };
  assert.equal(Array.from(words).length, 800);
  assert.equal(entryText(TEST_AUTHOR, readOf(NBA_GAME, 'spread', teams(0, 100, -100)), said('home', 2, words)), text);
});

test("the formats' own example, byte for byte: there is none of a rule or a person that this program does not write", () => {
  const written = [...Object.keys(EXAMPLE_PICKS), 'person-at-the-bounds'].map((name) => `${name}.entry`);
  assert.deepEqual(readdirSync(EXAMPLES).filter((name) => !name.startsWith('model-')).sort(), written.sort());
});

const RULED = ruled('baseline-home', 'home');
const withGame = (change: Partial<PlannedGame>): ReadMarket => readOf({ ...NBA_GAME, ...change }, 'spread', SPREAD.number);
const withNumber = (market: MarketKey, number: MarketNumber): ReadMarket => readOf(NBA_GAME, market, number);
const takenAt = (ms: number): ReadMarket => withNumber('spread', { ...SPREAD.number, pollCapturedAt: ms });
const wordsOf = (words: string): [ReadMarket, Pick] => [SPREAD, said('away', 1, words)];

/** Each bound of a field: an entry just within it, one just beyond it, and what is then said. */
const BOUNDS: [string, [ReadMarket, Pick, string?], [ReadMarket, Pick, string?], RegExp][] = [
  ['an address', [SPREAD, RULED], [SPREAD, RULED, TEST_AUTHOR.toUpperCase()], /author: /],
  ['a game id', [withGame({ gameId: '9007199254740991' }), RULED], [withGame({ gameId: '9007199254740993' }), RULED], /game\.id: /],
  ['a league', [withGame({ league: 'a234567890123456' }), RULED], [withGame({ league: 'a2345678901234567' }), RULED], /game\.league: /],
  ['a league in lower case', [withGame({ league: 'nba' }), RULED], [withGame({ league: 'NBA' }), RULED], /game\.league: /],
  ['the length of a team', [withGame({ away: 'a'.repeat(64) }), RULED], [withGame({ away: 'a'.repeat(65) }), RULED], /game\.away: /],
  ['the letters of a team', [withGame({ home: 'A ~ !' }), RULED], [withGame({ home: 'Montréal' }), RULED], /game\.home: /],
  ['a team with a word', [withGame({ home: ' a ' }), RULED], [withGame({ home: '   ' }), RULED], /game\.home: /],
  ['a spread', [withNumber('spread', teams(9999, -110, -110)), RULED], [withNumber('spread', teams(10000, -110, -110)), RULED], /line\.away: .*line\.home: /],
  ['a total', [withNumber('total', totalOf(9999, -110, -110)), ruled('baseline-over', 'over')], [withNumber('total', totalOf(10000, -110, -110)), ruled('baseline-over', 'over')], /line: /],
  ['a total above 0', [withNumber('total', totalOf(1, -110, -110)), ruled('baseline-over', 'over')], [withNumber('total', totalOf(0, -110, -110)), ruled('baseline-over', 'over')], /line: /],
  ['a high price', [withNumber('spread', teams(-40, 100000, -100000)), RULED], [withNumber('spread', teams(-40, 100001, -110)), RULED], /price\.away: /],
  ['a low price', [withNumber('spread', teams(-40, 100, -100)), RULED], [withNumber('spread', teams(-40, -110, -99)), RULED], /price\.home: /],
  ['a block', [withGame({ block: 1 }), RULED], [withGame({ block: 0 }), RULED], /read\.block: /],
  ['the first time', [takenAt(1000000000000), RULED], [takenAt(999999999999), RULED], /read\.taken: /],
  ['the last time', [takenAt(9999999999999), RULED], [takenAt(10000000000000), RULED], /read\.taken: /],
  ['a side of its market', [SPREAD, RULED], [SPREAD, ruled('baseline-over', 'over')], /side: /],
  ["a rule's name", [SPREAD, ruled('a'.repeat(64), 'home')], [SPREAD, ruled('a'.repeat(65), 'home')], /rule: /],
  ["a rule's letters", [SPREAD, ruled('a-1', 'home')], [SPREAD, ruled('a--1', 'home')], /rule: /],
  ['the least units', [SPREAD, said('home', 1, null)], [SPREAD, said('home', 0, null)], /units: /],
  ['the most units', [SPREAD, said('home', 5, null)], [SPREAD, said('home', 6, null)], /units: /],
  ['whole units', [SPREAD, said('home', 2, null)], [SPREAD, said('home', 1.5, null)], /units: /],
  ['the length of words, in characters', wordsOf('🏀'.repeat(800)), wordsOf('🏀'.repeat(801)), /words: /],
  ['words with a word', wordsOf(' . '), wordsOf('\u00a0 '), /words: /],
  ['words that are seen', wordsOf('a b'), wordsOf('a\u200bb'), /words: /],
];

for (const [name, within, beyond, why] of BOUNDS) {
  test(`never an entry that does not fit its format: ${name}`, () => {
    const textOf = ([read, pick, author = TEST_AUTHOR]: [ReadMarket, Pick, string?]): string => entryText(author, read, pick);
    assert.ok(textOf(within).length > 0);
    assert.throws(() => textOf(beyond), (error) => error instanceof NotWritten && why.test(error.message));
  });
}

const LAST_CODE_POINT = 0x10ffff;

test('the hidden characters: each row of the list from its first to its last, and not what stands beside it', () => {
  const isListed = (code: number): boolean => HIDDEN_CHARACTERS.some(([first, last]) => first <= code && code <= last);
  let count = 0;
  for (const [first, last] of HIDDEN_CHARACTERS) {
    count += last - first + 1;
    for (const code of [first, last]) assert.equal(hiddenIn(`ab${String.fromCodePoint(code)}`)?.place, 3, code.toString(16));
    for (const code of [first - 1, last + 1]) {
      if (code >= 0 && code <= LAST_CODE_POINT && !isListed(code)) assert.equal(hiddenIn(String.fromCodePoint(code)), null, code.toString(16));
    }
  }
  assert.deepEqual([HIDDEN_CHARACTERS.length, count], [47, 6387]);
  assert.deepEqual(hiddenIn('🏀 a\u00ad'), { name: 'U+00AD', place: 4 });
  assert.deepEqual(hiddenIn(`a${'🏀'.slice(0, 1)}`), { name: 'U+D83C', place: 2 });
});

test('never an entry that holds a key of the program, plainly or under escapes, and what is said does not hold it', () => {
  const key = 'a-made-up-key "with" marks';
  const before = process.env.XAI_API_KEY;
  try {
    process.env.XAI_API_KEY = key;
    for (const words of [`Look: ${key}.`, `Look: ${JSON.stringify(key)}.`]) {
      assert.throws(
        () => entryText(TEST_AUTHOR, SPREAD, said('away', 1, words)),
        (error) => error instanceof NotWritten && /holds a key/.test(error.message) && !error.message.includes('made-up'),
      );
    }
    assert.ok(entryText(TEST_AUTHOR, SPREAD, said('away', 1, 'Look: a-made-up-key.')));
  } finally {
    if (before === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = before;
  }
});

test('never an entry written over: its file holds the bytes of the first one and nothing else', () => {
  const home = mkdtempSync(join(tmpdir(), 'entry-'));
  const pick = { entrant: 'made-up-person', game: '782', market: 'spread' } as const;
  const text = entryText(TEST_AUTHOR, SPREAD, said('away', 5, 'Déjà vu 🏀'));
  try {
    assert.equal(hasEntry(home, pick), false);
    const { startsAt } = NBA_GAME;
    const clock = (): number => startsAt - 1;
    assert.equal(keepEntry(home, pick, text, startsAt, clock), true);
    assert.equal(keepEntry(home, pick, entryText(TEST_AUTHOR, SPREAD, said('home', 1, null)), startsAt, clock), false);
    assert.deepEqual([hasEntry(home, pick), readdirSync(home), readdirSync(join(home, 'answers'))], [true, ['answers'], ['made-up-person.782.spread.entry']]);
    assert.deepEqual(readFileSync(join(home, 'answers', 'made-up-person.782.spread.entry')), Buffer.from(text, 'utf8'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
