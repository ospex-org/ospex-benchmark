import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { canonicalize, sha256Hex } from './canonical.js';
import { MOST_BYTES } from './entry.js';
import { ENTRY_FAULTS, pickOfFile, type EntryFault } from './entryCheck.js';
import { entryOf, PUBLIC_RECORD, publicName, readPublicRecord, STOOD, type Again } from './publicRecord.js';
import { ENDPOINTS, EVERY_ROW, PERSON, RULE_ADDRESSES } from './testFixtures/picksBench.js';
import { GAME, gist, gistOf, HOME_ENTRY, MODEL, MODEL_ENTRIES, OVER_ENTRY, RecordBench, ROWS } from './testFixtures/recordBench.js';

const EXAMPLES = fileURLToPath(new URL('../fixtures/entries/', import.meta.url));
const FAVORITE_ENTRY = `baseline-favorite.${GAME}.moneyline`;
const [MODEL_MONEYLINE, MODEL_TOTAL] = MODEL_ENTRIES as [string, string];
const NAMES = [HOME_ENTRY, FAVORITE_ENTRY, OVER_ENTRY, ...MODEL_ENTRIES];
const BLOCK_OF_THE_READ = 99793891;
const linuxOnly = { skip: process.platform === 'win32' ? 'this system has no file modes' : false };

/** One way in which an entry is not what our own producers write: what is done to it, by whose name its lines go then, and the reason. */
interface Bad {
  fault: EntryFault;
  does: (bench: RecordBench) => void;
  /** The entry that is broken: the one of the home team unless it says another. */
  of?: string;
  /** The name of the file once it is broken, without its ending, where that is another. */
  becomes?: string;
}

type Fields = Record<string, unknown>;
const fieldsOf = (bench: RecordBench, name: string): Fields => JSON.parse(readFileSync(bench.entryPath(name), 'utf8')) as Fields;

/** Writes an entry anew with other fields, in the one way that an entry is written. */
const withFields = (over: Fields, name = HOME_ENTRY) => (bench: RecordBench): void =>
  writeFileSync(bench.entryPath(name), canonicalize({ ...fieldsOf(bench, name), ...over }));

const withText = (made: (text: string) => string | Buffer, name = HOME_ENTRY) => (bench: RecordBench): void =>
  writeFileSync(bench.entryPath(name), made(readFileSync(bench.entryPath(name), 'utf8')));

const withRow = (over: Fields, name = 'baseline-home') => (bench: RecordBench): void =>
  bench.bench.lists(ROWS.map((row) => (row.entrant === name ? { ...row, ...over } : row)));

const renamed = (becomes: string, fault: EntryFault): Bad => ({
  fault,
  becomes,
  does: (bench) => renameSync(bench.entryPath(HOME_ENTRY), bench.entryPath(becomes)),
});

const publicPath = (bench: RecordBench): string => {
  const { record } = fieldsOf(bench, MODEL_MONEYLINE).asked as { record: string };
  return join(bench.answersFolder, 'public', `${MODEL}.${GAME}.${record}.json`);
};

/** Has the model's moneyline entry name a record of that market alone, which says how the read after its answer ended. */
const fromRecordThat = (end: Again['end']) => (bench: RecordBench): void => {
  const old = JSON.parse(readFileSync(publicPath(bench), 'utf8')) as { answer: { said: { picks: Fields } }; markets: { market: string }[]; tries: Fields[] };
  const { answer, markets, tries, ...rest } = old;
  const recordOf = (own: Again['end']): Buffer =>
    Buffer.from(
      canonicalize({
        ...rest,
        version: PUBLIC_RECORD,
        after: null,
        answer: { ...answer, said: { ...answer.said, picks: { moneyline: answer.said.picks['moneyline'] } } },
        markets: markets.filter(({ market }) => market === 'moneyline'),
        tries: tries.map((each) => ({ ...each, searched: [], again: { end: own, why: null, late: false, read: null } })),
      }),
    );
  const record = recordOf(end);
  const sha256 = sha256Hex(record);
  writeFileSync(join(bench.answersFolder, 'public', publicName(MODEL, GAME, sha256)), record);
  const entry = JSON.parse(entryOf(readPublicRecord(recordOf(STOOD)), 'moneyline')) as { asked: Fields };
  writeFileSync(bench.entryPath(MODEL_MONEYLINE), canonicalize({ ...entry, asked: { ...entry.asked, record: sha256 } }));
};

/** A text of so many bytes whose end is of characters of two bytes each. */
const textOfBytes = (text: string, bytes: number): string => {
  const more = bytes - Buffer.byteLength(text);
  return `${text}${' '.repeat(more % 2)}${'\u00e4'.repeat(Math.floor(more / 2))}`;
};

const BAD: Record<string, Bad> = {
  'its name says another game': renamed('baseline-home.779.moneyline', 'ANOTHER_PICK'),
  'its name says another market': renamed(`baseline-home.${GAME}.total`, 'ANOTHER_PICK'),
  'its name says another entrant': renamed(`baseline-away.${GAME}.moneyline`, 'ANOTHER_AUTHOR'),
  'its name has a zero before the number': renamed(`baseline-home.0${GAME}.moneyline`, 'ENTRY_NAME'),
  'its name has a number that JSON does not hold': renamed('baseline-home.9007199254740993.moneyline', 'ENTRY_NAME'),
  'its name has the first whole number that is not safe': renamed(`baseline-home.${Number.MAX_SAFE_INTEGER + 1}.moneyline`, 'ENTRY_NAME'),
  'its name has a market that is none': renamed(`baseline-home.${GAME}.props`, 'ENTRY_NAME'),
  'its name has one part more': renamed(`baseline-home.${GAME}.moneyline.2`, 'ENTRY_NAME'),
  'its name has two hyphens': renamed(`baseline--home.${GAME}.moneyline`, 'ENTRY_NAME'),
  'it is a folder': {
    fault: 'ENTRY_FILE',
    does: (bench) => {
      unlinkSync(bench.entryPath(HOME_ENTRY));
      mkdirSync(bench.entryPath(HOME_ENTRY));
    },
  },
  'it is empty': { fault: 'ENTRY_SIZE', does: withText(() => '') },
  'it is one byte too long': { fault: 'ENTRY_SIZE', does: withText((text) => text.padEnd(MOST_BYTES + 1)) },
  'it is one byte too long, in fewer characters than the most bytes': { fault: 'ENTRY_SIZE', does: withText((text) => textOfBytes(text, MOST_BYTES + 1)) },
  'it has the most bytes and is no JSON': { fault: 'ENTRY_TEXT', does: withText((text) => textOfBytes(text, MOST_BYTES)) },
  'it is cut off': { fault: 'ENTRY_TEXT', does: withText((text) => text.slice(0, -1)) },
  'it is a list': { fault: 'ENTRY_TEXT', does: withText((text) => `[${text}]`) },
  'it is not UTF-8': { fault: 'ENTRY_TEXT', does: withText((text) => Buffer.from(text.replace('Dallas', 'D\u00e4llas'), 'latin1')) },
  'it has a byte-order mark': { fault: 'ENTRY_TEXT', does: withText((text) => `\ufeff${text}`) },
  'it has a line end after the last byte': { fault: 'ENTRY_FORM', does: withText((text) => `${text}\n`) },
  'its fields are in another order': { fault: 'ENTRY_FORM', does: withText((text) => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text) as Fields).reverse()))) },
  'one of its names is there twice': { fault: 'ENTRY_FORM', does: withText((text) => text.replace('{', '{"author":"a",')) },
  'it has a field more': { fault: 'ENTRY_FORM', does: withFields({ words: null }) },
  'it lacks a field': { fault: 'ENTRY_FORM', does: withFields({ price: undefined }) },
  'it has two units': { fault: 'ENTRY_FORM', does: withFields({ units: 2 }) },
  "a rule's entry has a person's format": {
    fault: 'FORMAT_OF_ANOTHER_KIND',
    does: withFields({ format: 'ospex.person-pick.v1', rule: undefined, rules: undefined, words: null }),
  },
  "a model's entry has a person's format": {
    of: MODEL_TOTAL,
    fault: 'FORMAT_OF_ANOTHER_KIND',
    does: (bench) => {
      const { author, game, line, market, price, read, side } = fieldsOf(bench, MODEL_TOTAL);
      writeFileSync(bench.entryPath(MODEL_TOTAL), canonicalize({ author, format: 'ospex.person-pick.v1', game, line, market, price, read, side, units: 5, words: null }));
    },
  },
  'its author is another entrant of the list': { fault: 'ANOTHER_AUTHOR', does: withFields({ author: RULE_ADDRESSES['baseline-away'] }) },
  'its author is nobody of the list': { fault: 'ANOTHER_AUTHOR', does: withFields({ author: `0x${'e'.repeat(40)}` }) },
  "the entrant's row counts from the block after its read": { fault: 'ENTRANT_NOT_LISTED', does: withRow({ first: BLOCK_OF_THE_READ + 1 }) },
  "the entrant's row ended with the block before its read": { fault: 'ENTRANT_NOT_LISTED', does: withRow({ last: BLOCK_OF_THE_READ - 1 }) },
  'it has the other side': { fault: 'NOT_WHAT_THE_RULE_TAKES', does: withFields({ side: 'away' }) },
  'it has the side that the rule takes at another number': {
    of: FAVORITE_ENTRY,
    fault: 'NOT_WHAT_THE_RULE_TAKES',
    does: withFields({ price: { away: 106, home: -122 } }, FAVORITE_ENTRY),
  },
  'it names another rule': { fault: 'NOT_WHAT_THE_RULE_TAKES', does: withFields({ rule: 'baseline-underdog' }) },
  'it names another version of the rules': { fault: 'NOT_WHAT_THE_RULE_TAKES', does: withFields({ rules: 'baseline-rules-v2' }) },
  'it is of a league that the rules do not cover': {
    fault: 'NOT_WHAT_THE_RULE_TAKES',
    does: withFields({ game: { away: 'Dallas Stars', home: 'Montreal Canadiens', id: Number(GAME), league: 'ncaab' } }),
  },
  'its public record is not there': {
    of: MODEL_MONEYLINE,
    fault: 'NO_PUBLIC_RECORD',
    does: withFields({ asked: { prompt: 'a'.repeat(64), record: 'b'.repeat(64) } }, MODEL_MONEYLINE),
  },
  "the file that it names has another record's bytes": {
    of: MODEL_MONEYLINE,
    fault: 'NO_PUBLIC_RECORD',
    does: (bench) => {
      const other = 'c'.repeat(64);
      writeFileSync(publicPath(bench).replace(/[0-9a-f]{64}/, other), readFileSync(publicPath(bench)));
      const { asked } = fieldsOf(bench, MODEL_MONEYLINE);
      withFields({ asked: { ...(asked as object), record: other } }, MODEL_MONEYLINE)(bench);
    },
  },
  'its public record says that its number did not stand': { of: MODEL_MONEYLINE, fault: 'NOT_FROM_ITS_RECORD', does: fromRecordThat('moved') },
  'it has another side than its public record': { of: MODEL_MONEYLINE, fault: 'NOT_FROM_ITS_RECORD', does: withFields({ side: 'away' }, MODEL_MONEYLINE) },
  'it has other words than its public record': { of: MODEL_TOTAL, fault: 'NOT_FROM_ITS_RECORD', does: withFields({ reasons: 'Other words.' }, MODEL_TOTAL) },
};

/** Puts the entry, its public record and the list of entrants back as they were before a case changed them. */
function undoLater(bench: RecordBench, of: string, becomes: string): () => void {
  const text = readFileSync(bench.entryPath(of), 'utf8');
  return () => {
    rmSync(bench.entryPath(becomes), { recursive: true, force: true });
    writeFileSync(bench.entryPath(of), text);
    bench.bench.lists(ROWS);
  };
}

for (const [what, { fault, does, of = HOME_ENTRY, becomes = of }] of Object.entries(BAD)) {
  test(`never a signature for an entry that fails a check, and never another entry held back by it: ${what}`, () =>
    RecordBench.use(NAMES, async (bench) => {
      const undo = undoLater(bench, of, becomes);
      const good = NAMES.filter((name) => name !== of);
      does(bench);

      const end = await bench.pass();
      const called = fault === 'ENTRY_NAME' ? sha256Hex(`${becomes}.entry`) : becomes;
      assert.deepEqual(gistOf(end, called), [['refused', fault]]);
      assert.equal(end.out.find(({ entry }) => entry === called)?.says, ENTRY_FAULTS[fault]);
      for (const name of good) assert.deepEqual(gistOf(end, name), [['signed', null], ['recorded', null]], name);
      assert.deepEqual([end.code, end.err], [0, []]);
      assert.deepEqual([bench.signedFor().sort(), bench.sentOnes().map((names) => names.sort())], [[...good].sort(), [[...good].sort()]]);
      assert.equal(existsSync(bench.signedPath(becomes)), false);

      const runs = bench.calls().length;
      assert.deepEqual(await bench.pass(), { code: 0, out: [], err: [] });
      assert.equal(bench.calls().length, runs);

      undo();
      assert.deepEqual(gistOf(await bench.pass(), of), [['signed', null], ['recorded', null]]);
      assert.equal(bench.signedFor().at(-1), of);
    }));
}

test('the reasons: each one of the check has a case here, but for the ones that need file modes, a secret, or a list that cannot be used', () => {
  const elsewhere = ['OTHERS_WRITE_HOME', 'OTHERS_WRITE_ANSWERS', 'OTHERS_WRITE_ENTRY', 'ENTRY_HOLDS_SECRET', 'ENTRANTS_LIST'];
  assert.deepEqual([...new Set(Object.values(BAD).map(({ fault }) => fault)), ...elsewhere].sort(), Object.keys(ENTRY_FAULTS).sort());
});

const SECRETS: Record<string, (value: string) => string> = {
  'as it is': (value) => value,
  'under the escapes of JSON': (value) => [...value].map((letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''),
};
for (const [how, written] of Object.entries(SECRETS)) {
  test(`never a signature for an entry that holds the node's address, ${how}, and never one for it later`, () =>
    RecordBench.use(NAMES, async (bench) => {
      bench.bench.environment = ENDPOINTS;
      const undo = undoLater(bench, MODEL_TOTAL, MODEL_TOTAL);
      bench.change(MODEL_TOTAL, '"reasons":"Made up for a test."', `"reasons":"${written(ENDPOINTS.POLYGON_RPC_URL)}"`);
      const end = await bench.pass();
      assert.deepEqual(gistOf(end, MODEL_TOTAL), [['refused', 'ENTRY_HOLDS_SECRET']]);
      assert.equal(gist(end).filter(([, event]) => event === 'recorded').length, NAMES.length - 1);
      undo();
      assert.deepEqual(await bench.pass(), { code: 0, out: [], err: [] });
      assert.equal(bench.signedFor().includes(MODEL_TOTAL), false);
    }));
}

test('a list of entrants that cannot be used: no entry is signed, each one says why once, and the next pass with a good list signs them', () =>
  RecordBench.use([HOME_ENTRY, MODEL_TOTAL], async (bench) => {
    bench.bench.lists([...ROWS, ...ROWS]);
    const end = await bench.pass();
    assert.deepEqual(gist(end), [HOME_ENTRY, MODEL_TOTAL].map((name) => [name, 'refused', 'ENTRANTS_LIST']));
    assert.match(end.out[0]?.says ?? '', /^The list of entrants cannot be used \(two rows of one entrant/);
    assert.deepEqual([(await bench.pass()).out, bench.calls()], [[], []]);
    bench.bench.lists(ROWS);
    assert.equal(gist(await bench.pass()).filter(([, event]) => event === 'recorded').length, 2);
  }));

test("a person's entry is signed by that person's account, whatever its side, and one under a name that is not in the list is not", () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.bench.lists(EVERY_ROW);
    const text = readFileSync(join(EXAMPLES, 'person-with-words.entry'));
    writeFileSync(bench.entryPath(`${PERSON}.782.spread`), text);
    writeFileSync(bench.entryPath('nobody.782.spread'), text);
    const end = await bench.pass();
    assert.deepEqual(gistOf(end, `${PERSON}.782.spread`), [['signed', null], ['recorded', null]]);
    assert.deepEqual(gistOf(end, 'nobody.782.spread'), [['refused', 'ENTRANT_NOT_LISTED']]);
    assert.deepEqual(bench.calls().map(({ argv }) => argv[1]), ['ospex-baseline-home', `ospex-${PERSON}`, 'entry-sender']);
  }));

test("never a signature for an entry of a person in the format of another kind, and the control: the same pick in a person's format has one", () =>
  RecordBench.use([HOME_ENTRY], async (bench) => {
    bench.bench.lists(EVERY_ROW);
    const name = `${PERSON}.782.spread`;
    const text = readFileSync(join(EXAMPLES, 'person-with-words.entry'), 'utf8');
    const { words, ...pick } = JSON.parse(text) as Fields;
    const others: Record<string, Fields> = {
      'ospex.rule-pick.v1': { ...pick, format: 'ospex.rule-pick.v1', rule: 'baseline-away', rules: 'baseline-rules-v1', units: 1 },
      'ospex.model-pick.v1': { ...pick, format: 'ospex.model-pick.v1', reasons: words, units: 1 },
    };
    for (const [format, entry] of Object.entries(others)) {
      writeFileSync(bench.entryPath(name), canonicalize(entry));
      await bench.pass();
      assert.deepEqual([bench.note(name).events.map(({ reason }) => reason), bench.signed(name)], [['FORMAT_OF_ANOTHER_KIND'], null], format);
    }
    writeFileSync(bench.entryPath(name), text);
    assert.deepEqual(gistOf(await bench.pass(), name), [['signed', null], ['recorded', null]]);
  }));

test('an entry of the most bytes, in fewer characters than that, is signed', () => {
  const names = ['moneyline', 'total'].map((market) => `${MODEL}.781.${market}`);
  return RecordBench.use(names, async (bench) => {
    for (const text of Object.values(bench.entries())) assert.deepEqual([Buffer.byteLength(text), text.length < MOST_BYTES], [MOST_BYTES, true]);
    const end = await bench.pass();
    for (const name of names) assert.deepEqual(gistOf(end, name), [['signed', null], ['recorded', null]], name);
  });
});

test('an entry whose public record says that its number stood is signed', () =>
  RecordBench.use(MODEL_ENTRIES, async (bench) => {
    fromRecordThat(STOOD)(bench);
    assert.deepEqual(gistOf(await bench.pass(), MODEL_MONEYLINE), [['signed', null], ['recorded', null]]);
  }));

const GROUP_WRITES = 0o620;
const OTHERS_WRITE = 0o602;
const OWNER_WRITES = 0o644;
const FOLDER_OF_OWNER = 0o755;

for (const mode of [GROUP_WRITES, OTHERS_WRITE]) {
  test(`never a signature for an entry whose file others can write: mode ${mode.toString(8)}`, linuxOnly, () =>
    RecordBench.use(NAMES, async (bench) => {
      chmodSync(bench.entryPath(HOME_ENTRY), mode);
      const end = await bench.pass();
      assert.deepEqual(gistOf(end, HOME_ENTRY), [['refused', 'OTHERS_WRITE_ENTRY']]);
      assert.equal(gist(end).filter(([, event]) => event === 'recorded').length, NAMES.length - 1);
      chmodSync(bench.entryPath(HOME_ENTRY), OWNER_WRITES);
      assert.deepEqual(gistOf(await bench.pass(), HOME_ENTRY), [['signed', null], ['recorded', null]]);
    }));
}

for (const [fault, folderOf] of [
  ['OTHERS_WRITE_HOME', (bench: RecordBench) => bench.bench.home],
  ['OTHERS_WRITE_ANSWERS', (bench: RecordBench) => bench.answersFolder],
] as const) {
  for (const mode of [0o775, 0o757]) {
    test(`never a signature while others can write a folder of the entries: ${fault}, mode ${mode.toString(8)}`, linuxOnly, () =>
      RecordBench.use([HOME_ENTRY, OVER_ENTRY], async (bench) => {
        chmodSync(folderOf(bench), mode);
        assert.deepEqual(gist(await bench.pass()), [HOME_ENTRY, OVER_ENTRY].map((name) => [name, 'refused', fault]));
        assert.deepEqual(bench.calls(), []);
        chmodSync(folderOf(bench), FOLDER_OF_OWNER);
        assert.equal(gist(await bench.pass()).filter(([, event]) => event === 'recorded').length, 2);
      }));
  }
}

const GROUP_MAY_WRITE = 0o002;

for (const argv of [['--game', GAME], ['--every-open-game']]) {
  test(`an entry is signed where the rules' own command made its folder under a umask that lets the group write: ${argv.join(' ')}`, linuxOnly, () =>
    RecordBench.use([HOME_ENTRY], async (bench) => {
      rmSync(bench.answersFolder, { recursive: true });
      const before = process.umask(GROUP_MAY_WRITE);
      try {
        assert.equal((await bench.bench.run(argv)).code, 0);
        assert.deepEqual(gistOf(await bench.pass(), HOME_ENTRY), [['signed', null], ['recorded', null]]);
      } finally {
        process.umask(before);
      }
    }));
}

test('never a signature for a name that leads to a file elsewhere', linuxOnly, () =>
  RecordBench.use([HOME_ENTRY, OVER_ENTRY], async (bench) => {
    const elsewhere = join(bench.bench.root, 'elsewhere');
    renameSync(bench.entryPath(HOME_ENTRY), elsewhere);
    symlinkSync(elsewhere, bench.entryPath(HOME_ENTRY));
    const end = await bench.pass();
    assert.deepEqual([gistOf(end, HOME_ENTRY), gistOf(end, OVER_ENTRY)], [[['refused', 'ENTRY_FILE']], [['signed', null], ['recorded', null]]]);
  }));

test("the name of an entry's file: the pick that it says, and none for another form", () => {
  assert.deepEqual(pickOfFile(`${HOME_ENTRY}.entry`), { entrant: 'baseline-home', game: GAME, market: 'moneyline' });
  assert.deepEqual(pickOfFile(`${'a'.repeat(64)}.9007199254740991.spread.entry`)?.game, '9007199254740991');
  for (const file of [HOME_ENTRY, `${HOME_ENTRY}.signed`, `${HOME_ENTRY}.entry `, `../${HOME_ENTRY}.entry`, `${'a'.repeat(65)}.1.total.entry`, '.1.total.entry', '.entry', '']) {
    assert.equal(pickOfFile(file), null, file);
  }
});
