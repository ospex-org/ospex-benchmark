import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, request as openHttp } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { EntrantRow } from './entrants.js';
import { callThrough, PROVIDER } from './modelCall.js';
import { shortEasternTime } from './slateDate.js';
import { CANADIENS, countFile, MODEL_ADDRESSES, PISTONS, PLAIN, readJson, SEARCH } from './testFixtures/askBench.js';
import { answerTo, FAULT, NO_NUMBER } from './testFixtures/askScene.js';
import { CAP, GOOD, LAB, mostAtOnce, OTHER_KEY, OTHER_LAB, PassScene, type Answer, type Asked, type Back } from './testFixtures/askPassScene.js';
import { Bench, ENDPOINTS, fetchedAt, HOUR, MINUTE, numbersOf, SECOND, TEST_AUTHOR } from './testFixtures/picksBench.js';
import { complaintsOf, startLine, withSystemd } from './testFixtures/units.js';

/** Captured games by how long after the first look of a case they start: 86, 116 and 206 minutes. */
const FIRST_GAME = '775';
const SECOND_GAME = '763';
const THIRD_GAME = '776';
/** Five games that start at one time. */
const AT_ONE_TIME = ['764', '765', '766', '767', '768'];

/** The reads of the board in one look at it: a page for each page of its two leagues. */
const READS_A_LOOK = 3;
/** All of them, with the three before. */
const EIGHT_GAMES = [FIRST_GAME, SECOND_GAME, THIRD_GAME, ...AT_ONE_TIME];
/** The markets of every game. */
const MARKETS = 2;
/** More seconds than a number may be old. */
const TOO_OLD = 187 * SECOND;
/** A cap in dollars under which no call has room. */
const NO_ROOM = 0.01;
/** What the board answers while it can show nothing. */
const NOT_SHOWN = { status: 500, body: {} };

const errorOf = (type: string): string => JSON.stringify({ type: 'error', error: { type, message: 'Made up for a test.' } });
const quickly = (gives: string | Back): Answer => ({ after: SECOND, gives });

const OVERLOADED = quickly({ status: 529, body: errorOf('overloaded_error') });
const NEVER_CONNECTED = quickly({ status: null, id: null, broken: 'connect ECONNREFUSED', isConnected: false });
const SILENT: Answer = { after: 10 * MINUTE, gives: { status: null, id: null, broken: 'nothing came for 10 minutes', isConnected: true } };
const refusedFor = (retryAfter?: string): Answer =>
  quickly({ status: 429, body: errorOf('rate_limit_error'), ...(retryAfter === undefined ? {} : { retryAfter }) });

const faulty = (market: string): Answer => ({ ...GOOD, gives: answerTo(PISTONS, [market], FAULT) });

const startsOf = (calls: readonly Asked[]): number[] => calls.map(({ startsAt }) => startsAt);
const gamesOf = (calls: readonly Asked[]): string[] => calls.map(({ game }) => game);
const marketOf = ({ entrant, game, market }: Asked): string => `${entrant}.${game}.${market}`;
const endOf = (asked: Asked | undefined): number => asked?.endsAt ?? assert.fail('a call that ended is not there');

/** The calls that began after the first failure of a lab and up to the first one that reached its model. */
function whileDown(calls: readonly Asked[], isReached: (asked: Asked) => boolean): Asked[] {
  const downAt = Math.min(...calls.filter((asked) => !isReached(asked)).map((asked) => endOf(asked)));
  const upAt = Math.min(...calls.filter((asked) => isReached(asked) && asked.startsAt >= downAt).map((asked) => endOf(asked)));
  return calls.filter(({ startsAt }) => startsAt >= downAt && startsAt < upAt);
}

test('a market is asked once for each entrant at the first look at its number, and gets its entry and one line', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    const firstLook = pass.now;
    await pass.minutes(1);
    assert.deepEqual(startsOf(pass.asked), Array(4).fill(firstLook));
    assert.deepEqual(pass.entries().sort(), [PLAIN, SEARCH].flatMap((entrant) => ['spread', 'total'].map((market) => `${entrant}.${PISTONS}.${market}`)));
    assert.equal(pass.lines.length, 4);
    assert.ok(pass.said(/./).includes(`game ${PISTONS}, total, ${SEARCH}: under, with its entry, after 1 call.`), pass.said(/./).join('\n'));
  }));

test('the pass is the only way to a kept answer: what it keeps has its entry, and the same ask through the command ask has none', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH] };
    pass.lists(PISTONS, CANADIENS);
    await pass.asksByHand(CANADIENS);
    assert.deepEqual([pass.scene.records('trials').length, pass.scene.records().length, pass.entries()], [2, 0, []]);
    await pass.minutes(1);
    assert.deepEqual(pass.entries().sort(), [`${SEARCH}.${PISTONS}.spread`, `${SEARCH}.${PISTONS}.total`, `${SEARCH}.${CANADIENS}.moneyline`, `${SEARCH}.${CANADIENS}.total`].sort());
  }));

test('a pass that finds nothing due reads the board once, writes no line and changes no file', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS, CANADIENS);
    await pass.minutes(2);
    const { requests } = pass.scene.bench;
    const before = { files: pass.files(), lines: pass.lines.length, calls: pass.asked.length, reads: requests.length };
    await pass.minutes(30);
    assert.deepEqual([pass.files(), pass.lines.length, pass.asked.length], [before.files, before.lines, before.calls]);
    assert.equal(requests.length - before.reads, 30 * READS_A_LOOK);
  }));

test('a game that is added is asked at the next look, and the games before it are not asked again', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    await pass.minutes(2);
    pass.lists(PISTONS, CANADIENS);
    const addedAt = pass.now;
    await pass.minutes(1);
    const added = pass.asked.filter(({ game }) => game === CANADIENS);
    assert.deepEqual([startsOf(added), pass.asked.length], [Array(4).fill(addedAt), 8]);
  }));

test('a market with no number holds back nothing of its game, and is asked at the first look after its number stands', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    const number = structuredClone(numbersOf(pass.scene.listed(PISTONS))['spread'] ?? assert.fail('no spread'));
    pass.scene.change(PISTONS, 'spread', NO_NUMBER);
    await pass.minutes(2);
    assert.deepEqual([pass.asked.map(({ market }) => market), pass.lines.length], [['total', 'total'], 2]);
    pass.scene.change(PISTONS, 'spread', { ...number, ...fetchedAt(pass.now) });
    const standsAt = pass.now;
    await pass.minutes(1);
    assert.deepEqual(pass.asked.slice(2).map(({ market, startsAt }) => [market, startsAt]), Array(2).fill(['spread', standsAt]));
  }));

/** Lets minutes pass while the first of two games is listed alone. */
async function alone(pass: PassScene, minutes: number): Promise<void> {
  pass.lists(PISTONS);
  await pass.minutes(minutes);
  pass.lists(PISTONS, CANADIENS);
}

/** What keeps the markets of a game from being due, each put on a board that lists it beside another game. */
const NOT_DUE: Record<string, (pass: PassScene) => void | Promise<void>> = {
  'its game has started': (pass) => pass.startsIn(PISTONS, -MINUTE),
  'its number is too old': (pass) => {
    for (const market of ['spread', 'total']) pass.scene.change(PISTONS, market, fetchedAt(pass.now - TOO_OLD));
  },
  'its number is not whole': (pass) => {
    for (const market of ['spread', 'total']) pass.scene.change(PISTONS, market, NO_NUMBER);
  },
  'it has its entry': (pass) => alone(pass, 1),
  'its two calls are used up': async (pass) => {
    for (const lab of [LAB, OTHER_LAB]) pass.does[lab] = ({ market }) => faulty(market);
    await alone(pass, 2);
    for (const lab of [LAB, OTHER_LAB]) pass.does[lab] = () => GOOD;
  },
  'another ask of its entrant and game runs': (pass) => {
    for (const entrant of [SEARCH, PLAIN]) pass.holds(entrant, PISTONS);
  },
};
for (const [name, comes] of Object.entries(NOT_DUE)) {
  test(`a market is not asked, costs no read of the board and has no line while ${name}, and the other game's markets are asked`, () =>
    PassScene.use(async (pass) => {
      pass.lists(PISTONS, CANADIENS);
      await comes(pass);
      const [calls, lines] = [pass.asked.length, pass.lines.length];
      const run = pass.start();
      await pass.passes(MINUTE);
      assert.deepEqual([run.code, gamesOf(pass.asked.slice(calls))], [0, Array(4).fill(CANADIENS)]);
      assert.deepEqual(pass.lines.slice(lines).map(({ text }) => text.startsWith(`game ${CANADIENS}, `)), Array(4).fill(true));
      await comes(pass);
      const { requests } = pass.scene.bench;
      const reads = requests.length;
      await pass.minutes(1);
      assert.equal(requests.length - reads, READS_A_LOOK);
    }));
}

test('a market that another ask held back is asked at the first look after that ask has ended', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    const letsGo = pass.holds(SEARCH, PISTONS);
    await pass.minutes(2);
    assert.deepEqual(pass.callsTo(LAB), []);
    letsGo();
    await pass.minutes(1);
    assert.equal(pass.callsTo(LAB).length, 2);
  }));

test('a start that is moved into the past ends the asks of its game, and one that is moved later again lets them go on', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS, CANADIENS);
    pass.startsIn(CANADIENS, -MINUTE);
    await pass.minutes(2);
    assert.deepEqual([...new Set(gamesOf(pass.asked))], [PISTONS]);
    pass.startsIn(CANADIENS, HOUR);
    await pass.minutes(1);
    assert.equal(gamesOf(pass.asked).filter((game) => game === CANADIENS).length, 4);
  }));

/** A start that moves while a call is out, and the game and time that it moves to. */
const MOVES: Record<string, [string, number]> = {
  'sooner goes before the games that it passes': [THIRD_GAME, 100 * MINUTE],
  'later goes after the games that it falls behind': [SECOND_GAME, 5 * HOUR],
};
for (const [name, [game, ms]] of Object.entries(MOVES)) {
  test(`with one call at once the soonest start goes first, and a game whose start is moved ${name}`, () =>
    PassScene.use(async (pass) => {
      pass.entrants = { [LAB]: [SEARCH] };
      pass.allows({ [LAB]: 1, [OTHER_LAB]: 1 });
      pass.does[LAB] = () => ({ after: 50 * SECOND });
      pass.lists(FIRST_GAME, SECOND_GAME, THIRD_GAME);
      pass.start();
      await pass.passes(20 * SECOND);
      pass.startsIn(game, ms);
      await pass.passes(10 * MINUTE);
      assert.deepEqual(gamesOf(pass.asked), [FIRST_GAME, THIRD_GAME, SECOND_GAME].flatMap((each) => [each, each]));
    }));
}

test('with one call at once the second call for a market goes after the first ones for a game that starts sooner', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH] };
    pass.allows({ [LAB]: 1, [OTHER_LAB]: 1 });
    pass.does[LAB] = ({ game, market }) => ({ ...(game === SECOND_GAME ? faulty(market) : GOOD), after: 70 * SECOND });
    pass.lists(SECOND_GAME);
    pass.start();
    await pass.passes(30 * SECOND);
    pass.lists(FIRST_GAME, SECOND_GAME);
    await pass.passes(10 * MINUTE);
    assert.deepEqual(pass.asked.slice(0, 4).map(({ game, number }) => [game, number]), [[SECOND_GAME, 1], [FIRST_GAME, 1], [FIRST_GAME, 1], [SECOND_GAME, 2]]);
  }));

test('the markets that are due go out beside each other: none waits for another of its game, another game or another entrant', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH, PLAIN] };
    pass.allows({ [LAB]: 8 });
    pass.lists(PISTONS, CANADIENS);
    const firstLook = pass.now;
    await pass.minutes(1);
    assert.deepEqual(startsOf(pass.asked), Array(8).fill(firstLook));
    assert.equal(pass.entries().length, 8);
  }));

test('a lab never has more calls out than its own number, and uses all of it while more are due', () =>
  PassScene.use(async (pass) => {
    pass.allows({ [LAB]: 3, [OTHER_LAB]: 1 });
    pass.lists(...EIGHT_GAMES);
    await pass.minutes(4);
    const each = MARKETS * EIGHT_GAMES.length;
    assert.deepEqual([LAB, OTHER_LAB].map((lab) => [pass.callsTo(lab).length, mostAtOnce(pass.callsTo(lab))]), [[each, 3], [each, 1]]);
  }));

test('no entrant of a lab is always first: of markets that start at one time, each entrant gets some first', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH, PLAIN] };
    pass.allows({ [LAB]: 1 });
    pass.lists(...AT_ONE_TIME);
    await pass.minutes(6);
    const firsts = new Map<string, string>();
    for (const { game, market, entrant } of pass.asked) if (!firsts.has(`${game}.${market}`)) firsts.set(`${game}.${market}`, entrant);
    assert.deepEqual([firsts.size, new Set(firsts.values())], [MARKETS * AT_ONE_TIME.length, new Set([SEARCH, PLAIN])]);
  }));

test('a lab that the file of the numbers does not name is not called, which is said once, and the other lab is', () =>
  PassScene.use(async (pass) => {
    pass.allows({ [OTHER_LAB]: 4 });
    pass.lists(PISTONS);
    await pass.minutes(3);
    assert.deepEqual([pass.callsTo(LAB).length, pass.callsTo(OTHER_LAB).length, pass.said(new RegExp(LAB)).length], [0, 2, 1]);
  }));

test('a call that never ends holds back no other: its run looks at the board each minute, asks what is added, and ends once the call has', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH, PLAIN] };
    pass.does[LAB] = (asked) => (marketOf(asked) === `${SEARCH}.${PISTONS}.total` ? null : GOOD);
    pass.lists(PISTONS, CANADIENS);
    await pass.minutes(4);
    await pass.passes(30 * SECOND);
    assert.deepEqual([pass.asked.length, pass.entries().length], [8, 7]);
    pass.lists(PISTONS, CANADIENS, THIRD_GAME);
    const addedAt = pass.now;
    await pass.minutes(1);
    const added = pass.asked.filter(({ game }) => game === THIRD_GAME);
    assert.deepEqual([added.length, added.every(({ startsAt }) => startsAt - addedAt < MINUTE), pass.started, pass.isRunning], [4, true, 1, true]);
    await pass.answers(pass.asked.find(({ endsAt }) => endsAt === null) ?? assert.fail('no call is out'));
    await pass.passes(MINUTE);
    assert.deepEqual([pass.entries().length, pass.asked.length, pass.isRunning], [12, 12, false]);
  }));

test('a run gives back the lock of an entrant and a game once neither market is at work, while another call is still out', () =>
  PassScene.use(async (pass) => {
    pass.does[LAB] = ({ game, market }) => (game === CANADIENS && market === 'total' ? null : GOOD);
    pass.lists(PISTONS, CANADIENS);
    await pass.minutes(2);
    assert.deepEqual(pass.locks, [`${SEARCH}.${CANADIENS}.lock`, 'pass.lock']);
  }));

test('a call that takes 40 minutes keeps its pick: no time of the pass ends it', () =>
  PassScene.use(async (pass) => {
    pass.does[LAB] = () => ({ after: 40 * MINUTE });
    pass.lists(PISTONS);
    await pass.minutes(42);
    assert.deepEqual([pass.callsTo(LAB).length, pass.entries().length], [2, 4]);
  }));

/** What can be wrong with one lab for the whole of a case. */
const TROUBLES: Record<string, Answer | null> = {
  'never ends a call': null,
  'is overloaded': OVERLOADED,
  'cannot be reached': NEVER_CONNECTED,
  'takes calls and says nothing': SILENT,
  'refuses for its rate and names a time': refusedFor('300'),
  'refuses for its rate and names no time': refusedFor(),
};
for (const [name, answer] of Object.entries(TROUBLES)) {
  test(`a lab that ${name} costs the other lab no call, no pick and no second`, async () => {
    const seen: unknown[] = [];
    for (const does of [GOOD, answer]) {
      await PassScene.use(async (pass) => {
        pass.does[LAB] = () => does;
        pass.lists(FIRST_GAME, SECOND_GAME, THIRD_GAME);
        await pass.minutes(12);
        const entries = pass.entries().filter((entry) => entry.startsWith(PLAIN));
        assert.equal(entries.length, MARKETS * 3);
        seen.push([entries, pass.callsTo(OTHER_LAB)]);
      });
    }
    assert.deepEqual(seen[1], seen[0]);
  });
}

test('a lab that is down for ten minutes gets one call at each look until one reaches the model, each on a market with two calls left, and then all that is due', () =>
  PassScene.use(async (pass) => {
    pass.lists(...EIGHT_GAMES);
    const firstLook = pass.now;
    const upAt = firstLook + 10 * MINUTE;
    pass.does[LAB] = ({ startsAt }) => (startsAt < upAt ? OVERLOADED : GOOD);
    await pass.minutes(30);
    const calls = pass.callsTo(LAB);
    const probes = whileDown(calls, ({ startsAt }) => startsAt >= upAt);
    assert.deepEqual(startsOf(probes), Array.from({ length: 10 }, (_, index) => firstLook + (index + 1) * MINUTE));
    assert.deepEqual([mostAtOnce(probes), probes.every(({ number }) => number === 1)], [1, true]);
    assert.deepEqual([pass.said(/does not answer/).length, pass.said(/answers again/).length], [1, 1]);
    assert.ok([...pass.said(/does not answer/), ...pass.said(/answers again/)].every((line) => line.startsWith(LAB)));
    assert.equal(pass.entries().length, 2 * MARKETS * EIGHT_GAMES.length);
  }));

test('a call that never ends to a lab that is down has no second one beside it, and the calls go on once it reaches the model', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS, CANADIENS, THIRD_GAME);
    const firstLook = pass.now;
    pass.does[LAB] = ({ startsAt }) => (startsAt === firstLook ? OVERLOADED : null);
    await pass.minutes(15);
    const out = pass.callsTo(LAB).filter(({ endsAt }) => endsAt === null);
    assert.deepEqual([pass.callsTo(LAB).length, out.length, pass.callsTo(OTHER_LAB).length], [5, 1, 6]);
    pass.does[LAB] = () => GOOD;
    await pass.answers(out[0] ?? assert.fail('no call is out'));
    await pass.minutes(3);
    assert.equal(pass.entries().length, 12);
  }));

test('a lab that takes calls and gives no answer at all is down too: one call at a time until one gets an answer', () =>
  PassScene.use(async (pass) => {
    pass.lists(FIRST_GAME, SECOND_GAME, THIRD_GAME);
    const silentUntil = pass.now + 10 * MINUTE;
    const upAt = silentUntil + 5 * MINUTE;
    pass.does[LAB] = ({ startsAt }) => (startsAt < silentUntil ? SILENT : startsAt < upAt ? OVERLOADED : GOOD);
    await pass.minutes(40);
    const probes = whileDown(pass.callsTo(LAB), ({ startsAt }) => startsAt >= upAt);
    assert.deepEqual([mostAtOnce(probes), probes.length > 1, pass.said(/does not answer/).length], [1, true, 1]);
  }));

const A_DATE = 'Sun, 27 Dec 2026 18:45:00 GMT';
const atOnce = (refusedAt: number): number => refusedAt;

/** What a refusal has for its time, and from when on the next call may go. What is no time counts as none. */
const NAMED: Record<string, { retryAfter?: string; from: (refusedAt: number) => number }> = {
  'names five minutes in seconds': { retryAfter: '300', from: (refusedAt) => refusedAt + 5 * MINUTE },
  'names a date': { retryAfter: A_DATE, from: () => Date.parse(A_DATE) },
  'names no time': { from: atOnce },
  'has something else in its place': { retryAfter: 'soon', from: atOnce },
};
for (const [name, { retryAfter, from }] of Object.entries(NAMED)) {
  test(`a refusal for the rate that ${name}: the next call goes out alone, at the first look from then on`, () =>
    PassScene.use(async (pass) => {
      pass.lists(PISTONS, CANADIENS);
      const firstLook = pass.now;
      pass.does[LAB] = ({ startsAt }) => (startsAt === firstLook ? refusedFor(retryAfter) : GOOD);
      await pass.minutes(20);
      const [first, ...others] = pass.callsTo(LAB).filter(({ startsAt }) => startsAt > firstLook);
      const late = (first?.startsAt ?? assert.fail('no call after the refusal')) - from(firstLook + SECOND);
      assert.ok(late >= 0 && late < MINUTE, `${late} ms after the time`);
      assert.ok(others.every((call) => call.startsAt >= endOf(first)));
      assert.deepEqual([pass.said(/does not answer/).length, pass.entries().length], [1, 8]);
    }));
}

test('the time that a refusal names holds, also once a call that was out before it has reached the model', () =>
  PassScene.use(async (pass) => {
    pass.allows({ [LAB]: 2, [OTHER_LAB]: 4 });
    pass.lists(PISTONS, CANADIENS);
    const firstLook = pass.now;
    let refused = '';
    pass.does[LAB] = (asked) => {
      if (asked.startsAt > firstLook) return GOOD;
      refused ||= marketOf(asked);
      return marketOf(asked) === refused ? refusedFor('300') : { after: 30 * SECOND };
    };
    await pass.minutes(10);
    const later = pass.callsTo(LAB).filter(({ startsAt }) => startsAt > firstLook);
    assert.ok(later.length > 0 && later.every(({ startsAt }) => startsAt >= firstLook + SECOND + 300 * SECOND));
    assert.equal(pass.entries().length, 8);
  }));

/** What a lab gives to a call while another ask, which has its place, still reads the board, and how long after that call went out the next one may go. */
const MEANWHILE: Record<string, { answer: Answer; waits: number }> = {
  'refuses for its rate and names a time': { answer: refusedFor('300'), waits: SECOND + 300 * SECOND },
  'does not answer and names none': { answer: OVERLOADED, waits: MINUTE },
};
for (const [name, { answer, waits }] of Object.entries(MEANWHILE)) {
  test(`an ask that still reads the board when its lab ${name} makes no call then, and none of its two is used up`, () =>
    PassScene.use(async (pass) => {
      pass.entrants = { [LAB]: [SEARCH] };
      pass.lists(PISTONS);
      const firstLook = pass.now;
      pass.does[LAB] = ({ startsAt }) => (startsAt === firstLook ? answer : GOOD);
      const readOfTheSecondAsk = READS_A_LOOK + MARKETS;
      let reads = 0;
      pass.readTakes = () => ((reads += 1) === readOfTheSecondAsk ? 30 * SECOND : 0);
      await pass.minutes(10);
      const [first, ...later] = pass.asked;
      assert.deepEqual([first?.startsAt, later.length, later.filter(({ startsAt }) => startsAt < firstLook + waits)], [firstLook, 2, []]);
      const counted = ['spread', 'total'].map((market) => (readJson(countFile(pass.scene.bench, market))['calls'] as unknown[]).length);
      assert.deepEqual([pass.entries().length, counted.sort()], [2, [1, 2]]);
    }));
}

test('a second call that has its place and waits for the lock of the day when its lab names a time does not go out before that time, and its market still gets its pick', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH] };
    pass.lists(PISTONS);
    const firstLook = pass.now;
    const refusedAfter = 15 * SECOND;
    pass.does[LAB] = ({ market, startsAt }) => {
      if (startsAt > firstLook) return GOOD;
      return market === 'total' ? { ...refusedFor('300'), after: refusedAfter } : faulty(market);
    };
    pass.start();
    await pass.passes(5 * SECOND);
    const letsGo = pass.holdsTheSum();
    await pass.passes(20 * SECOND);
    letsGo();
    await pass.minutes(10);
    const early = pass.asked.filter(({ startsAt }) => startsAt > firstLook && startsAt < firstLook + refusedAfter + 300 * SECOND);
    assert.deepEqual([early, pass.asked.length, pass.entries().length], [[], 4, 2]);
  }));

for (const seconds of [100, 300]) {
  test(`the second call for a market waits too where its lab named ${seconds} seconds, and the market still gets its pick`, () =>
    PassScene.use(async (pass) => {
      pass.lists(PISTONS);
      const firstLook = pass.now;
      pass.does[LAB] = ({ market, startsAt }) => {
        if (startsAt > firstLook) return GOOD;
        return market === 'total' ? refusedFor(String(seconds)) : faulty(market);
      };
      await pass.minutes(12);
      const spread = pass.callsTo(LAB).filter(({ market }) => market === 'spread');
      assert.deepEqual([spread.length, pass.entries().length], [2, 4]);
      assert.ok((spread[1]?.startsAt ?? 0) >= firstLook + SECOND + seconds * SECOND);
    }));
}

/** What a lab gives instead of an answer, and what its line then says of it. The time that is named is so many seconds after the refusal. */
const DOWN: Record<string, { answer: Answer; says: string; seconds?: number }> = {
  'the key is refused': { answer: quickly({ status: 401, body: errorOf('authentication_error') }), says: 'HTTP 401' },
  'it is overloaded': { answer: OVERLOADED, says: 'HTTP 529' },
  'it refuses for the rate and names a time': { answer: refusedFor('300'), says: 'HTTP 429', seconds: 300 },
  'it cannot be reached': { answer: NEVER_CONNECTED, says: 'connect ECONNREFUSED' },
};
for (const [name, { answer, says, seconds }] of Object.entries(DOWN)) {
  test(`the line of a lab that does not answer says what came, as ${name}`, () =>
    PassScene.use(async (pass) => {
      pass.lists(PISTONS);
      const firstLook = pass.now;
      pass.does[LAB] = () => answer;
      await pass.minutes(1);
      const [line = '', ...others] = pass.said(/does not answer/);
      assert.deepEqual([others, line.startsWith(`${LAB} does not answer: `), line.includes(says)], [[], true, true], line);
      const named = seconds === undefined ? null : shortEasternTime(firstLook + SECOND + seconds * SECOND);
      assert.equal(named === null ? line.includes(' ET') : !line.includes(named), false, line);
    }));
}

test('a person lets a lab that named a far time get calls again by taking its file away', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    const firstLook = pass.now;
    pass.does[LAB] = ({ startsAt }) => (startsAt === firstLook ? refusedFor('86400') : GOOD);
    await pass.minutes(3);
    assert.equal(pass.callsTo(LAB).length, 2);
    rmSync(pass.fileOfLab(LAB));
    await pass.minutes(1);
    assert.deepEqual([pass.callsTo(LAB).length, pass.entries().length], [4, 4]);
  }));

test('a start that moves into the past while a second call waits for its lab: that call never goes out, and the run ends', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH] };
    pass.lists(PISTONS);
    pass.does[LAB] = ({ market }) => (market === 'total' ? refusedFor('1200') : faulty(market));
    pass.start();
    await pass.passes(30 * SECOND);
    assert.deepEqual([pass.asked.length, pass.isRunning], [2, true]);
    pass.startsIn(PISTONS, -SECOND);
    await pass.passes(10 * MINUTE);
    await pass.minutes(30);
    assert.deepEqual([pass.asked.length, pass.entries()], [2, []]);
    assert.deepEqual(['spread', 'total'].map((market) => readJson(countFile(pass.scene.bench, market))['closed']), Array(2).fill({ how: 'no pick', why: 'game started' }));
  }));

test('a game whose number on the board is no number of a game is not asked and names no file, which is said once, and the other game is asked', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS, CANADIENS);
    Object.assign(pass.scene.listed(CANADIENS), { gameId: '../../outside' });
    await pass.minutes(3);
    assert.deepEqual([[...new Set(gamesOf(pass.asked))], pass.said(/outside/).length], [[PISTONS], 1]);
    assert.ok(Object.keys(pass.files()).every((path) => !path.includes('outside')));
  }));

test('a file of a lab that cannot be read holds no call back', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    writeFileSync(pass.fileOfLab(LAB), 'something else');
    await pass.minutes(1);
    assert.equal(pass.callsTo(LAB).length, 2);
  }));

test('a call gives the time that its answer names in its header, and none where the answer names none', async () => {
  const named: unknown[] = [];
  for (const headers of [{ 'retry-after': '300' }, {}]) {
    const server = createServer((_, response) => response.writeHead(429, headers).end(errorOf('rate_limit_error')));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const to = { host: '127.0.0.1', port: (server.address() as AddressInfo).port };
    const came = await callThrough(openHttp, to, MINUTE, 1024)('{}', 'a-made-up-key').finally(() => server.close());
    named.push([came.status, came.retryAfter, 'retryAfter' in came]);
  }
  assert.deepEqual(named, [[429, '300', true], [429, undefined, false]]);
});

test('a second pass beside one with calls out does nothing: no call and no file, and it says so in one line and ends well', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    pass.start();
    await pass.passes(5 * SECOND);
    const [files, lines, calls] = [pass.files(), pass.lines.length, pass.asked.length];
    const second = pass.start();
    await pass.passes(0);
    assert.deepEqual([second.code, pass.files(), pass.asked.length], [0, files, calls]);
    assert.deepEqual(pass.lines.slice(lines).map(({ text }) => text), ['Another pass is running under this OSPEX_AGENTS_HOME. Nothing was run.']);
    await pass.passes(MINUTE);
    assert.deepEqual([pass.asked.length, pass.entries().length], [4, 4]);
  }));

test('the two markets of one game, whose answers come at the same instant: each has its own file, records, entry and kept answer, whole', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH] };
    pass.lists(PISTONS);
    await pass.minutes(1);
    assert.deepEqual(pass.asked.map(({ endsAt }) => endsAt), Array(2).fill(endOf(pass.asked[0])));
    const records = pass.scene.records();
    assert.equal(records.length, 2);
    for (const market of ['spread', 'total']) {
      const { calls, came, closed } = readJson(countFile(pass.scene.bench, market)) as { calls: { end: string }[]; came: unknown; closed: unknown };
      assert.deepEqual([calls.map(({ end }) => end), came, closed], [['pick'], null, { how: 'pick', why: null }]);
      const own = records.filter((record) => record.markets.some((each) => each.market === market));
      assert.deepEqual([own.length, pass.scene.entry(PISTONS, market)?.asked.record], [1, own[0]?.sha256]);
      assert.equal(readJson(join(pass.scene.bench.home, 'answers', `${SEARCH}.${PISTONS}.${market}.json`))['market'], market);
    }
  }));

test('a stop with three calls out loses nothing: each of the three is asked once more and knows of the stop, and every other market is asked once', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH, PLAIN] };
    pass.allows({ [LAB]: 3 });
    pass.lists(PISTONS, CANADIENS);
    pass.does[LAB] = () => null;
    pass.start();
    await pass.passes(20 * SECOND);
    const out = pass.asked.map(marketOf);
    pass.stops();
    pass.does[LAB] = () => GOOD;
    await pass.minutes(3);
    const again = pass.asked.slice(3).map(marketOf);
    assert.deepEqual([out.length, again.length, out.every((market) => again.includes(market)), pass.entries().length], [3, 8, true, 8]);
    assert.equal(pass.scene.records().filter(({ stoppedBefore }) => stoppedBefore.length === 1).length, 3);
  }));

test('an entry that is missing is written by a pass with nothing due, and no call is made for it', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    await pass.minutes(1);
    const name = `${SEARCH}.${PISTONS}.total.entry`;
    const before = pass.scene.bench.entries();
    rmSync(join(pass.scene.bench.home, 'answers', name));
    await pass.minutes(1);
    assert.deepEqual([pass.scene.bench.entries(), pass.asked.length], [before, 4]);
  }));

/** What the list of entrants has of an entrant with no row that counts now. */
const NO_ROW_NOW: Record<string, Partial<EntrantRow> | null> = {
  'no row': null,
  'a row that has ended': { last: 1 },
  'a row that begins later': { first: Number.MAX_SAFE_INTEGER },
};
for (const [name, row] of Object.entries(NO_ROW_NOW)) {
  test(`an entry that is missing is not written while its entrant has ${name}, which is said once, and the other entrant's is: it is written once a row counts`, () =>
    PassScene.use(async (pass) => {
      pass.lists(PISTONS);
      await pass.minutes(1);
      const before = pass.scene.bench.entries();
      const [missing, other] = [SEARCH, PLAIN].map((entrant) => `${entrant}.${PISTONS}.total.entry`);
      for (const file of [missing, other]) rmSync(join(pass.scene.bench.home, 'answers', String(file)));
      pass.hasRow(SEARCH, row);
      await pass.minutes(3);
      const withoutIt = Object.fromEntries(Object.entries(before).filter(([file]) => file !== missing));
      assert.deepEqual([pass.scene.bench.entries(), pass.said(/is not in the list of entrants/).length], [withoutIt, 1]);
      pass.hasRow(SEARCH, {});
      await pass.minutes(1);
      assert.deepEqual([pass.scene.bench.entries(), pass.asked.length], [before, 4]);
    }));
}

test('an answer that waits for a read is settled by a later look with no call, and is said once however many looks it waits', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH] };
    pass.lists(PISTONS);
    pass.scene.only(PISTONS, 'total');
    pass.does[LAB] = () => {
      pass.scene.blocked = () => ({ nba: [NOT_SHOWN], nhl: [NOT_SHOWN] });
      return GOOD;
    };
    await pass.minutes(2);
    const lines = pass.lines.length;
    await pass.minutes(5);
    assert.deepEqual([pass.asked.length, pass.entries(), pass.said(/waits for a read/).length, pass.lines.length], [1, [], 1, lines]);
    pass.scene.blocked = null;
    await pass.minutes(1);
    assert.deepEqual([pass.asked.length, pass.entries().length], [1, 1]);
  }));

/** What the list of entrants has of an entrant whose row ended at a block: that row alone, or a second one beside it that counts from the next block on. */
const ENDED_AT: Record<string, (block: number) => [Partial<EntrantRow>, Partial<EntrantRow> | null]> = {
  'has ended': (block) => [{ last: block }, null],
  'has ended and a second one with another address counts': (block) => [{ last: block }, { address: TEST_AUTHOR, first: block + 1 }],
};
for (const [name, endedAt] of Object.entries(ENDED_AT)) {
  test(`an answer that waits gets its entry, with the address of the row that counted at the block of its read, also where that row ${name} by the look that settles it`, () =>
    PassScene.use(async (pass) => {
      pass.entrants = { [LAB]: [SEARCH] };
      pass.lists(PISTONS);
      pass.scene.only(PISTONS, 'total');
      pass.does[LAB] = () => {
        pass.scene.blocked = () => ({ nba: [NOT_SHOWN], nhl: [NOT_SHOWN] });
        return GOOD;
      };
      const { block } = pass;
      await pass.minutes(2);
      assert.deepEqual([pass.said(/waits for a read/).length, pass.entries()], [1, []]);
      pass.hasRow(SEARCH, ...endedAt(block));
      pass.scene.blocked = null;
      await pass.minutes(1);
      assert.deepEqual([pass.entries(), pass.asked.length], [[`${SEARCH}.${PISTONS}.total`], 1]);
      const { author } = pass.scene.entry(PISTONS, 'total') ?? assert.fail('there is no entry');
      assert.deepEqual([author, pass.scene.records().map(({ read }) => read?.block)], [MODEL_ADDRESSES[SEARCH], [block]]);
    }));
}

test('a clock that is set back and an old copy of the board make no pick of an answer that waits once its game has started, while another call keeps the run at work', () =>
  PassScene.use(async (pass) => {
    pass.does[OTHER_LAB] = () => null;
    pass.lists(PISTONS);
    pass.scene.only(PISTONS, 'total');
    pass.startsIn(PISTONS, 30 * SECOND);
    const copy = structuredClone(pass.scene.bench.board);
    pass.start();
    await pass.passes(5 * SECOND);
    pass.scene.blocked = () => ({ nba: [NOT_SHOWN], nhl: [NOT_SHOWN] });
    await pass.passes(45 * SECOND);
    assert.deepEqual([pass.said(/waits for a read/).length, pass.entries()], [1, []]);
    pass.scene.skew = -HOUR;
    pass.scene.blocked = () => copy;
    await pass.minutes(3);
    assert.deepEqual([pass.started, pass.isRunning, pass.entries()], [1, true, []]);
    assert.deepEqual(readJson(countFile(pass.scene.bench, 'total'))['closed'], { how: 'no pick', why: 'game started' });
  }));

test('a clock that is set back makes no number of an old copy of the board fresh again while a call keeps the run at work, and a number of now is asked', () =>
  PassScene.use(async (pass) => {
    for (const lab of [LAB, OTHER_LAB]) pass.does[lab] = () => null;
    pass.lists(PISTONS, CANADIENS);
    const copy = structuredClone(pass.scene.bench.board);
    pass.lists(CANADIENS);
    pass.start();
    await pass.passes(5 * MINUTE);
    pass.scene.skew = -HOUR;
    pass.scene.blocked = () => copy;
    await pass.passes(3 * MINUTE);
    assert.deepEqual([...new Set(gamesOf(pass.asked))], [CANADIENS]);
    pass.scene.blocked = null;
    pass.lists(PISTONS, CANADIENS);
    await pass.passes(MINUTE);
    assert.deepEqual([pass.started, gamesOf(pass.asked).filter((game) => game === PISTONS).length], [1, 2 * MARKETS]);
  }));

/** An answer that waits for a read of its game, which the board lists no more and which has started by now. Its file was last changed at the time that it gives. */
async function leftOpen(pass: PassScene): Promise<number> {
  pass.entrants = { [LAB]: [SEARCH] };
  pass.lists(PISTONS);
  pass.scene.only(PISTONS, 'total');
  pass.startsIn(PISTONS, 30 * MINUTE);
  pass.does[LAB] = () => {
    pass.scene.blocked = () => ({ nba: [NOT_SHOWN], nhl: [NOT_SHOWN] });
    return GOOD;
  };
  await pass.minutes(1);
  await pass.passes(HOUR);
  pass.does[LAB] = () => GOOD;
  pass.lists(CANADIENS);
  pass.scene.blocked = null;
  const changedAt = pass.now - 20 * MINUTE;
  utimesSync(countFile(pass.scene.bench, 'total'), changedAt / SECOND, changedAt / SECOND);
  return changedAt;
}

const isLeftOpen = (pass: PassScene): boolean => readJson(countFile(pass.scene.bench, 'total'))['came'] !== null;
const readUntil = (pass: PassScene): number => Date.parse(String(readJson(pass.fileOfReads)['until']));
const timeKept = (until: number): string => JSON.stringify({ version: 'markets-read-v1', until: new Date(until).toISOString() });

/** What the pass kept of the time up to which it read the files of the markets, and whether it then reads one of a game that the board does not list. */
const READ_UNTIL: Record<string, { kept: (changedAt: number, now: number) => string | null; isRead: boolean }> = {
  'after the time of its last change': { kept: (changedAt) => timeKept(changedAt + SECOND), isRead: false },
  'at the very time of its last change': { kept: (changedAt) => timeKept(changedAt), isRead: true },
  'before the time of its last change': { kept: (changedAt) => timeKept(changedAt - SECOND), isRead: true },
  'later than the clock': { kept: (_, now) => timeKept(now + MINUTE), isRead: true },
  'not there': { kept: () => null, isRead: true },
  'not to be read': { kept: () => 'something else', isRead: true },
};
for (const [name, { kept, isRead }] of Object.entries(READ_UNTIL)) {
  test(`a market's file of a game that is off the board is ${isRead ? 'read, and what is open in it is ended' : 'not read again'}, where the time up to which the files were read is ${name}`, () =>
    PassScene.use(async (pass) => {
      const changedAt = await leftOpen(pass);
      const text = kept(changedAt, pass.now);
      rmSync(pass.fileOfReads, { force: true });
      if (text !== null) writeFileSync(pass.fileOfReads, text);
      await pass.minutes(1);
      assert.deepEqual([isLeftOpen(pass), gamesOf(pass.asked)], [!isRead, [PISTONS, CANADIENS, CANADIENS]]);
    }));
}

test('the time up to which the files were read goes on only after a look that read the whole board, and never past a file in which something is open', () =>
  PassScene.use(async (pass) => {
    const changedAt = await leftOpen(pass);
    rmSync(pass.fileOfReads, { force: true });
    const letsGo = pass.holds(SEARCH, PISTONS);
    pass.scene.blocked = ({ nhl }) => ({ nba: [NOT_SHOWN], nhl });
    await pass.minutes(1);
    assert.equal(existsSync(pass.fileOfReads), false);
    pass.scene.blocked = null;
    await pass.minutes(1);
    assert.ok(readUntil(pass) <= changedAt);
    letsGo();
    const before = pass.now;
    await pass.minutes(1);
    assert.deepEqual([isLeftOpen(pass), readUntil(pass) > changedAt, readUntil(pass) < before], [false, true, true]);
  }));

/** Why a market can have no pick when its game starts, with the calls and the public records that it has before that. */
const NO_PICK: Record<string, { comes: (pass: PassScene) => void; before: number }> = {
  'its one call never connected': { comes: (pass) => (pass.does[LAB] = () => NEVER_CONNECTED), before: 1 },
  'the cap held it back': { comes: (pass) => pass.caps(NO_ROOM), before: 0 },
};
for (const [name, { comes, before }] of Object.entries(NO_PICK)) {
  test(`a market whose game starts with no pick, as ${name}, is closed with one public record by a pass with nothing due, and is said once`, () =>
    PassScene.use(async (pass) => {
      pass.entrants = { [LAB]: [SEARCH] };
      pass.lists(PISTONS);
      pass.scene.only(PISTONS, 'total');
      comes(pass);
      await pass.minutes(1);
      const standing = (): unknown[] => {
        const closed = readJson(countFile(pass.scene.bench, 'total'))['closed'] as { how: string } | null;
        return [closed?.how, pass.asked.length, pass.scene.records().length];
      };
      assert.deepEqual(standing(), [undefined, before, before]);
      pass.startsIn(PISTONS, -MINUTE);
      await pass.minutes(1);
      assert.deepEqual(standing(), ['no pick', before, 1]);
      const lines = pass.lines.length;
      await pass.minutes(5);
      assert.deepEqual([standing(), pass.lines.length], [['no pick', before, 1], lines]);
    }));
}

test('at the cap of the day no call goes out, which is said once, and what was held goes out once the cap has room', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH] };
    pass.lists(PISTONS);
    pass.caps(NO_ROOM);
    await pass.minutes(1);
    const lines = pass.lines.length;
    await pass.minutes(5);
    assert.deepEqual([pass.asked.length, pass.lines.length, pass.said(/The cap on what a day's asks cost is reached/).length], [0, lines, 1]);
    pass.caps(CAP);
    await pass.minutes(1);
    assert.deepEqual([pass.asked.length, pass.entries().length], [2, 2]);
  }));

test('an entrant whose prompt is a draft is not asked and gets no entry, which is said once for each', () =>
  PassScene.use(async (pass) => {
    pass.hasDrafts = true;
    pass.lists(PISTONS);
    await pass.minutes(3);
    assert.deepEqual([pass.entries(), pass.asked.length, pass.lines.length], [[], 0, 2]);
    for (const entrant of [SEARCH, PLAIN]) assert.equal(pass.said(new RegExp(`${entrant}.*draft`)).length, 1);
  }));

test('a lab with no key is not called, which is said once, and the other lab is', () =>
  PassScene.use(
    async (pass) => {
      pass.lists(PISTONS);
      await pass.minutes(3);
      assert.deepEqual([pass.callsTo(OTHER_LAB).length, pass.callsTo(LAB).length, pass.said(new RegExp(OTHER_KEY)).length], [0, 2, 1]);
    },
    { [OTHER_KEY]: undefined },
  ));

/** What a person could start the pass with, by what it would pick. */
const ARGUMENTS: Record<string, readonly string[]> = {
  'a game': ['--game', PISTONS],
  'an entrant': ['--entrant', SEARCH],
  'a market': ['--market', 'total'],
  'a side': ['--side', 'under'],
  'a game with no flag': [PISTONS],
  'none of these': ['--show'],
  'nothing, as it is empty': [''],
};
for (const [name, argv] of Object.entries(ARGUMENTS)) {
  test(`the pass takes no argument: with one that picks ${name} it asks nothing, reads no board, writes no file and says its usage, and without it all that is due is asked`, () =>
    PassScene.use(async (pass) => {
      pass.lists(PISTONS);
      const files = pass.files();
      const run = pass.start(argv);
      await pass.passes(MINUTE);
      assert.deepEqual(pass.asked, []);
      assert.deepEqual([run.code, pass.said(/./), pass.files(), pass.scene.bench.requests], [1, ['usage: yarn -s ask-open-games\nNothing was run.'], files, []]);
      pass.start();
      await pass.passes(MINUTE);
      assert.equal(pass.asked.length, 4);
    }));
}

/** The settings of the chain and of the courier, each with a made-up value. */
const OF_THE_CHAIN = { ...ENDPOINTS, OSPEX_TAKE_MAIN: '/a-made-up-folder/main.js', OSPEX_ENTRY_COST_CAP: 'a-made-up-cost' };
for (const [name, value] of Object.entries(OF_THE_CHAIN)) {
  test(`the pass does not run with ${name} in its environment, and names it without its value`, () =>
    PassScene.use(
      async (pass) => {
        pass.lists(PISTONS);
        const run = pass.start();
        await pass.passes(MINUTE);
        assert.deepEqual([run.code, pass.asked.length, pass.said(new RegExp(name)).length], [1, 0, 1]);
        assert.equal(pass.lines.some(({ text }) => text.includes(value)), false);
      },
      { [name]: value },
    ));
}

const PROGRAM = fileURLToPath(new URL('./askPassMain.ts', import.meta.url));

/** Runs the program itself with these settings, and gives its code and its lines. */
const runsItself = (environment: Record<string, string>): Promise<{ code: number | null; said: string }> =>
  new Promise((resolve) => {
    const run = spawn(process.execPath, ['--import', 'tsx', PROGRAM], { env: { PATH: process.env['PATH'] ?? '', ...environment } });
    let said = '';
    for (const stream of [run.stdout, run.stderr]) stream.on('data', (part: Buffer) => (said += String(part)));
    run.on('close', (code) => resolve({ code, said }));
  });

test('two passes of two processes at one moment: one reads the board, the other says that and ends well', { skip: process.platform === 'linux' ? false : 'this system gives no kernel lock' }, () =>
  Bench.use(async ({ home }) => {
    let reads = 0;
    let letsGo = (): void => undefined;
    const isLetGo = new Promise<void>((resolve) => (letsGo = resolve));
    const board = createServer((_, response) => {
      reads += 1;
      void isLetGo.then(() => response.writeHead(500).end());
    });
    await new Promise<void>((resolve) => board.listen(0, '127.0.0.1', resolve));
    try {
      const settings = { OSPEX_AGENTS_HOME: home, OSPEX_API_URL: `http://127.0.0.1:${(board.address() as AddressInfo).port}` };
      const both = [runsItself(settings), runsItself(settings)];
      const first = await Promise.race(both);
      letsGo();
      const ends = await Promise.all(both);
      assert.deepEqual([first.code, first.said.trim()], [0, 'Another pass is running under this OSPEX_AGENTS_HOME. Nothing was run.']);
      assert.deepEqual([ends.map(({ code }) => code), ends.filter(({ said }) => said.includes('Another pass')).length, reads > 0], [[0, 0], 1, true]);
    } finally {
      letsGo();
      board.close();
    }
  }));

const OPERATIONS = fileURLToPath(new URL('../operations/', import.meta.url));
const UNITS = ['ask-open-games.service', 'ask-open-games.timer'].map((name) => join(OPERATIONS, name));
const settingsOf = (path: string): string[] =>
  readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => /^[^#]*=/.test(line) && !line.startsWith('Description='));

test('the timer: its two files start the pass every minute, with no limit of time and with the names of its own settings alone', () => {
  const [service = '', timer = ''] = UNITS;
  assert.deepEqual(settingsOf(service), [
    'Type=oneshot',
    `PassEnvironment=OSPEX_NODEJS_HOME OSPEX_AGENTS_HOME OSPEX_API_URL ${PROVIDER.keyName}`,
    startLine('src/askPassMain.ts'),
  ]);
  assert.deepEqual(settingsOf(timer), ['OnCalendar=minutely', 'AccuracySec=1s', 'WantedBy=timers.target']);
  const { scripts } = JSON.parse(readFileSync(join(OPERATIONS, '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(scripts['ask-open-games'], 'tsx src/askPassMain.ts');
});

test('the timer: systemd reads its two files with no complaint', withSystemd, () => {
  assert.deepEqual(complaintsOf(UNITS), []);
});

test('the lab that is called today gets four calls at once, by the file of the numbers and by the page', () => {
  assert.deepEqual(readJson(join(OPERATIONS, 'calls-at-once.json')), { [LAB]: 4 });
  const page = readFileSync(join(OPERATIONS, '..', 'docs', 'ASK_OPEN_GAMES.md'), 'utf8').replaceAll(/\s+/g, ' ');
  const facts = [`The number for \`${LAB}\` is 4.`, PROVIDER.keyName, ...Object.keys(OF_THE_CHAIN), 'asking/pass.lock', 'asking/<host>.json', 'asking/markets-read.json'];
  assert.deepEqual(facts.filter((fact) => !page.includes(fact)), []);
});
