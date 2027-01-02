import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { ENTRANTS_FILE, isPerson, readEntrants } from './entrants.js';
import {
  Bench,
  boardFetchedAt,
  capturedBoard,
  CAPTURED_AT_MS,
  changed,
  ended,
  EVERY_ROW,
  fetchGameAt,
  gameOf,
  numbersOf,
  page,
  PERSON,
  SECOND,
  TEST_AUTHOR,
} from './testFixtures/picksBench.js';
import { runWriteEntry, typedLines } from './writeEntryMain.js';

const CANADIENS = '778';
const FILE = `${PERSON}.${CANADIENS}.total.entry`;
const START = 1798416000;
const BLOCK = { number: 99793891, time: 1798396369 };

type Numbers = Record<string, Record<string, unknown>>;

/** What a person types to one question, or a change to make to the board and the clock before it is typed. */
type Typed = string | null | { type: string | null; first: () => void };

/** What one run of the command showed: every line, and each question with what was typed to it. */
interface Shown {
  code: number;
  lines: string[];
  questions: string[];
}

/** One run in this process, with these lines typed in turn. It fails the case when more is asked than is typed. */
async function write(bench: Bench, typed: readonly Typed[], argv = ['--game', CANADIENS]): Promise<Shown> {
  const lines: string[] = [];
  const questions: string[] = [];
  const ask = (question: string): Promise<string | null> => {
    const next = typed[questions.length];
    if (next === undefined) return Promise.reject(new Error(`nothing is typed to: ${question}`));
    questions.push(question);
    if (next === null || typeof next === 'string') return Promise.resolve(next);
    next.first();
    return Promise.resolve(next.type);
  };
  const world = { say: (line: string) => lines.push(line), ask, clock: () => bench.clock(), entrants: bench.entrants };
  const code = await bench.within(() => runWriteEntry(argv, world));
  assert.equal(questions.length, typed.length, `asked ${questions.length} of ${typed.length}`);
  return { code, lines, questions };
}

/** Puts a later read on the board, some seconds after the first one and with the total changed. */
function later(bench: Bench, seconds: number, total: Record<string, unknown> = {}): void {
  bench.board.nhl[0] = page(
    changed('nhl', (listing) => {
      listing.block.number = String(BLOCK.number + seconds);
      listing.block.time = String(BLOCK.time + seconds);
      const taken = new Date((BLOCK.time + seconds - 5) * 1000).toISOString();
      Object.assign(numbersOf(gameOf(listing, CANADIENS)).total ?? {}, { pollCapturedAt: taken, ...total });
    }),
  );
}

const textOf = (read: string, price: string, words: string, units = 3): string =>
  `{"author":"${TEST_AUTHOR}","format":"ospex.person-pick.v1","game":{"away":"Dallas Stars","home":"Montreal Canadiens","id":778,"league":"nhl"},"line":5.5,"market":"total","price":${price},"read":${read},"side":"under","units":${units},"words":${words}}`;
const readAfter = (seconds: number): string => `{"block":${BLOCK.number + seconds},"taken":${BLOCK.time + seconds - 5},"time":${BLOCK.time + seconds}}`;
const PRICES = '{"over":103,"under":-121}';
const WORDS = 'Both teams played last night.';
const PICK: Typed[] = ['6', '3', WORDS];

test('one pick from its question to its file: the screen, and an entry that holds the read made after the word', () =>
  Bench.use(async (bench) => {
    const change = (seconds: number, type: string): Typed => ({ type, first: () => later(bench, seconds) });
    const { code, lines, questions } = await write(bench, ['6', '3', change(20, WORDS), change(60, 'write')]);
    assert.equal(code, 0);
    assert.deepEqual(questions, [
      'Your pick, 1 to 6: ',
      'Units, 1 to 5: ',
      'Your words, one line, or Enter for none: ',
      'Type "write" to keep it. Anything else leaves nothing behind: ',
    ]);
    const text = textOf(readAfter(60), PRICES, JSON.stringify(WORDS));
    assert.deepEqual(lines, [
      '',
      'Dallas Stars (away, favorite) at Montreal Canadiens (home, underdog), NHL',
      'Starts Sun 12/27, 7:00 PM ET, in 5 hours 27 minutes.',
      '',
      "The market's numbers, read at Sun 12/27, 1:32 PM ET, each taken at Sun 12/27, 1:31 PM ET or later:",
      '  1  Dallas Stars to win         -122',
      '  2  Montreal Canadiens to win   +106',
      '  3  Dallas Stars -1.5           +216',
      '  4  Montreal Canadiens +1.5     -260',
      '  5  Over 5.5                    +103',
      '  6  Under 5.5                   -121',
      '',
      '',
      'This is your entry. Nothing is written yet.',
      '',
      '  Under 5.5 at -121, for 3 units',
      '  Dallas Stars (away) at Montreal Canadiens (home)',
      `  Your words: ${WORDS}`,
      '',
      `Its exact text, ${Buffer.byteLength(text)} of at most 4,096 bytes:`,
      textOf(readAfter(20), PRICES, JSON.stringify(WORDS)),
      '',
      'Once it is sent, anyone can read it, before the game too.',
      'It can never be changed or taken back.',
      'The board is read once more when you type "write", so its block and its two times will be newer.',
      '',
      `Written, as ${FILE}:`,
      text,
      '',
      'This command sends nothing. The pass that sends entries signs it and sends it when it runs.',
    ]);
    assert.deepEqual(bench.entries(), { [FILE]: text });
    assert.deepEqual(bench.calls(), []);
  }));

/** Each side of the list, with the line, the prices and the words of its pick. */
const SIX_SIDES = [
  ['1', 'moneyline', 'away', undefined, { away: -122, home: 106 }, 'Dallas Stars to win at -122'],
  ['2', 'moneyline', 'home', undefined, { away: -122, home: 106 }, 'Montreal Canadiens to win at +106'],
  ['3', 'spread', 'away', { away: -1.5, home: 1.5 }, { away: 216, home: -260 }, 'Dallas Stars -1.5 at +216'],
  ['4', 'spread', 'home', { away: -1.5, home: 1.5 }, { away: 216, home: -260 }, 'Montreal Canadiens +1.5 at -260'],
  ['5', 'total', 'over', 5.5, { over: 103, under: -121 }, 'Over 5.5 at +103'],
  ['6', 'total', 'under', 5.5, { over: 103, under: -121 }, 'Under 5.5 at -121'],
] as const;

for (const [typed, market, side, line, price, words] of SIX_SIDES) {
  test(`the entry is the side that was picked: ${words}`, () =>
    Bench.use(async (bench) => {
      const { code, lines } = await write(bench, [typed, '1', '', 'write']);
      assert.equal(code, 0);
      assert.ok(lines.includes(`  ${words}, for 1 unit`));
      assert.ok(lines.includes('  No words'));
      const [[name, text] = ['', '{}']] = Object.entries(bench.entries());
      const entry = JSON.parse(text) as Record<string, unknown>;
      assert.equal(name, `${PERSON}.${CANADIENS}.${market}.entry`);
      assert.deepEqual([entry.market, entry.side, entry.line, entry.price, entry.units, entry.words], [market, side, line, price, 1, null]);
    }));
}

test('a number that moves is never kept unseen: before the last screen it is said, and after the word it is asked again', () =>
  Bench.use(async (bench) => {
    const move = (type: string, seconds: number, total: Record<string, unknown>): Typed => ({ type, first: () => later(bench, seconds, total) });
    const { code, lines } = await write(bench, [
      '6',
      '3',
      move('', 10, { underOddsAmerican: -125 }),
      move('write', 20, { underOddsAmerican: -125, overOddsAmerican: 105 }),
      move('write', 30, { line: 6, overOddsAmerican: -110, underOddsAmerican: -110 }),
      move('write', 40, { line: 6, overOddsAmerican: -110, underOddsAmerican: -110 }),
    ]);
    assert.equal(code, 0);
    assert.deepEqual(lines.filter((line) => line.startsWith('It moved')), [
      'It moved while you typed: Under 5.5 at -121 is now Under 5.5 at -125.',
      'It moved while you typed: Over 5.5 at +103 is now Over 5.5 at +105.',
      'It moved while you typed: Over 5.5 at +105 is now Over 6 at -110.',
      'It moved while you typed: Under 5.5 at -125 is now Under 6 at -110.',
    ]);
    assert.equal(lines.filter((line) => line.startsWith('This is your entry')).length, 3);
    const text = textOf(readAfter(40), '{"over":-110,"under":-110}', 'null').replace('"line":5.5', '"line":6');
    assert.deepEqual(bench.entries(), { [FILE]: text });
  }));

for (const typed of ['', 'Write', 'write it', ' write', 'yes', 'y', null]) {
  test(`nothing is left behind after anything but the word: ${JSON.stringify(typed)}`, () =>
    Bench.use(async (bench) => {
      const { code, lines } = await write(bench, [...PICK, typed]);
      assert.deepEqual([code, lines.at(-1)], [1, `${typed === null ? 'Nothing more was typed.' : 'You did not keep it.'} Nothing was written.`]);
      assert.deepEqual(bench.entries(), {});
    }));
}

test('a number that is not on the list is asked again, and so are units that are not 1 to 5', () =>
  Bench.use(async (bench) => {
    const { code, questions } = await write(bench, ['0', '7', '', 'under', '1.5', '-1', ' 6 ', '0', '6', '2.0', '5', '', 'write']);
    assert.deepEqual([code, questions.filter((question) => question.startsWith('Your pick')).length, questions.filter((question) => question.startsWith('Units')).length], [0, 7, 4]);
    assert.equal((JSON.parse(bench.entries()[FILE] ?? '{}') as { units: number }).units, 5);
  }));

test('words with a hidden character or too many are asked again, and the others go in as they were typed', () =>
  Bench.use(async (bench) => {
    const words = '  "Déjà vu" \\ 🏀 <b>so</b> ';
    const { code, lines } = await write(bench, ['6', '3', 'a\u200bb', 'tab\there', 'a'.repeat(801), words, 'write']);
    assert.equal(code, 0);
    assert.deepEqual(lines.filter((line) => line.startsWith('They ')), [
      'They hold a character that cannot be seen: U+200B, at place 2. Type them again without it.',
      'They hold a character that cannot be seen: U+0009, at place 4. Type them again without it.',
      'They have 801 characters, and at most 800 fit. Type them again.',
    ]);
    assert.equal((JSON.parse(bench.entries()[FILE] ?? '{}') as { words: string }).words, words);
  }));

test('words that hold a key of the program end it, and are not shown', () =>
  Bench.use(async (bench) => {
    const key = 'a-made-up-key-of-a-provider';
    bench.environment = { XAI_API_KEY: key };
    const { code, lines } = await write(bench, ['6', '3', `Look: ${key}`]);
    assert.deepEqual([code, lines.at(-1)], [1, 'Your words hold a key of this program. Nothing was written.']);
    assert.equal(lines.join('\n').includes(key), false);
    assert.deepEqual(bench.entries(), {});
  }));

test('never an entry for a game that has started: at the first read, before the last screen, or after the word', () =>
  Bench.use(async (bench) => {
    const starts = (type: string): Typed => ({ type, first: () => (bench.clock = () => START * 1000) });
    for (const typed of [[], ['6', '3', starts(WORDS)], [...PICK, starts('write')]]) {
      bench.clock = () => (typed.length === 0 ? START * 1000 : CAPTURED_AT_MS);
      const { code, lines } = await write(bench, typed);
      assert.deepEqual([code, lines.at(-1)], [1, `Game ${CANADIENS} has started. Nothing was written.`]);
    }
    assert.deepEqual(bench.entries(), {});
    bench.board = boardFetchedAt(START * 1000 - 1);
    bench.clock = () => START * 1000 - 1;
    assert.equal((await write(bench, [...PICK, 'write'])).code, 0);
  }));

test('never an entry for a game that starts while its file is written: the start is looked at before the file gets its name', () =>
  Bench.use(async (bench) => {
    bench.board = boardFetchedAt(START * 1000 - 1);
    bench.clock = () => (bench.answerFiles().length > 0 ? START * 1000 : START * 1000 - 1);
    const { code, lines } = await write(bench, [...PICK, 'write']);
    assert.deepEqual([code, lines.at(-1), bench.answerFiles()], [1, `Game ${CANADIENS} has started. Nothing was written.`, []]);
  }));

test('never an entry written over: a second one for the market stops, also when the first came while it was typed', () =>
  Bench.use(async (bench) => {
    const standing = 'You have an entry for the total of this game already, which stays. Nothing was written.';
    const runs: Shown[] = [];
    const inBetween = { type: 'write', first: () => undefined };
    assert.equal((await write(bench, [...PICK, 'write'])).code, 0);
    const entries = bench.entries();
    runs.push(await write(bench, ['5']));
    assert.deepEqual([runs[0]?.code, runs[0]?.lines.at(-1)], [1, standing]);
    assert.equal((await write(bench, ['1', '1', '', inBetween])).code, 0);
    assert.deepEqual([bench.entries()[FILE], Object.keys(bench.entries()).length], [entries[FILE], 2]);
  }));

test('never an entry written over: two that are typed at once leave the first one', () =>
  Bench.use(async (bench) => {
    let other: Promise<Shown> | undefined;
    const world = { say: () => undefined, clock: () => bench.clock(), entrants: bench.entrants };
    const typed = ['6', '3', WORDS, 'write'];
    const slow = ['6', '1', 'The slower one.', 'write'];
    const code = await bench.within(async () => {
      let asked = 0;
      return runWriteEntry(['--game', CANADIENS], {
        ...world,
        ask: async () => {
          const line = slow[asked] ?? null;
          asked += 1;
          if (asked === slow.length) {
            other = write(bench, typed);
            await other;
          }
          return line;
        },
      });
    });
    assert.deepEqual([(await other)?.code, code], [0, 1]);
    assert.equal((JSON.parse(bench.entries()[FILE] ?? '{}') as { words: string }).words, WORDS);
  }));

const NO_PERSON = 'You are not in the list of entrants. Nothing was written.';
const personRow = { entrant: PERSON, address: TEST_AUTHOR, first: 1, last: null };
const WHO: [string, unknown, string][] = [
  ['no row', [], NO_PERSON],
  ['the rules alone', EVERY_ROW.filter(({ entrant }) => entrant !== PERSON), NO_PERSON],
  ['a row that has ended', [{ ...personRow, last: BLOCK.number - 1 }], NO_PERSON],
  ['a row that has not begun', [{ ...personRow, first: BLOCK.number + 1 }], NO_PERSON],
  ['two people', [personRow, { ...personRow, entrant: 'another-person', address: `0x${'ab'.repeat(20)}` }], `The list of entrants has more than one person: ${PERSON}, another-person. Nothing was written.`],
  ['a list that cannot be used', {}, 'The list of entrants cannot be used (Expected array, received object). Nothing was written.'],
];
for (const [name, rows, why] of WHO) {
  test(`never an entry under a row that does not count: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.lists(rows);
      const { code, lines } = await write(bench, []);
      assert.deepEqual([code, lines, bench.entries()], [1, [why], {}]);
    }));
}

const NEXT = BLOCK.number + 20;
const OTHER_ADDRESS = `0x${'ab'.repeat(20)}`;

test("never an entry in one person's file under another's row: an address that passes to another while it is typed ends it", () =>
  Bench.use(async (bench) => {
    bench.lists([{ ...personRow, last: NEXT - 1 }, { ...personRow, entrant: 'another-person', first: NEXT }]);
    const readAt = (seconds: number, type: string): Typed => ({ type, first: () => later(bench, seconds) });
    for (const typed of [['6', '3', readAt(20, WORDS)], [...PICK, readAt(20, 'write')]]) {
      bench.board = capturedBoard();
      const { code, lines } = await write(bench, typed);
      assert.deepEqual([code, lines.at(-1)], [1, `The row of ${PERSON} in the list of entrants does not count any more. Nothing was written.`]);
      assert.deepEqual(bench.answerFiles(), []);
    }
    bench.board = capturedBoard();
    assert.equal((await write(bench, [...PICK, readAt(19, 'write')])).code, 0);
    assert.deepEqual(Object.keys(bench.entries()), [FILE]);
  }));

test("a person's new address is on a screen of its own before the entry is kept under it", () =>
  Bench.use(async (bench) => {
    bench.lists([{ ...personRow, last: NEXT - 1 }, { ...personRow, address: OTHER_ADDRESS, first: NEXT }]);
    const { code, lines } = await write(bench, [...PICK, { type: 'write', first: () => later(bench, 20) }, 'write']);
    const text = textOf(readAfter(20), PRICES, JSON.stringify(WORDS)).replace(TEST_AUTHOR, OTHER_ADDRESS);
    assert.deepEqual([code, bench.entries(), lines.filter((line) => line === text).length], [0, { [FILE]: text }, 2]);
  }));

test('a market with no number is left out by name with the reason, and its number that goes away ends it', () =>
  Bench.use(async (bench) => {
    const without = (market: string) => (): void => {
      bench.board.nhl[0] = page(changed('nhl', (listing) => delete numbersOf(gameOf(listing, CANADIENS))[market]));
    };
    without('spread')();
    const { code, lines, questions } = await write(bench, ['4', '1', '', 'write']);
    assert.deepEqual([code, lines[0], questions[0]], [0, "The spread is left out: the market's number is not whole (Required).", 'Your pick, 1 to 4: ']);
    assert.deepEqual(Object.keys(bench.entries()), [FILE]);

    bench.board = capturedBoard();
    const gone = await write(bench, ['1', '1', '', { type: 'write', first: without('moneyline') }]);
    assert.deepEqual([gone.code, gone.lines.at(-1)], [1, "The moneyline gets no entry now: the market's number is not whole (Required). Nothing was written."]);
    assert.deepEqual(Object.keys(bench.entries()), [FILE]);
  }));

test('it says no favorite for a level market, and takes the spread for one where there is no moneyline', () =>
  Bench.use(async (bench) => {
    const titleWith = async (change: (numbers: Numbers) => unknown): Promise<string | undefined> => {
      bench.board.nhl[0] = page(changed('nhl', (listing) => change(numbersOf(gameOf(listing, CANADIENS)))));
      return (await write(bench, [null])).lines.find((line) => line.includes(' at Montreal Canadiens ('));
    };
    assert.equal(await titleWith((numbers) => Object.assign(numbers.moneyline ?? {}, { awayOddsAmerican: -110, homeOddsAmerican: -110 })), 'Dallas Stars (away) at Montreal Canadiens (home), NHL');
    assert.equal(await titleWith((numbers) => delete numbers.moneyline), 'Dallas Stars (away, favorite) at Montreal Canadiens (home, underdog), NHL');
    assert.equal(await titleWith((numbers) => Object.assign(numbers.moneyline ?? {}, { awayOddsAmerican: 130, homeOddsAmerican: -150 })), 'Dallas Stars (away, underdog) at Montreal Canadiens (home, favorite), NHL');
  }));

test('what it is started with: one game by its number, and a home folder that is there', () =>
  Bench.use(async (bench) => {
    for (const argv of [[], ['--game', '0778'], ['--game', '../778'], ['--game', CANADIENS, '--yes'], [CANADIENS]]) {
      assert.deepEqual((await write(bench, [], argv)).lines, ['usage: yarn -s write-entry --game <id>. Nothing was written.']);
    }
    assert.match((await write(bench, [], ['--game', '999999'])).lines[0] ?? '', /^Game 999999 is not on the board/);
    bench.environment = { OSPEX_AGENTS_HOME: undefined };
    assert.match((await write(bench, [])).lines[0] ?? '', /^OSPEX_AGENTS_HOME must be .* Nothing was written\.$/);
  }));

test('what is typed is given line by line, also when it came at once, and its end is no line', async () => {
  const [input, output] = [new PassThrough(), new PassThrough()];
  const { ask, close } = typedLines(input, output);
  input.end('6\n\n Déjà vu 🏀 \r\nwrite');
  const given = [await ask('One: '), await ask('Two: '), await ask('Three: '), await ask('Four: '), await ask('Five: '), await ask('Six: ')];
  close();
  assert.deepEqual(given, ['6', '', ' Déjà vu 🏀 ', 'write', null, null]);
  assert.equal(String(output.read(output.readableLength)).startsWith('One: Two: Three: Four: '), true);
});

test("the command itself, with the list of this repo: before its person's first block it says that nobody is in the list, and from that block on it keeps the entry under that person's name and address", () =>
  Bench.use(async (bench) => {
    const rows = readEntrants(ENTRANTS_FILE);
    assert.ok(typeof rows !== 'string', String(rows));
    const [person, ...others] = rows.filter(isPerson);
    assert.ok(person !== undefined && others.length === 0, 'the list of this repo has one person');
    const writeAt = (block: number): ReturnType<typeof ended> => {
      const seconds = Math.floor(Date.now() / SECOND);
      const listing = changed('nhl', (board) => {
        Object.assign(board.block, { number: String(block), time: String(seconds) });
        const game = gameOf(board, CANADIENS);
        game.start = '9999999999';
        fetchGameAt(game, seconds * SECOND);
      });
      bench.board.nhl[0] = page(listing);
      return ended(bench.writeEntryCommand(['--game', CANADIENS], '6\n3\n\nwrite\n'));
    };

    const before = await writeAt(person.first - 1);
    assert.deepEqual([before.code, before.out.trimEnd(), before.err], [1, NO_PERSON, '']);
    assert.deepEqual(bench.entries(), {});

    const { code, err } = await writeAt(person.first);
    assert.deepEqual([code, err], [0, '']);
    const kept = Object.entries(bench.entries()).map(([name, text]) => [name, (JSON.parse(text) as { author: string }).author]);
    assert.deepEqual(kept, [[`${person.entrant}.${CANADIENS}.total.entry`, person.address]]);
  }));
