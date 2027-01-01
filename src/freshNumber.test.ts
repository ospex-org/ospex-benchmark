import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonicalize, sha256Hex } from './canonical.js';
import { PUBLIC_RECORD, publicName, readPublicRecord } from './publicRecord.js';
import { argvOf, filesUnder, keep, marketsAsked, OLD_ASKS, PISTONS, PISTONS_ANSWER, provider, publicIn, scored, SEARCH, SPREAD_PICK, startBy, type Sent } from './testFixtures/askBench.js';
import {
  Bench,
  boardFetchedAt,
  CAPTURED_AT_MS,
  changed,
  changeNumbers,
  fetchedAt,
  gameOf,
  HOUR,
  MINUTE,
  numbersOf,
  page,
  PERSON,
  SECOND,
} from './testFixtures/picksBench.js';
import { runWriteEntry } from './writeEntryMain.js';

const CANADIENS = '778';
const EVERY = ['--every-open-game'];
const DAY = 24 * HOUR;
const MOST_AGE = 186 * SECOND;
const TOO_LONG_AGO = 'was last taken more than 186 seconds ago';
const OLD = `the market's number ${TOO_LONG_AGO}`;

/** What a producer said in one run, and what it sent to a model. */
interface Run {
  said: string[];
  sent: Sent[];
}

/** What one kind of producer writes on a game of the captured board, and how it says that a market has no pick. */
interface Producer {
  run: (bench: Bench) => Promise<Run>;
  /** The entries that it writes when every number is fresh, by the market. */
  writes: Record<string, string[]>;
  leavesOut: (market: string, why: string) => string;
  /** What it says of a number that is too old, by its age in seconds. */
  old: (seconds: number) => string;
}

/** One run of `write-entry` in this process, for one unit of the first side on its list, with something done before the last word. */
async function write(bench: Bench, beforeTheWord = (): void => undefined): Promise<Run> {
  const said: string[] = [];
  const typed = ['1', '1', '', 'write'];
  const nextLine = (): Promise<string | null> => {
    if (typed.length === 1) beforeTheWord();
    return Promise.resolve(typed.shift() ?? null);
  };
  await bench.within(() => runWriteEntry(['--game', PISTONS], { say: (line) => said.push(line), ask: nextLine, clock: () => bench.clock(), entrants: bench.entrants }));
  return { said, sent: [] };
}

/** One run that asks a model whose answer has a pick for each market that it was asked: of `ask` with the flags that are given, and with none one that is no trial. */
async function askModel(bench: Bench, ...extra: string[]): Promise<Run> {
  const { call, sent } = provider(PISTONS_ANSWER);
  const { err } = await startBy(extra)(bench, argvOf(PISTONS, SEARCH, ...extra), { ...scored(bench), clock: () => bench.clock(), call });
  return { said: err, sent };
}

const PRODUCERS: Record<string, Producer> = {
  'a rule': {
    run: async (bench) => ({ said: (await bench.run(['--game', PISTONS])).err, sent: [] }),
    writes: {
      spread: ['away', 'favorite', 'home', 'underdog'].map((rule) => `baseline-${rule}.${PISTONS}.spread.entry`),
      total: ['over', 'under'].map((rule) => `baseline-${rule}.${PISTONS}.total.entry`),
    },
    leavesOut: (market, why) => `game "${PISTONS}", ${market}: ${why}`,
    old: () => OLD,
  },
  'a model': {
    run: askModel,
    writes: { spread: [`${SEARCH}.${PISTONS}.spread.entry`], total: [`${SEARCH}.${PISTONS}.total.entry`] },
    leavesOut: (market, why) => `The ${market} is not asked: ${why}.`,
    old: () => OLD,
  },
  'a person': {
    run: (bench) => write(bench),
    writes: { moneyline: [`${PERSON}.${PISTONS}.moneyline.entry`] },
    leavesOut: (market, why) => `The ${market} is left out: ${why}.`,
    old: (seconds) =>
      `its number was last taken ${seconds} seconds ago, and a pick needs one that is at most 186 seconds old. The next one comes within about a minute: run this command again then`,
  },
};

const MARKETS = ['moneyline', 'spread', 'total'];

const change = (bench: Bench, markets: readonly string[], fields: Record<string, unknown>): void => changeNumbers(bench, PISTONS, markets, fields);

/** How old an entry says that its number was when the board was read, in seconds. */
const ageIn = (text: string): number => {
  const { read } = JSON.parse(text) as { read: { time: number; taken: number } };
  return read.time - read.taken;
};

/** Every file that a run leaves under a bench's home, with its text. */
const leftBy = (bench: Bench): Record<string, string> => Object.fromEntries(filesUnder(bench).map((path) => [path, readFileSync(join(bench.home, path), 'utf8')]));

/** This machine's clock against the time of the read's block, and the most that an entry can then say of its number's age. */
const CLOCKS: Record<string, { ahead: number; mostSaid: number }> = {
  'a clock at the time of the block': { ahead: 0, mostSaid: 186 },
  'a clock a minute after the block': { ahead: MINUTE, mostSaid: 126 },
  'a clock ten minutes behind the block': { ahead: -10 * MINUTE, mostSaid: 186 },
};

for (const [who, { run, writes, leavesOut, old }] of Object.entries(PRODUCERS)) {
  const everyFile = Object.values(writes).flat().sort();

  for (const [name, { ahead, mostSaid }] of Object.entries(CLOCKS)) {
    const now = CAPTURED_AT_MS + Math.max(ahead, 0);

    test(`never an entry of ${who} on a number that was taken more than 186 seconds ago, and no model called on one: ${name}`, async () => {
      for (const [age, seconds] of [[MOST_AGE + 1, 187], [MOST_AGE + SECOND, 187], [270 * SECOND, 270], [DAY, 86_400]] as const) {
        await Bench.use(async (bench) => {
          bench.clock = () => CAPTURED_AT_MS + ahead;
          bench.board = boardFetchedAt(now - age);
          const { said, sent } = await run(bench);
          assert.deepEqual([leftBy(bench), sent], [{}, []], String(age));
          for (const market of Object.keys(writes)) assert.ok(said.includes(leavesOut(market, old(seconds))), `${age}: ${said.join('\n')}`);
        });
      }
    });

    test(`a number of at most 186 seconds has its entry of ${who}, whose own two times say no more than that: ${name}`, async () => {
      for (const [age, says] of [[MOST_AGE, mostSaid], [MOST_AGE - 1, mostSaid], [MOST_AGE - 999, mostSaid], [MOST_AGE - SECOND, mostSaid - 1]] as const) {
        await Bench.use(async (bench) => {
          bench.clock = () => CAPTURED_AT_MS + ahead;
          bench.board = boardFetchedAt(now - age);
          await run(bench);
          assert.deepEqual(Object.keys(bench.entries()), everyFile, String(age));
          for (const text of Object.values(bench.entries())) assert.equal(ageIn(text), says, `${age}: ${text}`);
        });
      }
    });
  }

  test(`a fresh market is not held back by an old one of the same game, whichever of them it is: ${who}`, async () => {
    for (const market of MARKETS) {
      await Bench.use(async (bench) => {
        change(bench, [market], fetchedAt(CAPTURED_AT_MS - 270 * SECOND));
        const { said, sent } = await run(bench);
        const asked = Object.keys(writes).filter((each) => each !== market);
        if (who !== 'a person') assert.deepEqual(Object.keys(bench.entries()), asked.flatMap((each) => writes[each] ?? []).sort(), market);
        else assert.deepEqual(Object.keys(bench.entries()), [`${PERSON}.${PISTONS}.${market === 'moneyline' ? 'spread' : 'moneyline'}.entry`], market);
        assert.deepEqual(sent.map(marketsAsked), who === 'a model' ? asked.map((each) => [each]) : []);
        const left = said.filter((line) => line.includes('186 seconds'));
        assert.deepEqual(left, market in writes || who === 'a person' ? [leavesOut(market, old(270))] : [], market);
      });
    }
  });

  test(`it is the fetch of a number that counts, and not its last change: ${who}`, () =>
    Bench.use(async (bench) => {
      const changedAt = (ms: number) => ({ changedAt: new Date(ms).toISOString() });
      change(bench, MARKETS, { ...fetchedAt(CAPTURED_AT_MS - 270 * SECOND), ...changedAt(CAPTURED_AT_MS) });
      await run(bench);
      assert.deepEqual(bench.entries(), {});
      change(bench, MARKETS, { ...fetchedAt(CAPTURED_AT_MS), ...changedAt(CAPTURED_AT_MS - DAY) });
      await run(bench);
      assert.deepEqual(Object.keys(bench.entries()), everyFile);
    }));

  test(`a wait leaves nothing behind: the next pass of ${who} makes the files that it makes where nothing waited`, async () => {
    let made: Record<string, string> = {};
    await Bench.use(async (bench) => {
      await run(bench);
      made = leftBy(bench);
    });
    assert.ok(Object.keys(made).length >= everyFile.length);
    await Bench.use(async (bench) => {
      const { board } = bench;
      bench.board = boardFetchedAt(CAPTURED_AT_MS - 270 * SECOND);
      await run(bench);
      assert.deepEqual(leftBy(bench), {});
      bench.board = board;
      await run(bench);
      assert.deepEqual(leftBy(bench), made);
    });
  });

  test(`the board's own reason is said for a market that it serves with no number and a reason: ${who}`, () =>
    Bench.use(async (bench) => {
      const [market = ''] = Object.keys(writes);
      const none = { homeLine: null, awayLine: null, homeOddsAmerican: null, awayOddsAmerican: null };
      const blend = { awayFairProbability: null, homeFairProbability: null, awayMarketProbability: null, homeMarketProbability: null, sourcesAtLine: 2, sourcesCounted: 0 };
      for (const noNumberReason of ['last read too old', 'too few at one line']) {
        change(bench, [market], { ...none, ...fetchedAt(CAPTURED_AT_MS - 270 * SECOND), blend: { ...blend, noNumberReason } });
        const { said } = await run(bench);
        assert.ok(said.includes(leavesOut(market, `the market has no number (${noNumberReason})`)), said.join('\n'));
        assert.equal(Object.keys(bench.entries()).some((name) => name.includes(`.${market}.`)), false);
      }
    }));
}

test('a number that the board serves with a blend and no reason against it is a number like any other', () =>
  Bench.use(async (bench) => {
    change(bench, MARKETS, { blend: { sourcesAtLine: 5, sourcesCounted: 3, noNumberReason: null } });
    assert.deepEqual([(await bench.run(['--game', PISTONS])).err, Object.keys(bench.entries()).length], [[], 6]);
  }));

test('never a model called on an old number in a trial, and what --show prints leaves the market out too', () =>
  Bench.use(async (bench) => {
    bench.board = boardFetchedAt(CAPTURED_AT_MS - MOST_AGE - 1);
    for (const extra of ['--trial', '--show']) {
      const { said, sent } = await askModel(bench, extra);
      assert.deepEqual([said.at(-1), sent, leftBy(bench)], [`No market of game ${PISTONS} is left to ask.`, [], {}], extra);
    }
  }));

test('a fresh market is not held back by an old one of the same game in a trial either, whichever of them it is', async () => {
  for (const [old, asked] of [['spread', 'total'], ['total', 'spread']] as const) {
    await Bench.use(async (bench) => {
      change(bench, [old], fetchedAt(CAPTURED_AT_MS - 270 * SECOND));
      const { said, sent } = await askModel(bench, '--trial');
      assert.deepEqual([said, sent.map(marketsAsked), publicIn(bench, 'trials').length], [[`The ${old} is not asked: ${OLD}.`], [[asked]], 1]);
    });
  }
});

test('never a first call on a number that got too old after the board was read', () =>
  Bench.use(async (bench) => {
    let looks = 0;
    bench.clock = () => CAPTURED_AT_MS + (bench.requests.length > 0 && (looks += 1) > 1 ? 1 : 0);
    bench.board = boardFetchedAt(CAPTURED_AT_MS - MOST_AGE);
    const { said, sent } = await askModel(bench);
    const leftOut = ['spread', 'total'].map((market) => `The ${market} is not asked: ${OLD}.`);
    assert.deepEqual([said, sent, leftBy(bench)], [leftOut, [], {}]);
  }));

/** An answer that the check refuses for each market, so that a second call is due. */
const REFUSED = { ...PISTONS_ANSWER, picks: { spread: { ...SPREAD_PICK, news: 6 }, total: { ...SPREAD_PICK, news: 6 } } };
const NO_PRICE = { awayOddsAmerican: null, overOddsAmerican: null };

for (const [name, { ahead }] of Object.entries(CLOCKS)) {
  test(`never a second call on a number that got too old while the model answered, and the first try is kept: ${name}`, async () => {
    const taken = 100 * SECOND;
    for (const [market, over] of [['spread', 0], ['spread', 1], ['total', 1]] as const) {
      await Bench.use(async (bench) => {
        let now = CAPTURED_AT_MS + ahead;
        const read = CAPTURED_AT_MS + Math.max(ahead, 0);
        bench.board = boardFetchedAt(read);
        change(bench, [market], fetchedAt(read + taken - MOST_AGE - over));
        change(bench, MARKETS.filter((other) => other !== market), NO_PRICE);
        const { call, sent } = provider(REFUSED, PISTONS_ANSWER);
        const { code, err } = await keep(bench, argvOf(PISTONS), {
          ...scored(bench),
          clock: () => now,
          call: (...args) => call(...args).finally(() => (now += sent.length === 1 ? taken : 0)),
        });
        const [path = ''] = publicIn(bench);
        const { record } = readPublicRecord(readFileSync(join(bench.home, path)));
        assert.ok(record.version === PUBLIC_RECORD, record.version);
        const reads = record.tries.map(({ again: { end, why } }) => [end, why]);
        const entries = Object.keys(bench.entries()).length;
        const words = `There was no other try: For the ${market} ${OLD}.`;
        const said = err.filter((line) => line === words).length;
        assert.deepEqual([code, sent.length, reads, record.notAgain, entries, said], over === 0 ? [0, 2, [['stood', null], ['stood', null]], null, 1, 0] : [1, 1, [['not settled', 'too old']], null, 0, 1]);
      });
    }
  });
}

/** How many seconds after the time of its read a record says that its markets were asked, by this machine's clock. */
const ASKED_AFTER: Record<string, number> = { 'by both of its times': 0, 'by the clock, a minute after the read': 60, 'by the time of the read, ten minutes after the clock': -600 };

for (const [name, after] of Object.entries(ASKED_AFTER)) {
  test(`never an entry or a kept answer made after a stop on a number that was more than 186 seconds old when it was asked: ${name}`, () =>
    Bench.use(async (bench) => {
      await askModel(bench);
      const folder = join(bench.home, 'answers', 'public');
      const oldNames = readdirSync(OLD_ASKS).filter((each) => each.includes(`.${PISTONS}.`) && each.endsWith('.json'));
      const readAll = (from: string, names: string[]) => names.map((each) => readPublicRecord(readFileSync(join(from, each))).record);
      const forms = { 'one record of both markets': readAll(OLD_ASKS, oldNames), 'a record of each market': readAll(folder, readdirSync(folder)) };
      const both = ['spread', 'total'];
      const filesOf = (market: string): string[] => ['entry', 'json'].map((kind) => `answers/${SEARCH}.${PISTONS}.${market}.${kind}`);
      const made = (): string[] => filesUnder(bench).filter((file) => both.flatMap(filesOf).includes(file));

      const cases = Object.entries(forms).flatMap(([form, records]) => both.flatMap((old) => [0, 1].map((over) => ({ form, records, old, over }))));
      for (const { form, records, old, over } of cases) {
        const place = `${form}: ${old}, ${over} seconds over`;
        assert.deepEqual(records.flatMap(({ markets }) => markets.map(({ market }) => market)).sort(), both, place);
        rmSync(join(bench.home, 'answers'), { recursive: true });
        mkdirSync(folder, { recursive: true });
        const files = records.map((record) => {
          const at = record.read.time + after;
          const taken = Math.max(at, record.read.time) - MOST_AGE / SECOND - over;
          const text = canonicalize({ ...record, at, markets: record.markets.map((each) => (each.market === old ? { ...each, taken } : each)) });
          const file = join(folder, publicName(SEARCH, PISTONS, sha256Hex(text)));
          writeFileSync(file, text);
          return file;
        });

        bench.board = boardFetchedAt(CAPTURED_AT_MS - MOST_AGE - 1);
        const waits = await askModel(bench);
        const kept = made();
        assert.deepEqual([waits.sent, kept], [[], both.filter((market) => over === 0 || market !== old).flatMap(filesOf)], place);
        assert.ok(Object.values(bench.entries()).every((entry) => ageIn(entry) <= MOST_AGE / SECOND), place);

        const texts = [...files, ...kept.map((each) => join(bench.home, each))].map((each) => [each, readFileSync(each, 'utf8')] as const);
        bench.board = boardFetchedAt(CAPTURED_AT_MS);
        const next = await askModel(bench);
        assert.deepEqual([next.sent, made()], [[], kept], place);
        for (const [each, before] of texts) assert.equal(readFileSync(each, 'utf8'), before, `${place}: ${each}`);
      }
    }));
}

test('a person whose number gets too old before the word is told how old it is and when to come back, and nothing is written', () =>
  Bench.use(async (bench) => {
    const { said } = await write(bench, () => change(bench, ['moneyline'], fetchedAt(CAPTURED_AT_MS - 270 * SECOND)));
    const why = PRODUCERS['a person']?.old(270) ?? '';
    assert.deepEqual([said.at(-1), bench.answerFiles()], [`The moneyline gets no entry now: ${why}. Nothing was written.`, []]);
  }));

/** Changes that leave the total of a game with no pick for as long as they last. */
const NO_PICK: Record<string, Record<string, unknown>> = {
  'a number that is old, and older in each pass': fetchedAt(CAPTURED_AT_MS - 187 * SECOND),
  'no number': { overOddsAmerican: null },
};
for (const [name, fields] of Object.entries(NO_PICK)) {
  test(`every open game, once a minute: a market that waits has one line in the first pass and none in the next, and its entries once it is fresh: ${name}`, () =>
    Bench.use(async (bench) => {
      let now = CAPTURED_AT_MS;
      bench.clock = () => now;
      bench.board.nhl = [page(changed('nhl', (listing) => Object.assign(numbersOf(gameOf(listing, CANADIENS))['total'] ?? {}, fields)))];
      const lines: number[] = [];
      for (let pass = 0; pass < 3; pass += 1, now += MINUTE) {
        const { code, err } = await bench.run(EVERY);
        assert.equal(code, 0);
        assert.ok(err.every((line) => line.startsWith(`game "${CANADIENS}", total: `)), err.join('\n'));
        lines.push(err.length);
      }
      assert.deepEqual([lines, Object.keys(bench.entries()).filter((file) => file.includes(`.${CANADIENS}.total.`))], [[1, 0, 0], []]);
      bench.board = boardFetchedAt(now);
      const { out, err } = await bench.run(EVERY);
      assert.deepEqual([out.sort(), err], [[`baseline-over.${CANADIENS}.total.entry: over`, `baseline-under.${CANADIENS}.total.entry: under`], []]);
    }));
}
