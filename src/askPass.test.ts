import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as openHttp } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { callThrough, PROVIDER, type Came } from './modelCall.js';
import { CANADIENS, countFile, PISTONS, PLAIN, readJson, SEARCH } from './testFixtures/askBench.js';
import { answerTo, FAULT, NO_NUMBER } from './testFixtures/askScene.js';
import { CAP, EVERY_GAME, GOOD, LAB, mostAtOnce, OTHER_KEY, OTHER_LAB, PassScene, type Answer, type Asked, type Back } from './testFixtures/askPassScene.js';
import { ENDPOINTS, fetchedAt, HOUR, MINUTE, numbersOf, SECOND } from './testFixtures/picksBench.js';
import { stoppedAt } from './testFixtures/stoppedAt.js';

/** Captured games by how long after the first look of a case they start: 86, 116 and 206 minutes. */
const FIRST_GAME = '775';
const SECOND_GAME = '763';
const THIRD_GAME = '776';
/** Five games that start at one time. */
const AT_ONE_TIME = ['764', '765', '766', '767', '768'];

/** The reads of the board in one look at it: a page for each page of its two leagues. */
const READS_A_LOOK = 3;
/** The markets of every captured game. */
const EVERY_MARKET = 2 * EVERY_GAME.length;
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
    const { sent } = await pass.scene.ask(CANADIENS);
    assert.deepEqual([sent.length, pass.entries(), pass.scene.records('trials').length], [2, [], 2]);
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
  test(`a market is not asked, and nothing is said of it, while ${name}, and the other game's markets are asked`, () =>
    PassScene.use(async (pass) => {
      pass.lists(PISTONS, CANADIENS);
      await comes(pass);
      const [calls, lines] = [pass.asked.length, pass.lines.length];
      const run = pass.start();
      await pass.passes(MINUTE);
      assert.deepEqual([run.code, gamesOf(pass.asked.slice(calls))], [0, Array(4).fill(CANADIENS)]);
      assert.deepEqual(pass.lines.slice(lines).map(({ text }) => text.startsWith(`game ${CANADIENS}, `)), Array(4).fill(true));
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
    await pass.minutes(8);
    assert.deepEqual([LAB, OTHER_LAB].map((lab) => [pass.callsTo(lab).length, mostAtOnce(pass.callsTo(lab))]), [[EVERY_MARKET, 3], [EVERY_MARKET, 1]]);
  }));

test('no entrant of a lab is always first: of markets that start at one time, each entrant gets some first', () =>
  PassScene.use(async (pass) => {
    pass.entrants = { [LAB]: [SEARCH, PLAIN] };
    pass.allows({ [LAB]: 1 });
    pass.lists(...AT_ONE_TIME);
    await pass.minutes(6);
    const firsts = new Map<string, string>();
    for (const { game, market, entrant } of pass.asked) if (!firsts.has(`${game}.${market}`)) firsts.set(`${game}.${market}`, entrant);
    assert.deepEqual([firsts.size, new Set(firsts.values())], [2 * AT_ONE_TIME.length, new Set([SEARCH, PLAIN])]);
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
        await pass.minutes(12);
        const entries = pass.entries().filter((entry) => entry.startsWith(PLAIN));
        assert.equal(entries.length, EVERY_MARKET);
        seen.push([entries, pass.callsTo(OTHER_LAB)]);
      });
    }
    assert.deepEqual(seen[1], seen[0]);
  });
}

test('a lab that is down for ten minutes gets one call at each look until one reaches the model, each on a market with two calls left, and then all that is due', () =>
  PassScene.use(async (pass) => {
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
    assert.equal(pass.entries().length, 2 * EVERY_MARKET);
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
    const came: Came & { retryAfter?: string } = await callThrough(openHttp, to, MINUTE, 1024)('{}', 'a-made-up-key');
    server.close();
    named.push([came.status, came.retryAfter, 'retryAfter' in came]);
  }
  assert.deepEqual(named, [[429, '300', true], [429, undefined, false]]);
});

test('a second pass beside one with calls out does nothing: no call, no line, no file, and it ends well', () =>
  PassScene.use(async (pass) => {
    pass.lists(PISTONS);
    pass.start();
    await pass.passes(5 * SECOND);
    const [files, lines, calls] = [pass.files(), pass.lines.length, pass.asked.length];
    const second = pass.start();
    await pass.passes(0);
    assert.deepEqual([second.code, pass.files(), pass.lines.length, pass.asked.length], [0, files, lines, calls]);
    await pass.passes(MINUTE);
    assert.deepEqual([pass.asked.length, pass.entries().length], [4, 4]);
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

test('a stop at any step of a pass leaves a market that gets its entry from the passes after it, with two calls at most', async () => {
  let isStopped = true;
  for (let step = 1; isStopped; step += 1) {
    await PassScene.use(async (pass) => {
      pass.entrants = { [LAB]: [SEARCH] };
      pass.lists(PISTONS);
      pass.scene.only(PISTONS, 'total');
      isStopped = await stoppedAt(step, () => pass.minutes(1));
      pass.stops();
      await pass.minutes(2);
      assert.deepEqual(pass.entries(), [`${SEARCH}.${PISTONS}.total`], `stopped at step ${step}`);
    });
  }
});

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

test('an entrant whose prompt is a draft is not asked, which is said once for each', () =>
  PassScene.use(async (pass) => {
    pass.hasDrafts = true;
    pass.lists(PISTONS);
    await pass.minutes(3);
    assert.deepEqual([pass.asked.length, pass.lines.length], [0, 2]);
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

const OPERATIONS = fileURLToPath(new URL('../operations/', import.meta.url));
const UNITS = ['ask-open-games.service', 'ask-open-games.timer'].map((name) => join(OPERATIONS, name));
const settingsOf = (path: string): string[] =>
  readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => /^[^#]*=/.test(line) && !line.startsWith('Description='));

test('the timer: its two files start the pass every minute, with no limit of time and with the names of its own settings alone', () => {
  const [service = '', timer = ''] = UNITS;
  assert.deepEqual(settingsOf(service), [
    'Type=oneshot',
    `PassEnvironment=OSPEX_AGENTS_HOME OSPEX_API_URL ${PROVIDER.keyName}`,
    'ExecStart=/usr/bin/env yarn -s ask-open-games',
  ]);
  assert.deepEqual(settingsOf(timer), ['OnCalendar=minutely', 'AccuracySec=1s', 'WantedBy=timers.target']);
  const { scripts } = JSON.parse(readFileSync(join(OPERATIONS, '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(scripts['ask-open-games'], 'tsx src/askPassMain.ts');
});

const hasVerifier = spawnSync('systemd-analyze', ['--version']).status === 0;

test('the timer: systemd reads its two files with no complaint', { skip: hasVerifier ? false : 'this system has no systemd-analyze' }, () => {
  const { stdout, stderr } = spawnSync('systemd-analyze', ['verify', ...UNITS], { encoding: 'utf8' });
  assert.deepEqual(`${stdout}${stderr}`.split('\n').filter((line) => line.includes('ask-open-games')), []);
  for (const path of UNITS) assert.ok(readFileSync(path, 'utf8').length > 0);
});

test('the lab that is called today gets four calls at once, by the file of the numbers', () => {
  assert.deepEqual(readJson(join(OPERATIONS, 'calls-at-once.json')), { [LAB]: 4 });
});
