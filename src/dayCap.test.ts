import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { callsTold } from './askKeep.js';
import type { AskWorld } from './askMain.js';
import { canonicalize, sha256Hex } from './canonical.js';
import { underDayLock } from './dayLock.js';
import { checkEntry } from './entryCheck.js';
import { kernelLock } from './kernelGuard.js';
import { SET_ASIDE } from './marketFile.js';
import type { Call, Came } from './modelCall.js';
import { readPrices } from './modelCost.js';
import { hasAnswer, hasMoved, isEndOf, picksIn, publicName, publicRecords, readPublicRecord, type PublicRecord } from './publicRecord.js';
import { timeUp } from './runClock.js';
import {
  argvOf,
  CANADIENS,
  countFile,
  KEYS,
  marketsAsked,
  MODEL_ROWS,
  PISTONS,
  PLAIN,
  provider,
  publicIn,
  scored,
  SEARCH,
  startBy,
  streamOf,
  USED,
  type AskEnd,
  type Sent,
} from './testFixtures/askBench.js';
import { answerTo, faulted, NO_NUMBER, numberIn, Scene, STARTS, type Board, type Turn } from './testFixtures/askScene.js';
import { Bench, CAPTURED_AT_MS, changeNumbers, ended, HOUR, MINUTE, SECOND, until } from './testFixtures/picksBench.js';
import { failsAt, stoppedAt } from './testFixtures/stoppedAt.js';

/** Sums are in millionths of a dollar, as the program reckons them. */
const DOLLAR = 1_000_000;
const CENT = DOLLAR / 100;
const LEAST = 1;
const MODEL = 'claude-opus-5-6';
const PRICE = readPrices()[MODEL] ?? assert.fail('the model has no price');
const PER_SEARCH = (PRICE.perThousandSearches * DOLLAR) / 1000;
/** The tokens that one search is taken to put into a call. */
const SEARCH_ROOM = 25_000;
/** A cost far below what any call is taken to cost. */
const LITTLE = 10 * CENT;
const STANDING_CAP = 200 * DOLLAR;
/** A cap that no case comes near. */
const NO_LIMIT = 1_000_000 * DOLLAR;

/** The Eastern day of the captured board, and the one after it. */
const DAY = '2026-12-27';
const NEXT_DAY = '2026-12-28';
/** From the captured board's time, 1:32 PM Eastern, to a time shortly before midnight, and over it. */
const TO_LATE_EVENING = 10 * HOUR + 26 * MINUTE;
const OVER_MIDNIGHT = 5 * MINUTE;
const MIDNIGHT = Date.parse('2026-12-28T05:00:00Z');
const A_DAY = 24 * HOUR;
/** From the captured board's time to shortly before the start of the games that the cases ask about. */
const TO_NEAR_THE_START = 5 * HOUR + 26 * MINUTE;

/** One ask of a day: whose it is, of which game, under which cap, and what its calls cost and give. */
interface Asked {
  entrant?: string;
  game?: string;
  extra?: readonly string[];
  cap?: number;
  /** The text of the cap's file, where it is another than the one of `cap`. */
  capText?: string;
  costs?: number;
  thinks?: (request: Sent) => void | Promise<void>;
  gives?: (turn: Turn) => string | Partial<Came> | undefined;
  over?: Partial<AskWorld>;
}

type Run = AskEnd & { sent: Sent[] };

/** An ask of another model's entrant about another game than the one that a case is about. */
const OTHER = { entrant: PLAIN, game: CANADIENS } as const;

/** What the most of a request comes to: every token out, every search with its room, and a token for each byte. */
const reserveOf = ({ text, body }: Sent): number => {
  const [tool] = (body as { tools?: { max_uses: number }[] }).tools ?? [];
  const searches = tool?.max_uses ?? 0;
  return body.max_tokens * PRICE.outputPerMillion + searches * (PER_SEARCH + SEARCH_ROOM * PRICE.inputPerMillion) + Buffer.byteLength(text) * PRICE.inputPerMillion;
};

/** A sum as a person reads it: in dollars, with a part of a cent as a whole one. */
const dollars = (sum: number): string => `$${(Math.ceil(sum / CENT) / 100).toFixed(2)}`;

const sumOf = (sums: readonly number[]): number => sums.reduce((sum, each) => sum + each, 0);

/** The stream of a finished turn whose count comes to a cost. */
function streamCosting(text: string, cost: number | undefined): string {
  if (cost === undefined) return streamOf(text);
  const others = USED.output_tokens * PRICE.outputPerMillion + USED.server_tool_use.web_search_requests * PER_SEARCH;
  return streamOf(text).replace(`"input_tokens":${USED.input_tokens}`, `"input_tokens":${(cost - others) / PRICE.inputPerMillion}`);
}

/** The file of a cap in a case's own folder. */
function capFile({ bench }: Pick<Scene, 'bench'>, cap: number, text = JSON.stringify({ usd: cap / DOLLAR })): { dayCap: string } {
  const dayCap = join(bench.root, 'day-cap.json');
  writeFileSync(dayCap, text);
  return { dayCap };
}

/** Lets a run wait: the time passes on the scene, and what else runs in this process goes on. */
const pausesOn = (scene: Scene) => async (ms: number): Promise<void> => {
  scene.passes(ms);
  await new Promise((resolve) => setImmediate(resolve));
};

/** One run on a scene, of `ask` with the flags of `extra` and with none one that is no trial. Its calls take no time unless `thinks` lets some pass. */
async function run(scene: Scene, { entrant = SEARCH, game = PISTONS, extra = [], cap = STANDING_CAP, capText, costs, thinks, gives, over = {} }: Asked = {}): Promise<Run> {
  const { call, sent } = provider('');
  const world = {
    ...scored(scene.bench),
    ...capFile(scene, cap, capText),
    clock: () => scene.bench.clock(),
    count: timeUp,
    pause: pausesOn(scene),
    call: async (text: string, key: string) => {
      await call(text, key);
      const request = sent.at(-1) ?? assert.fail('no request');
      const turn = { number: sent.length, markets: marketsAsked(request) };
      await thinks?.(request);
      const given = gives?.(turn) ?? answerTo(game, turn.markets);
      return provider(typeof given === 'string' ? { body: streamCosting(given, costs) } : given).call(text, key);
    },
    ...over,
  };
  return { ...(await startBy(extra)(scene.bench, argvOf(game, entrant, ...extra), world)), sent };
}

/** Runs a case on a board that has the total alone of each game that the cases ask about. */
const useTotals = (body: (scene: Scene) => Promise<void>): Promise<void> =>
  Scene.use(async (scene) => {
    for (const game of [PISTONS, CANADIENS]) scene.only(game, 'total');
    await body(scene);
  });

/** Has a day cost a sum by one call, which goes out under any cap. */
async function spends(scene: Scene, costs: number, asked: Asked = OTHER): Promise<void> {
  const { sent } = await run(scene, { cap: NO_LIMIT, ...asked, costs });
  assert.equal(sent.length, 1, 'the call that costs was not made');
}

/** The requests that an ask sends when no cap is near, on a board that `sets` changes first. */
async function requestsOf(asked: Asked = {}, sets: (scene: Scene) => void = () => undefined): Promise<Sent[]> {
  let requests: Sent[] = [];
  await useTotals(async (scene) => {
    sets(scene);
    ({ sent: requests } = await run(scene, { ...asked, cap: NO_LIMIT }));
  });
  return requests;
}

const firstReserve = async (asked?: Asked, sets?: (scene: Scene) => void): Promise<number> => reserveOf((await requestsOf(asked, sets))[0] ?? assert.fail('no request'));

const marketFile = ({ bench }: Scene, { entrant = SEARCH, game = PISTONS, extra = [] }: Asked = {}): string =>
  countFile(bench, 'total', { entrant, game, folder: extra.includes('--trial') ? 'trials' : 'answers' });
const daysFolder = ({ bench }: Scene): string => join(bench.home, 'days');
const dayFile = (scene: Scene, day = DAY): string => join(daysFolder(scene), `${day}.json`);

/** What the cases read of a market's file. */
interface MarketFile {
  calls?: { at: string; end: string; reserve?: number; cost?: number | null }[];
  held?: object | null;
  closed?: { how: string; why: string | null } | null;
}
/** What the cases read of a day's file. */
interface DayFile {
  calls: { file: string; at: string; most: number }[];
}

const readIfThere = <Read>(path: string): Read | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Read) : null);
const marketIn = (scene: Scene, asked?: Asked): MarketFile | null => readIfThere<MarketFile>(marketFile(scene, asked));
const callsOf = (scene: Scene, day = DAY): number => readIfThere<DayFile>(dayFile(scene, day))?.calls.length ?? 0;

/** Has the board start a game later. */
function startsLater(scene: Scene, game: string, ms: number): void {
  const listed = scene.listed(game);
  Object.assign(listed, { start: String(Number(listed.start) + ms / SECOND) });
}

/** Every file under a bench's home, by its path, with its text and the time of its last change. */
const filesIn = ({ bench }: Scene): Record<string, string> =>
  Object.fromEntries(
    readdirSync(bench.home, { recursive: true })
      .map((name) => join(bench.home, String(name)))
      .filter((path) => statSync(path).isFile())
      .map((path) => [path, `${statSync(path).mtimeMs} ${readFileSync(path, 'utf8')}`]),
  );

const FREE = { release: (): void => undefined };
/** Whether a lock is one of the days: the one of the sum, on their folder, or the one of what is told, on a file in it. */
const isOfDay = (path: string): boolean => [path, dirname(path)].some((each) => basename(each) === 'days');

/** The lock of the day as another run holds it for a time from now on. `atFirst` is done when it is first found held. */
function heldFor(scene: Scene, ms: number, atFirst = (): void => undefined): Pick<AskWorld, 'lock'> {
  const end = scene.now + ms;
  let isFound = false;
  return {
    lock: (path) => {
      if (!isOfDay(path) || scene.now >= end) return FREE;
      if (!isFound) atFirst();
      isFound = true;
      return 'busy';
    },
  };
}

/** A command that a person starts by hand: what it gets from outside, and what one run of it showed. */
interface ByHand {
  say: (line: string) => void;
  ask: (question: string) => Promise<string | null>;
  isTerminal: boolean;
  clock: () => number;
  pause: (ms: number) => Promise<void>;
  lock: AskWorld['lock'];
  dayCap: string;
}
type Command = (argv: readonly string[], world: ByHand) => Promise<number>;
interface Shown {
  code: number;
  text: string;
}

/** Runs a command of the day in this process, with one line typed to it. */
async function byHand(scene: Scene, file: string, name: string, argv: string[], { typed = null, isTerminal = true, cap = STANDING_CAP }: { typed?: string | null; isTerminal?: boolean; cap?: number } = {}): Promise<Shown> {
  const { [name]: command }: Record<string, Command> = await import(`./${file}.js`);
  const lines: string[] = [];
  const world: ByHand = {
    say: (line) => lines.push(line),
    ask: async (question) => {
      lines.push(question);
      return typed;
    },
    isTerminal,
    clock: () => scene.bench.clock(),
    pause: pausesOn(scene),
    lock: () => FREE,
    ...capFile(scene, cap),
  };
  const code = await scene.bench.within(() => (command ?? assert.fail(`${file} has no ${name}`))(argv, world));
  return { code, text: lines.join('\n') };
}

const WORD = 'raise';
const raise = (scene: Scene, usd: number, over: { day?: string; typed?: string | null; isTerminal?: boolean; cap?: number } = {}): Promise<Shown> =>
  byHand(scene, 'raiseDayCapMain', 'runRaiseDayCap', ['--day', over.day ?? DAY, '--usd', String(usd)], { typed: WORD, ...over });
const dayCost = (scene: Scene, cap = STANDING_CAP): Promise<Shown> => byHand(scene, 'dayCostMain', 'runDayCost', [], { cap });

test('a call goes out where the sum of the day and its reserve just fit the cap, and not where they are a millionth over it', async () => {
  const spent = 5 * DOLLAR;
  const reserve = await firstReserve();
  const calls: number[] = [];
  for (const cap of [spent + reserve, spent + reserve - LEAST]) {
    await useTotals(async (scene) => {
      await spends(scene, spent);
      calls.push((await run(scene, { cap })).sent.length);
    });
  }
  assert.deepEqual(calls, [1, 0]);
});

/** Two asks that have one cap: the one that costs, and the one that comes after it. */
const ONE_PURSE: Record<string, [Asked, Asked]> = {
  'another entrant and another game': [OTHER, {}],
  'another entrant for the same game': [{ entrant: PLAIN }, {}],
  'the same entrant for another game': [{ game: CANADIENS }, {}],
  'a trial before an ask that is none': [{ extra: ['--trial'] }, {}],
  'an ask before a trial': [{}, { extra: ['--trial'] }],
};
for (const [name, [first, second]] of Object.entries(ONE_PURSE)) {
  test(`one cap is over all calls of a day: ${name}`, async () => {
    const spent = 5 * DOLLAR;
    const reserve = await firstReserve(second);
    const calls: number[] = [];
    for (const cap of [spent + reserve, spent + reserve - LEAST]) {
      await useTotals(async (scene) => {
        await spends(scene, spent, first);
        calls.push((await run(scene, { ...second, cap })).sent.length);
      });
    }
    assert.deepEqual(calls, [1, 0]);
  });
}

for (const entrant of [SEARCH, PLAIN]) {
  test(`the reserve of each call is on the disk before it goes out, and is the most of its own request, with a cost that is not known yet: ${entrant}`, () =>
    useTotals(async (scene) => {
      const seen: unknown[] = [];
      const { sent } = await run(scene, {
        entrant,
        thinks: () => {
          const last = marketIn(scene, { entrant })?.calls?.at(-1);
          seen.push([last?.reserve, last?.cost, callsOf(scene)]);
        },
        gives: faulted(PISTONS),
      });
      assert.deepEqual(seen, sent.map((request, index) => [reserveOf(request), null, index + 1]));
    }));
}

test('two runs at the same moment never both take the last room: one call goes out, and the other ask is held', async () => {
  const cap = Math.max(await firstReserve({ entrant: SEARCH }), await firstReserve({ entrant: PLAIN }));
  await useTotals(async (scene) => {
    let answerNow = (): void => undefined;
    const waits = new Promise<void>((resolve) => (answerNow = resolve));
    let bothAreOut = (): void => undefined;
    const twoCalls = new Promise<void>((resolve) => (bothAreOut = resolve));
    const { call, sent } = provider(answerTo(PISTONS, ['total']));
    const answersLater: Call = async (text, key) => {
      const came = await call(text, key);
      if (sent.length > 1) bothAreOut();
      await waits;
      return came;
    };
    const both = [SEARCH, PLAIN].map((entrant) => run(scene, { entrant, cap, over: { call: answersLater } }));
    await Promise.race([...both, twoCalls]);
    answerNow();
    await Promise.all(both);
    assert.equal(sent.length, 1);
  });
});

const NEVER_CONNECTED = { status: null, id: null, body: '', broken: 'a made-up end', isConnected: false };
const BROKE_OFF = { ...NEVER_CONNECTED, isConnected: true };
const PROVIDER_ERROR = { status: 529 };

/** Calls whose cost the provider does not say, and whether each counts as its reserve or as nothing. */
const NO_COST: Record<string, { came: Partial<Came>; isCounted: boolean }> = {
  'a call that broke off counts as its reserve': { came: BROKE_OFF, isCounted: true },
  'an error of the provider counts as its reserve': { came: PROVIDER_ERROR, isCounted: true },
  'a call that never connected counts as nothing': { came: NEVER_CONNECTED, isCounted: false },
};
for (const [name, { came, isCounted }] of Object.entries(NO_COST)) {
  test(`a cost that is not known: ${name}`, async () => {
    const failing = { ...OTHER, gives: () => came };
    const failed = sumOf((await requestsOf(failing)).map(reserveOf));
    const room = (isCounted ? failed : 0) + (await firstReserve());
    const calls: number[] = [];
    for (const cap of [room, room - LEAST]) {
      await useTotals(async (scene) => {
        await run(scene, { ...failing, cap: Math.max(cap, failed) });
        calls.push((await run(scene, { cap })).sent.length);
      });
    }
    assert.deepEqual(calls, [1, 0]);
  });
}

test('a call that costs more than its reserve counts whole: the day stands over the cap, and no further call goes out', async () => {
  const cap = await firstReserve();
  await useTotals(async (scene) => {
    const over = await run(scene, { cap, costs: 3 * cap });
    const next = await run(scene, { ...OTHER, cap });
    assert.deepEqual([over.code, over.sent.length, next.sent.length], [0, 1, 0]);
  });
});

test('at the cap an answer that came is still settled and its entry written, and the rules still write theirs, with no call', () =>
  Scene.use(async (scene) => {
    scene.only(PISTONS, 'total');
    let copy: Board | undefined;
    scene.blocked = (board) => (copy ??= board);
    const first = await run(scene, { thinks: () => scene.passes(3 * MINUTE) });
    scene.blocked = null;
    await spends(scene, STANDING_CAP, { ...OTHER, extra: ['--trial'], game: PISTONS });
    const second = await run(scene, { entrant: PLAIN });
    const last = await run(scene);
    const { code } = await scene.bench.run(['--every-open-game']);
    const rules = Object.keys(scene.bench.entries()).filter((file) => file.startsWith('baseline-'));
    assert.deepEqual([first.sent.length, second.sent.length, last.sent.length, scene.entry(PISTONS, 'total') !== null, code, rules.length > 0], [1, 0, 0, true, 0, true]);
  }));

test("an ask that the cap holds back is none of its market's two calls, and goes out once the next day has begun", () =>
  useTotals(async (scene) => {
    startsLater(scene, PISTONS, A_DAY);
    await spends(scene, STANDING_CAP);
    const held = await run(scene, { gives: faulted(PISTONS) });
    scene.passes(TO_LATE_EVENING);
    const stillHeld = await run(scene, { gives: faulted(PISTONS) });
    scene.passes(OVER_MIDNIGHT);
    const later = await run(scene, { gives: faulted(PISTONS) });
    assert.deepEqual([held.sent.length, stillHeld.sent.length, later.sent.length], [0, 0, 2]);
  }));

test('a held ask whose game starts has no pick, and one public record of it says that the cap held it', () =>
  useTotals(async (scene) => {
    await spends(scene, STANDING_CAP);
    const isHeld = await run(scene);
    assert.deepEqual([isHeld.sent.length, (marketIn(scene)?.held ?? null) !== null, scene.records().length], [0, true, 1]);
    scene.passes(6 * HOUR);
    const sent = [(await run(scene)).sent.length, (await run(scene)).sent.length];
    const withNoTry = scene.records().filter(({ tries }) => tries.length === 0);
    assert.deepEqual([sent, withNoTry.map(({ notAgain, answer }) => [notAgain, answer.said]), marketIn(scene)?.closed?.how], [[0, 0], [['cap', null]], 'no pick']);
    assert.equal(scene.entry(PISTONS, 'total'), null);
  }));

test('a second call that the cap holds back: the record of the first says so, and the next day the market is asked once, from the first request', async () => {
  const setsLater = (scene: Scene): void => startsLater(scene, PISTONS, A_DAY);
  const cap = await firstReserve({}, setsLater);
  await useTotals(async (scene) => {
    setsLater(scene);
    const first = await run(scene, { cap, costs: cap, gives: faulted(PISTONS) });
    const [record] = scene.records();
    assert.deepEqual([first.sent.length, record?.tries.length, record?.notAgain], [1, 1, 'cap']);
    scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
    const next = await run(scene, { cap });
    assert.deepEqual([next.code, next.sent.map(({ body }) => body.messages.length), scene.entry(PISTONS, 'total') !== null], [0, [1], true]);
    assert.equal(scene.records().at(-1)?.after, record?.sha256);
  });
});

test('a stop at any step around a second call that the cap holds back: two calls at most go out, and the ask that follows names the record that says cap', async () => {
  const setsLater = (scene: Scene): void => startsLater(scene, PISTONS, A_DAY);
  const cap = await firstReserve({}, setsLater);
  let named = 0;
  for (let step = 1, isStopped = true; isStopped; step += 1) {
    await useTotals(async (scene) => {
      setsLater(scene);
      let calls = 0;
      const thinks = (): void => {
        calls += 1;
      };
      const asked: Asked = { cap, costs: cap, thinks, gives: faulted(PISTONS) };
      isStopped = await stoppedAt(step, () => run(scene, asked));
      await run(scene, asked);
      scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
      await run(scene, { cap, thinks });
      const records = scene.records();
      const held = records.filter(({ notAgain }) => notAgain === 'cap');
      const isNamed = held.every(({ sha256 }) => records.some(({ after }) => after === sha256));
      assert.deepEqual([calls <= 2, isNamed], [true, true], `stopped at step ${step}: ${calls} calls`);
      named += held.length;
    });
  }
  assert.ok(named > 1, 'no stop came around a held call');
});

/** The two parts of a day's sum, as they are said wherever the sum is. */
const partsWords = (known: string, reserve: string, calls: string): string =>
  `Of that, ${known} is known as a cost, and ${reserve} is the reserve of ${calls} whose cost is not known.`;

/** What is said of a day under a cap that it has reached: the asks that wait, and how a person raises it. */
const stopWords = (waits: readonly string[], raisesTo: number): string[] => [
  `No further call goes out to a model on this day under this cap. ${waits.length} ${waits.length === 1 ? 'ask waits' : 'asks wait'}, and the first of their games starts Sun 12/27, 7:00 PM ET:`,
  ...waits.map((each) => `- ${each}`),
  'An ask whose game starts while it waits gets no pick. Answers that came are kept. Entries, the baselines and the recording go on.',
  'To raise the cap for Sun 12/27 alone, type this line here, and then the word that it asks for:',
  `yarn -s raise-day-cap --day ${DAY} --usd ${raisesTo}`,
  'Any sum above $200.00 can stand there. From midnight Eastern the cap is $200.00 again, for the new day.',
];

/** What is said once, when the cap is first reached and every cost is known. */
const tripWords = (stands: string, cap: string, next: string, waits: readonly string[], raisesTo: number): string[] => [
  `The cap on what a day's asks cost is reached. On Sun 12/27, 1:33 PM ET the day stood at ${stands} of ${cap}, and the next call could cost ${next}. Sun 12/27 stands at ${stands} of ${cap} now.`,
  partsWords(stands, '$0.00', '0 calls'),
  ...stopWords(waits, raisesTo),
];

/** What the next run does with an ask that waits, as it is said wherever a cap that was reached holds no more. */
const RESUMES = 'The next run asks what waits, where the cap of its day has room, the game has not started and nothing else holds the ask back.';
const waitingFor = (entrant: string): string[] => ['spread', 'total'].map((market) => `the ${market} of game ${PISTONS} for ${entrant}`);

test('the operator is told once, in plain words; a later run says one line for each ask that it newly holds, and none for one that was held before', () =>
  Scene.use(async (scene) => {
    scene.only(CANADIENS, 'total');
    await spends(scene, 19_930 * CENT);
    const next = dollars(await firstReserve());
    const said: string[][] = [];
    for (const entrant of [SEARCH, SEARCH, PLAIN, PLAIN]) {
      scene.passes(MINUTE);
      said.push((await run(scene, { entrant })).err);
    }
    const newly = waitingFor(PLAIN).map((each) => `One more ask was held back on Sun 12/27: ${each}.`);
    assert.deepEqual(said, [tripWords('$199.30', '$200.00', next, waitingFor(SEARCH), 250), [], newly, []]);
  }));

test('the operator is told again when the cap that was raised is reached too', () =>
  useTotals(async (scene) => {
    await spends(scene, 19_930 * CENT);
    await run(scene);
    await raise(scene, 200.4);
    const { sent, err } = await run(scene);
    assert.deepEqual([sent.length, err.some((line) => line.includes('$199.30 of $200.40')), err.some((line) => line.endsWith('--usd 250.40'))], [0, true, true]);
  }));

test('a raise by hand lets a held ask out on its day alone, and on the next day the standing cap holds again', () =>
  useTotals(async (scene) => {
    for (const game of [PISTONS, CANADIENS]) startsLater(scene, game, A_DAY);
    await spends(scene, STANDING_CAP);
    const held = await run(scene);
    const { code } = await raise(scene, 260);
    const raised = await run(scene);
    scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
    await spends(scene, STANDING_CAP, { entrant: PLAIN });
    const dayAfter = await run(scene, { game: CANADIENS });
    assert.deepEqual([held.sent.length, code, raised.sent.length, dayAfter.sent.length], [0, 0, 1, 0]);
  }));

/** Ways to start a raise that raise nothing. */
const NO_RAISE: Record<string, { usd?: number; day?: string; typed?: string | null; isTerminal?: boolean }> = {
  'another word': { typed: 'yes' },
  'no word': { typed: null },
  'a word that does not come from a terminal': { isTerminal: false },
  'the day after': { day: NEXT_DAY },
  'the day before': { day: '2026-12-26' },
  'a sum below the standing cap': { usd: 199 },
  'no sum of money': { usd: Number.NaN },
  'a sum of more dollars than a file can hold exactly': { usd: 10_000_000_000 },
};
for (const [name, { usd = 260, ...over }] of Object.entries(NO_RAISE)) {
  test(`nothing is raised by ${name}: the command says so, writes nothing, and the ask stays held`, () =>
    useTotals(async (scene) => {
      await spends(scene, STANDING_CAP);
      await run(scene);
      const before = filesIn(scene);
      const { code, text } = await raise(scene, usd, over);
      assert.deepEqual([code, text.length > 0, filesIn(scene)], [1, true, before]);
      assert.equal((await run(scene)).sent.length, 0);
    }));
}

for (const { sums, calls } of [{ sums: [260, 210], calls: 0 }, { sums: [210, 260], calls: 1 }]) {
  test(`a second raise on one day takes the place of the first and is no second cap: $${sums.join(', then $')}`, () =>
    useTotals(async (scene) => {
      await spends(scene, 220 * DOLLAR);
      for (const usd of sums) assert.equal((await raise(scene, usd)).code, 0);
      assert.equal((await run(scene)).sent.length, calls);
    }));
}

/** Ways in which what a day's sum is read from can be lost. Each leaves the other file as it is. */
const LOST: Record<string, { path: (scene: Scene) => string; text: string | null }> = {
  "the file of the call's market is gone": { path: (scene) => marketFile(scene, OTHER), text: null },
  "the file of the call's market is cut off": { path: (scene) => marketFile(scene, OTHER), text: '{"version":' },
  "the file of the call's market is empty": { path: (scene) => marketFile(scene, OTHER), text: '' },
  "the day's file is gone": { path: dayFile, text: null },
  "the day's file is cut off": { path: dayFile, text: '{"version":' },
  "the day's file is empty": { path: dayFile, text: '' },
};
for (const [name, { path, text }] of Object.entries(LOST)) {
  test(`a fault in what the sum is read from never opens room, and nothing is removed: ${name}`, async () => {
    const spent = 5 * DOLLAR;
    const cap = spent + (await firstReserve()) - LEAST;
    await useTotals(async (scene) => {
      await spends(scene, spent);
      const file = path(scene);
      const wasThere = existsSync(file);
      mkdirSync(dirname(file), { recursive: true });
      if (text === null) rmSync(file, { force: true });
      else writeFileSync(file, text);
      assert.deepEqual([(await run(scene, { cap })).sent.length, wasThere], [0, true]);
      const left = Object.values(filesIn(scene)).map((each) => each.slice(each.indexOf(' ') + 1));
      assert.ok(text === null || left.includes(text), 'the file that cannot be read is not kept');
    });
  });
}

test('where the sum cannot be bounded at all no call goes out, the ask is held, and the operator is told', async () => {
  const faults: ((scene: Scene) => void)[] = [
    (scene) => {
      mkdirSync(scene.bench.home, { recursive: true });
      writeFileSync(daysFolder(scene), 'a file in the place of the folder');
    },
    (scene) => mkdirSync(dayFile(scene), { recursive: true }),
  ];
  for (const breaks of faults) {
    await useTotals(async (scene) => {
      breaks(scene);
      const { code, sent, err } = await run(scene);
      const isHeld = (marketIn(scene)?.held ?? null) !== null;
      assert.deepEqual([code, sent.length, isHeld, err.some((line) => line.includes('cannot be held against the cap') && line.includes('days'))], [1, 0, true, true]);
    });
  }
});

test("a day's file that cannot be opened is said in plain words by the reading of the day and by the raise, which raises nothing", () =>
  useTotals(async (scene) => {
    mkdirSync(dayFile(scene), { recursive: true });
    for (const shows of [() => dayCost(scene), () => raise(scene, 260)]) {
      const { code, text } = await shows();
      assert.deepEqual([code, text.includes('days') && text.includes('cannot be used')], [1, true], text);
    }
  }));

test('a call counts on the Eastern day on which it went out, also when its answer comes after midnight', () =>
  useTotals(async (scene) => {
    startsLater(scene, PISTONS, A_DAY);
    startsLater(scene, CANADIENS, A_DAY);
    scene.passes(TO_LATE_EVENING);
    await spends(scene, STANDING_CAP, { ...OTHER, thinks: () => scene.passes(OVER_MIDNIGHT) });
    const { sent } = await run(scene);
    assert.deepEqual([sent.length, callsOf(scene, DAY), callsOf(scene, NEXT_DAY)], [1, 1, 1]);
  }));

test('a clock that is set back over midnight does not open the day before again: the time of the read says which day it is', () =>
  useTotals(async (scene) => {
    startsLater(scene, PISTONS, A_DAY);
    startsLater(scene, CANADIENS, A_DAY);
    scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
    await spends(scene, STANDING_CAP);
    scene.skew = -HOUR;
    const { sent } = await run(scene);
    assert.deepEqual([sent.length, callsOf(scene, DAY), callsOf(scene, NEXT_DAY)], [0, 0, 1]);
  }));

test('never a call that the day does not count, over a stop at any step: with room for one call, one at most goes out', async () => {
  const cap = await firstReserve();
  for (let step = 1, isStopped = true; isStopped; step += 1) {
    await useTotals(async (scene) => {
      let calls = 0;
      const thinks = (): void => {
        calls += 1;
      };
      const asked: Asked = { cap, costs: cap, thinks };
      isStopped = await stoppedAt(step, () => run(scene, asked));
      const rows = marketIn(scene)?.calls?.length ?? 0;
      assert.ok(rows <= callsOf(scene), `stopped at step ${step}: the file of the market has a call that the one of the day has not`);
      await run(scene, asked);
      await run(scene, { ...asked, entrant: PLAIN });
      assert.ok(calls <= 1, `stopped at step ${step}: ${calls} calls`);
    });
  }
});

test('a model with no published price gets no call, which is said, and its ask is not held at the cap', () =>
  useTotals(async (scene) => {
    const { code, sent, err } = await run(scene, { over: { prices: {} } });
    assert.deepEqual([code, sent.length, err.filter((line) => line.includes(MODEL) && line.includes('prices/models.json')).length], [1, 0, 1]);
    assert.equal(err.some((line) => line.includes('is reached')), false);
  }));

test('two calls of one market that went out in the same millisecond both count, each at its own cost', () =>
  useTotals(async (scene) => {
    const costs = [70 * DOLLAR, 90 * DOLLAR];
    let made = 0;
    const gives = (turn: Turn): Partial<Came> => ({ body: streamCosting(faulted(PISTONS)(turn), costs[made++]) });
    const { sent } = await run(scene, { gives });
    const times = marketIn(scene)?.calls?.map(({ at }) => at) ?? [];
    assert.deepEqual([sent.length, times.length, new Set(times).size], [2, 2, 1]);
    const { text } = await dayCost(scene);
    assert.ok(text.includes('stands at $160.00 of $200.00'), text);
  }));

const ofRepo = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the standing cap is $200, in one file of the repo', () => {
  assert.deepEqual(JSON.parse(ofRepo('operations/day-cap.json')), { usd: 200 });
});

test('the pages say what the code does: the cap of its file, the room for a search, the two commands of the day, how a closed trial is set aside, and that no timer may start ask yet', () => {
  const { usd } = JSON.parse(ofRepo('operations/day-cap.json')) as { usd: number };
  const { scripts } = JSON.parse(ofRepo('package.json')) as { scripts: Record<string, string> };
  assert.deepEqual([scripts['raise-day-cap'], scripts['day-cost']], ['tsx src/raiseDayCapMain.ts', 'tsx src/dayCostMain.ts']);
  const facts = [`$${usd}`, '`yarn -s raise-day-cap', '`yarn -s day-cost`', 'no timer may start it yet'];
  const pages = {
    'docs/ASK.md': [...facts, `one cap: $${usd}`, `${SEARCH_ROOM.toLocaleString('en-US')} tokens`, `add \`${SET_ASIDE}\` to the end of its name`],
    'README.md': facts,
  };
  for (const [page, said] of Object.entries(pages)) {
    const text = ofRepo(page).replaceAll(/\s+/g, ' ');
    assert.deepEqual(said.filter((fact) => !text.includes(fact)), [], page);
  }
});

for (const text of ['', '{}', '{"usd":"200"}', '{"usd":0}', '{"usd":-200}', '{"usd":null}', '{"usd":200,"lab":50}']) {
  test(`no call goes out under a cap's file of another form: ${text === '' ? 'an empty one' : text}`, () =>
    useTotals(async (scene) => {
      const { code, sent, err } = await run(scene, { capText: text });
      assert.deepEqual([code, sent.length, err.some((line) => line.includes('cap'))], [1, 0, true]);
    }));
}

test('the day can be read at any time, also while a call is out: its sum, its cap, the calls that are out and the asks that wait. Nothing is written, and the board is not read', () =>
  useTotals(async (scene) => {
    const shown: Shown[] = [];
    const looks = async (): Promise<void> => {
      const [files, { length }] = [filesIn(scene), scene.bench.requests];
      shown.push(await dayCost(scene));
      assert.deepEqual([filesIn(scene), scene.bench.requests.length], [files, length]);
    };
    await looks();
    let reserve = 0;
    const thinks = async (request: Sent): Promise<void> => {
      reserve = reserveOf(request);
      await looks();
    };
    await spends(scene, 19_930 * CENT, { ...OTHER, thinks });
    await run(scene);
    await looks();
    const parts = [
      ['$0.00', '$200.00', partsWords('$0.00', '$0.00', '0 calls')],
      [partsWords('$0.00', dollars(reserve), '1 call'), '1 call is out'],
      ['$200.00', partsWords('$199.30', '$0.00', '0 calls'), `the total of game ${PISTONS} for ${SEARCH}`],
    ];
    assert.deepEqual(shown.map(({ code, text }, index) => [code, (parts[index] ?? []).filter((part) => !text.includes(part))]), parts.map(() => [0, []]));
  }));

test('an outage can be told from spending: the words of the trip and the reading of the day both say what is known as a cost and what is a reserve', () =>
  useTotals(async (scene) => {
    const known = 19_865 * CENT;
    const failing = { ...OTHER, gives: () => PROVIDER_ERROR };
    const reserve = await firstReserve(failing);
    await spends(scene, known, { entrant: PLAIN, extra: ['--trial'] });
    await run(scene, failing);
    const { sent, err } = await run(scene);
    const { text } = await dayCost(scene);
    const parts = partsWords(dollars(known), dollars(reserve), '1 call');
    const stands = `stands at ${dollars(known + reserve)} of $200.00`;
    assert.deepEqual([sent.length, err.some((line) => line.includes(stands)), err.includes(parts), text.includes(parts)], [0, true, true, true]);
  }));

test('midnight between the two calls of one ask: each counts on its own day, and the second has the room of the new one', async () => {
  const setsLate = (scene: Scene): void => {
    startsLater(scene, PISTONS, A_DAY);
    scene.passes(TO_LATE_EVENING);
  };
  const cap = await firstReserve({}, setsLate);
  await useTotals(async (scene) => {
    setsLate(scene);
    const { sent } = await run(scene, { cap, costs: cap, gives: faulted(PISTONS), thinks: () => scene.passes(OVER_MIDNIGHT) });
    assert.deepEqual([sent.length, callsOf(scene, DAY), callsOf(scene, NEXT_DAY)], [2, 1, 1]);
  });
});

test('the day of a call is fixed under the lock: midnight between that step and the call moves it to no other day, and its record has the same time', () =>
  useTotals(async (scene) => {
    startsLater(scene, PISTONS, A_DAY);
    scene.passes(TO_LATE_EVENING);
    let isOver = false;
    const release = (): void => {
      if (!isOver) scene.passes(OVER_MIDNIGHT);
      isOver = true;
    };
    const { sent } = await run(scene, { over: { lock: (path) => (isOfDay(path) ? { release } : FREE) } });
    const at = Date.parse(marketIn(scene)?.calls?.[0]?.at ?? '');
    assert.deepEqual([sent.length, isOver, at < MIDNIGHT, callsOf(scene, DAY), callsOf(scene, NEXT_DAY)], [1, true, true, 1, 0]);
    assert.equal(scene.records()[0]?.tries[0]?.at, Math.floor(at / SECOND));
  }));

test('the wait for the lock goes over midnight: the call counts on the new day, and has its room', () =>
  useTotals(async (scene) => {
    for (const game of [PISTONS, CANADIENS]) startsLater(scene, game, A_DAY);
    scene.passes(TO_LATE_EVENING);
    await spends(scene, STANDING_CAP);
    const { sent } = await run(scene, { over: heldFor(scene, 2 * MINUTE) });
    assert.deepEqual([sent.length, callsOf(scene, DAY), callsOf(scene, NEXT_DAY)], [1, 1, 1]);
  }));

/** How long another run holds the lock of the day, and how many lines are said of the wait. */
const HELD_UP = [
  { ms: 9 * SECOND, lines: 0 },
  { ms: 25 * SECOND, lines: 2 },
  { ms: 20 * MINUTE, lines: 2 },
];

test('no time alone skips an ask: a run waits for the lock of the day as long as another one holds it, says so once after 10 seconds, and says at the end how long it was', async () => {
  for (const { ms, lines } of HELD_UP) {
    await useTotals(async (scene) => {
      const { code, sent, err } = await run(scene, { over: heldFor(scene, ms) });
      const said = err.filter((line) => line.includes('the lock'));
      assert.deepEqual([code, sent.length, said.length], [0, 1, lines], `held for ${ms / SECOND} seconds`);
      if (lines === 0) return;
      assert.equal(said[0], "This run has waited since Sun 12/27, 1:32 PM ET for the lock of the day's sum, which another run holds. It waits on.");
      const [, seconds] = /^It has the lock now, after (\d+) seconds\.$/.exec(said[1] ?? '') ?? [];
      assert.ok(Math.abs(Number(seconds) - ms / SECOND) <= 2, said[1] ?? 'no line says how long the wait was');
    });
  }
});

test('never a question at a number that a wait for the lock has made too old: the board is read again, and the one call is at the number that then stands', () =>
  useTotals(async (scene) => {
    const before = scene.shown(PISTONS, 'total');
    const over = heldFor(scene, 20 * MINUTE, () => scene.moves(PISTONS, 'total'));
    const { code, sent } = await run(scene, { over });
    const now = scene.shown(PISTONS, 'total');
    assert.notDeepEqual(now, before, 'the number did not move, so the run did not wait');
    assert.deepEqual([code, sent.length, numberIn(scene.entry(PISTONS, 'total') ?? {})], [0, 1, numberIn(now)]);
  }));

test('a game that starts while a run waits for the lock gets no call, and the day counts none', () =>
  useTotals(async (scene) => {
    scene.passes(TO_NEAR_THE_START);
    const { sent } = await run(scene, { over: heldFor(scene, 2 * MINUTE) });
    assert.deepEqual([sent.length, callsOf(scene), marketIn(scene)?.calls ?? []], [0, 0, []]);
  }));

test("the locks are taken in one order, the market's and then the day's, and the day's is given back before the call goes out", () =>
  useTotals(async (scene) => {
    const steps: string[] = [];
    const lock: AskWorld['lock'] = (path) => {
      const name = path === daysFolder(scene) ? 'the day' : 'the market';
      steps.push(`takes ${name}`);
      return { release: () => steps.push(`gives back ${name}`) };
    };
    const thinks = (): void => {
      steps.push('calls');
    };
    await run(scene, { thinks, over: { lock } });
    assert.deepEqual(steps.slice(0, 4), ['takes the market', 'takes the day', 'gives back the day', 'calls']);
  }));

/** Damages files that are there, each with a text of its own. */
function damages(...paths: string[]): void {
  for (const [index, path] of paths.entries()) {
    assert.ok(existsSync(path), `${path} is not there`);
    writeFileSync(path, `{"damaged":${index}`);
  }
}

/** A sum as a raise takes it: in dollars, with a part of a cent left out. */
const typed = (sum: number): number => Math.floor(sum / CENT) / 100;

/** A standing cap that leaves the case to say by a raise how much room there is. */
const SMALL = { cap: DOLLAR };

test("a day's file and a market's file that are both damaged never open room: the market counts two calls at their most, and nothing is removed", async () => {
  const next = await firstReserve();
  const least = await firstReserve(OTHER);
  const calls: number[] = [];
  for (const room of [2 * least + next, 20 * DOLLAR]) {
    await useTotals(async (scene) => {
      await spends(scene, LITTLE);
      damages(dayFile(scene), marketFile(scene, OTHER));
      const { code } = await raise(scene, typed(room), SMALL);
      calls.push((await run(scene, SMALL)).sent.length);
      const left = Object.values(filesIn(scene)).filter((text) => text.includes('{"damaged":'));
      assert.deepEqual([code, left.length], [0, 2]);
    });
  }
  assert.deepEqual(calls, [0, 1]);
});

/** What a run says beside the one market that a board of totals has for it. */
const onTotal = ({ err }: Run): string[] => err.filter((line) => !line.startsWith('The spread is not asked: '));

/** An answer that is no answer, and so long that the request which sends it back is taken to cost more than two usual calls. */
const LONG_ANSWER = 'x'.repeat(1_000_000);

/** Has a market make its two calls, of which the second sends a very long answer back and has no known cost. Its reserve comes back. */
async function makesLongCall(scene: Scene): Promise<number> {
  const { sent } = await run(scene, { ...OTHER, cap: NO_LIMIT, costs: LITTLE, gives: ({ number }) => (number === 1 ? LONG_ANSWER : PROVIDER_ERROR) });
  assert.equal(sent.length, 2, 'the long answer was not sent back');
  return reserveOf(sent[1] ?? assert.fail());
}

test('a market whose calls can be read nowhere counts at the most that any call ever stood at, also where that was a very long request', async () => {
  const next = await firstReserve();
  const calls: number[] = [];
  for (const longCalls of [1, 2]) {
    await useTotals(async (scene) => {
      const long = await makesLongCall(scene);
      damages(dayFile(scene), marketFile(scene, OTHER));
      const { code } = await raise(scene, typed(longCalls * long + next + CENT), SMALL);
      calls.push((await run(scene, SMALL)).sent.length);
      assert.equal(code, 0);
    });
  }
  assert.deepEqual(calls, [0, 1]);
});

test('where the most that a call ever stood at cannot be read, a call that needs it has no bound: none goes out, the raise raises nothing, and both say why. Other days go on', async () => {
  const mostIn = (scene: Scene): string => join(daysFolder(scene), 'most.json');
  await useTotals(async (scene) => {
    await makesLongCall(scene);
    damages(mostIn(scene), dayFile(scene), marketFile(scene, OTHER));
    const { sent, err } = await run(scene);
    const { code, text } = await raise(scene, 900);
    assert.deepEqual([sent.length, code, err.some((line) => line.includes('cannot be held against the cap') && line.includes('days/most.json')), text.includes('days/most.json')], [0, 1, true, true]);
  });
  await useTotals(async (scene) => {
    await makesLongCall(scene);
    damages(mostIn(scene));
    assert.equal((await run(scene)).sent.length, 1);
  });
});

/** A cost far above what its call was taken to cost. It leaves no room for a further one. */
const FAR_ABOVE = 19_950 * CENT;

for (const [name, path] of Object.entries({ "its market's file": (scene: Scene) => marketFile(scene, OTHER), "the day's file": (scene: Scene) => dayFile(scene) })) {
  test(`a cost above the reserve of its call is not forgotten, over a stop at any step and then the loss of ${name}`, async () => {
    let known = 0;
    for (let step = 1, isStopped = true; isStopped; step += 1) {
      await useTotals(async (scene) => {
        isStopped = await stoppedAt(step, () => run(scene, { ...OTHER, costs: FAR_ABOVE }));
        const inDay = readIfThere<DayFile>(dayFile(scene))?.calls[0]?.most;
        const inMarket = marketIn(scene, OTHER)?.calls?.[0]?.cost;
        if (inDay !== FAR_ABOVE && inMarket !== FAR_ABOVE) return;
        known += 1;
        damages(path(scene));
        assert.equal((await raise(scene, STANDING_CAP / DOLLAR)).code, 0);
        assert.equal((await run(scene)).sent.length, 0, `stopped at step ${step}`);
      });
    }
    assert.ok(known > 1, 'no stop came after the cost was known');
  });
}

for (const [name, costs] of Object.entries({ 'far below its reserve': LITTLE, 'far above its reserve': FAR_ABOVE })) {
  test(`one write that fails, at any step, never makes the day count less than its call cost: a cost ${name}`, async () => {
    const next = await firstReserve();
    let called = 0;
    for (let step = 1, isReached = true; isReached; step += 1) {
      await useTotals(async (scene) => {
        let calls = 0;
        const thinks = (): void => {
          calls += 1;
        };
        isReached = await failsAt(step, () => run(scene, { ...OTHER, costs, thinks }));
        called += calls;
        const cap = calls * costs + next - LEAST;
        assert.equal((await run(scene, { cap })).sent.length, 0, `the write of step ${step} failed`);
      });
    }
    assert.ok(called > 1, 'no write failed around a call');
  });
}

/** Each file that a day's sum is read from or made anew from. */
const OF_THE_SUM: Record<string, (scene: Scene) => string> = {
  "the day's file": (scene) => dayFile(scene),
  "the market's file": (scene) => marketFile(scene, OTHER),
  'the most that a call ever stood at': (scene) => join(daysFolder(scene), 'most.json'),
};
for (const [name, path] of Object.entries(OF_THE_SUM)) {
  test(`one file that is lost or damaged, while a call is out or after it, never makes the day count less than the call cost: ${name}`, async () => {
    const next = await firstReserve();
    for (const text of [null, '', '{"version":']) {
      for (const isOut of [true, false]) {
        await useTotals(async (scene) => {
          const breaks = (): void => {
            if (text === null) rmSync(path(scene), { force: true });
            else writeFileSync(path(scene), text);
          };
          await spends(scene, FAR_ABOVE, { ...OTHER, thinks: () => (isOut ? breaks() : undefined) });
          if (!isOut) breaks();
          const { sent } = await run(scene, { cap: FAR_ABOVE + next - LEAST });
          assert.equal(sent.length, 0, `${text === null ? 'lost' : `with the text ${JSON.stringify(text)}`} ${isOut ? 'while the call was out' : 'after it'}`);
        });
      }
    }
  });
}

/**
 * Runs one entrant twice for one game at the same time, each time with one call: the second call goes out while the first is
 * out. `isFirstBack` says which one comes back first. This acts out a lock whose file was lost under the first run: the second
 * run is given a free one. No file is removed here, since a file that a run holds open does not go in the same way on Windows
 * and on Linux.
 */
async function runsBeside(scene: Scene, { first, second, isFirstBack }: { first: number; second: number; isFirstBack: boolean }): Promise<void> {
  let comesBack = (): void => undefined;
  let isOut = (): void => undefined;
  const back = new Promise<void>((resolve) => (comesBack = resolve));
  const out = new Promise<void>((resolve) => (isOut = resolve));
  const thinks = (): Promise<void> => {
    isOut();
    return back;
  };
  const one = run(scene, { cap: NO_LIMIT, costs: first, thinks });
  await out;
  scene.passes(MINUTE);
  const firstEnds = async (): Promise<void> => {
    comesBack();
    await one;
  };
  const other = await run(scene, { cap: NO_LIMIT, costs: second, thinks: () => (isFirstBack ? firstEnds() : undefined), over: { lock: () => FREE } });
  await firstEnds();
  assert.deepEqual([other.sent.length, marketIn(scene)?.calls?.length], [1, 2], 'there were not two calls at once');
}

for (const isFirstBack of [true, false]) {
  test(`two calls of one market that were out at once, since the lock's file was lost, each count at their own cost: the ${isFirstBack ? 'first' : 'second'} one is back first`, async () => {
    const next = await firstReserve(OTHER);
    const spent = LITTLE + FAR_ABOVE;
    const sent: number[] = [];
    for (const cap of [spent + next, spent + next - LEAST]) {
      await useTotals(async (scene) => {
        await runsBeside(scene, { first: LITTLE, second: FAR_ABOVE, isFirstBack });
        sent.push((await run(scene, { ...OTHER, cap })).sent.length);
      });
    }
    assert.deepEqual(sent, [1, 0]);
  });
}

const TRIAL = { ...OTHER, extra: ['--trial'] } as const;
/** The most that the calls of the day come to by its file. */
const mostIn = (scene: Scene): number => sumOf(readIfThere<DayFile>(dayFile(scene))?.calls.map(({ most }) => most) ?? []);

/** Names that a person can give the file of a closed trial to start it over. */
const BY_HAND = [`.open.json${SET_ASIDE}`, 'old.open.json', 'first try.json', '.open.json.old', '.open.json.1.aside', 'first try.lock', 'first try.new', 'first try.probe', '.open.json.lock', '.open.json.probe'];
for (const name of BY_HAND) {
  test(`the call of a trial whose file got another name by hand is found when its day is made anew: ${name}`, () =>
    useTotals(async (scene) => {
      await spends(scene, STANDING_CAP, TRIAL);
      const path = marketFile(scene, TRIAL);
      renameSync(path, name.startsWith('.') ? path.replace('.open.json', name) : join(dirname(path), name));
      rmSync(dayFile(scene));
      assert.deepEqual([(await run(scene)).sent.length, mostIn(scene)], [0, STANDING_CAP]);
    }));
}

test('each call of a trial that was set aside twice as the page says is found when its day is made anew', () =>
  useTotals(async (scene) => {
    const path = marketFile(scene, TRIAL);
    for (const name of [`${path}${SET_ASIDE}`, `${path}${SET_ASIDE}${SET_ASIDE}`]) {
      await spends(scene, STANDING_CAP / 2, TRIAL);
      renameSync(path, name);
      scene.passes(MINUTE);
    }
    rmSync(dayFile(scene));
    assert.deepEqual([(await run(scene)).sent.length, mostIn(scene)], [0, STANDING_CAP]);
  }));

test('the line that refuses a closed trial gives the ending for the name of its file, and the page gives the same one', () =>
  useTotals(async (scene) => {
    await spends(scene, LITTLE, TRIAL);
    const { sent, err } = await run(scene, TRIAL);
    const path = relative(scene.bench.home, marketFile(scene, TRIAL));
    const adds = `add \`${SET_ASIDE}\``;
    const line = `The total is not asked: its trial is closed. To start it over, set the file ${path} aside by hand: ${adds} to the end of its name, or once more where that name is taken.`;
    assert.deepEqual([sent.length, err.filter((said) => said.startsWith('The total is not asked: '))], [0, [line]]);
    const page = ofRepo('docs/ASK.md').replaceAll(/\s+/g, ' ');
    assert.deepEqual([`${adds} to the end of its name`, `${adds} once more`].filter((words) => !page.includes(words)), []);
  }));

test('a lock, a file that was begun and one that only tried the folder are no market when a day is made anew', async () => {
  const cap = await firstReserve();
  await useTotals(async (scene) => {
    const path = marketFile(scene);
    mkdirSync(dirname(path), { recursive: true });
    for (const name of [path.replace(/\.total\.open\.json$/, '.lock'), `${path}.new`, join(dirname(path), '1.probe')]) writeFileSync(name, '');
    assert.equal((await run(scene, { cap })).sent.length, 1);
  });
});

test('the file of a market that another run writes anew while a day begins adds no call to that day', async () => {
  const toNextDay = (scene: Scene): void => {
    for (const game of [PISTONS, CANADIENS]) startsLater(scene, game, A_DAY);
    scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
  };
  const cap = await firstReserve({}, toNextDay);
  await useTotals(async (scene) => {
    await spends(scene, LITTLE);
    const path = marketFile(scene, OTHER);
    writeFileSync(`${path}.new`, readFileSync(path));
    toNextDay(scene);
    assert.equal((await run(scene, { cap })).sent.length, 1);
  });
});

/** Ways in which a day reaches its cap while there is room under it for a further call, or comes to have some. */
const REACHED: Record<string, (scene: Scene) => Promise<Asked>> = {
  'the next call was too large, and a smaller one has room': async (scene) => {
    await spends(scene, 19_900 * CENT);
    assert.equal((await run(scene)).sent.length, 0);
    return { entrant: PLAIN };
  },
  'a call that was out came to less than its reserve': async (scene) => {
    await spends(scene, 19_850 * CENT, { entrant: PLAIN, game: PISTONS });
    const thinks = async (): Promise<void> => {
      assert.equal((await run(scene)).sent.length, 0);
    };
    await run(scene, { ...OTHER, costs: LITTLE, thinks });
    return {};
  },
};

/** What then becomes of the file of the day. */
const THEN: Record<string, (scene: Scene) => void> = {
  'as it is': () => undefined,
  damaged: (scene) => damages(dayFile(scene)),
  gone: (scene) => rmSync(dayFile(scene)),
};
for (const [how, reaches] of Object.entries(REACHED)) {
  for (const [name, changes] of Object.entries(THEN)) {
    test(`a day that has reached its cap stays so until a raise, with its file ${name}: ${how}`, () =>
      useTotals(async (scene) => {
        const asked = await reaches(scene);
        changes(scene);
        const before = (await run(scene, asked)).sent.length;
        const { code } = await raise(scene, 260);
        assert.deepEqual([before, code, (await run(scene, asked)).sent.length], [0, 0, 1]);
      }));
  }
}

test("a day's file that was lost stops its own day alone: the next one begins with its room, also beside a damaged file of a market", () =>
  useTotals(async (scene) => {
    for (const game of [PISTONS, CANADIENS]) startsLater(scene, game, A_DAY);
    await spends(scene, DOLLAR);
    damages(dayFile(scene), marketFile(scene, OTHER));
    const sameDay = await run(scene);
    scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
    const nextDay = await run(scene);
    assert.deepEqual([sameDay.sent.length, nextDay.sent.length], [0, 1]);
  }));

test("the operator is told once that a day's file was lost, what that does, and how to go on; the reading of the day says it too", () =>
  useTotals(async (scene) => {
    await spends(scene, 5 * DOLLAR);
    damages(dayFile(scene));
    const lost = 'The file of what the asks of Sun 12/27 cost was damaged or gone. It can have said that the day had reached its cap, so the day is taken to have reached it.';
    const [first, second] = [onTotal(await run(scene)), onTotal(await run(scene))];
    const words = [`${lost} Sun 12/27 stands at $5.00 of $200.00 now.`, partsWords('$5.00', '$0.00', '0 calls'), ...stopWords([`the total of game ${PISTONS} for ${SEARCH}`], 250)];
    assert.deepEqual([first, second, (await dayCost(scene)).text.includes(lost)], [words, [], true]);
  }));

/** The file of the lock under which a run tells the operator something. */
const isOfTelling = (path: string): boolean => basename(path) === 'tells.lock';

/** Has something happen between the trip of a run and its words: while it waits for its turn to tell. */
function beforeItTells(happens: () => Promise<unknown>): Pick<AskWorld, 'lock' | 'pause'> {
  let isDone = false;
  return {
    lock: (path) => (isOfTelling(path) && !isDone ? 'busy' : FREE),
    pause: async () => {
      isDone = true;
      await happens();
    },
  };
}

test('what is said of a trip is true when it is said: a call that settled since then is in the sum of now, and not in the one of the trip', async () => {
  const reserve = await firstReserve(OTHER);
  await useTotals(async (scene) => {
    const known = 19_850 * CENT;
    await spends(scene, known, { entrant: PLAIN, game: PISTONS });
    let settles = (): void => undefined;
    const isSettled = new Promise<void>((resolve) => (settles = resolve));
    let isOut = (): void => undefined;
    const goesOut = new Promise<void>((resolve) => (isOut = resolve));
    const thinks = (): Promise<void> => {
      isOut();
      return isSettled;
    };
    const other = run(scene, { ...OTHER, costs: LITTLE, thinks });
    await goesOut;
    const happens = async (): Promise<void> => {
      settles();
      await other;
    };
    const holds = await run(scene, { over: beforeItTells(happens) });
    const [headline = '', parts] = onTotal(holds);
    assert.deepEqual([holds.sent.length, headline.includes(`the day stood at ${dollars(known + reserve)} of $200.00`), headline.endsWith('stands at $198.60 of $200.00 now.'), parts], [0, true, true, partsWords('$198.60', '$0.00', '0 calls')]);
  });
});

/** What can end the hold of a cap between a trip and its words, and what is then said of it. */
const ENDED: Record<string, { happens: (scene: Scene) => Promise<unknown>; says: string; stands: string }> = {
  'another cap took its place': { happens: (scene) => raise(scene, 260), says: 'The cap of this day is another one by now.', stands: '$199.30 of $260.00 now.' },
  'the day went over': { happens: async (scene) => scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT), says: 'That day is over.', stands: '$199.30 of $200.00 now.' },
};
for (const [name, { happens, says, stands }] of Object.entries(ENDED)) {
  test(`what is said of a trip is true when it is said, and has no line to raise a cap that holds nothing any more: ${name}`, () =>
    useTotals(async (scene) => {
      for (const game of [PISTONS, CANADIENS]) startsLater(scene, game, A_DAY);
      await spends(scene, 19_930 * CENT);
      const holds = await run(scene, { over: beforeItTells(() => happens(scene)) });
      const err = onTotal(holds);
      const [headline = ''] = err;
      assert.deepEqual([holds.sent.length, headline.startsWith("The cap on what a day's asks cost was reached. On Sun 12/27, 1:32 PM ET the day stood at $199.30 of $200.00,"), headline.endsWith(stands)], [0, true, true], headline);
      assert.deepEqual([err.some((line) => line.startsWith(says)), err.at(-1), err.some((line) => line.includes('raise-day-cap') || line.includes('No further call'))], [true, RESUMES, false]);
      assert.deepEqual((await run(scene, { entrant: PLAIN })).err.filter((line) => line.includes('is reached') || line.includes('was reached')), []);
    }));
}

test('a raise says what the next run does with an ask that waits, and under which conditions; at the cap that the day has reached already it says that nothing goes out', () =>
  useTotals(async (scene) => {
    await spends(scene, 19_930 * CENT);
    await run(scene);
    const said: [boolean, boolean, number][] = [];
    for (const usd of [200, 200.4, 260]) {
      const { text } = await raise(scene, usd);
      said.push([text.includes(RESUMES), text.includes('The day has reached that cap already, so no further call goes out under it.'), (await run(scene)).sent.length]);
    }
    assert.deepEqual(said, [[false, true, 0], [true, false, 0], [true, false, 1]]);
  }));

/** The first words of what is said once of a trip, and the last ones. */
const isWhole = (text: string): boolean => text.includes("The cap on what a day's asks cost is reached.") && text.includes('From midnight Eastern the cap is $200.00 again, for the new day.');

test('what is said of a trip counts as told only once it is written whole: until then the day says so, and no call of another run is held up by it', () =>
  useTotals(async (scene) => {
    await spends(scene, 19_930 * CENT);
    const seen: unknown[] = [];
    const stopOnDisk = (): unknown => readIfThere<{ stop: { isTold: boolean } | null }>(dayFile(scene))?.stop?.isTold;
    const tell = async (): Promise<void> => {
      seen.push(stopOnDisk());
      await raise(scene, 260);
      const other = await run(scene, { entrant: PLAIN, over: { pause: () => Promise.reject(new Error('it waited for a lock')) } });
      seen.push(other.sent.length, onTotal(other), stopOnDisk());
    };
    await run(scene, { over: { tell } });
    assert.deepEqual([...seen, stopOnDisk()], [false, 1, [], false, true]);
  }));

/** A screen that can take nothing. */
const NO_SCREEN: Partial<AskWorld> = { tell: () => Promise.reject(Object.assign(new Error('no space left'), { code: 'ENOSPC' })) };

/** Runs of a later day that the cap holds back from nothing: what comes before each one, how many calls it makes, and which asks still wait by then. */
const LATER_RUNS: Record<string, { then: (scene: Scene) => void; sent: number; waits: string[] }> = {
  'it makes a call': {
    then: () => undefined,
    sent: 1,
    waits: ['That day is over. 1 ask waits, and the first of their games starts Mon 12/28, 7:00 PM ET:', `- the total of game ${PISTONS} for ${SEARCH}`],
  },
  'its game has started': { then: (scene) => scene.passes(A_DAY), sent: 0, waits: ['That day is over. No ask waits.'] },
  'the board does not answer': {
    then: (scene) => {
      scene.blocked = () => ({ nba: [{ status: 500, body: {} }], nhl: [{ status: 500, body: {} }] });
    },
    sent: 0,
    waits: ['That day is over. 1 ask waits, and the first of their games starts Mon 12/28, 7:00 PM ET:', `- the total of game ${PISTONS} for ${SEARCH}`],
  },
};
for (const [name, { then, sent, waits }] of Object.entries(LATER_RUNS)) {
  test(`what is said of a trip and could not be written before midnight is said once by a later run that holds nothing, as past: ${name}`, async () => {
    for (const { folder, extra } of STARTS) {
      await useTotals(async (scene) => {
        for (const game of [PISTONS, CANADIENS]) startsLater(scene, game, A_DAY);
        await spends(scene, 19_930 * CENT);
        const next = dollars(await firstReserve({}, (other) => startsLater(other, PISTONS, A_DAY)));
        await run(scene, { over: NO_SCREEN });
        scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
        then(scene);
        const later = await run(scene, { entrant: PLAIN, costs: LITTLE, extra });
        const words = [
          `The cap on what a day's asks cost was reached. On Sun 12/27, 1:32 PM ET the day stood at $199.30 of $200.00, and the next call could cost ${next}. Sun 12/27 stands at $199.30 of $200.00 now.`,
          partsWords('$199.30', '$0.00', '0 calls'),
          ...waits,
          RESUMES,
        ];
        assert.deepEqual([later.sent.length, later.err.filter((line) => words.includes(line))], [sent, words], folder);
        assert.equal(later.err.some((line) => line.includes('raise-day-cap')), false, folder);
        scene.blocked = null;
        assert.deepEqual((await run(scene, { costs: LITTLE })).err.filter((line) => words.includes(line)), [], folder);
      });
    }
  });
}

test('an ask that was newly held and could not be said before midnight is said once by a later run that holds nothing', () =>
  useTotals(async (scene) => {
    for (const game of [PISTONS, CANADIENS]) startsLater(scene, game, A_DAY);
    await spends(scene, 19_930 * CENT);
    await run(scene);
    await run(scene, { entrant: PLAIN, over: NO_SCREEN });
    scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
    const later = [await run(scene, { costs: LITTLE }), await run(scene, { entrant: PLAIN, costs: LITTLE })];
    assert.deepEqual(later.map((each) => [each.sent.length, onTotal(each)]), [[1, [`One more ask was held back on Sun 12/27: the total of game ${PISTONS} for ${PLAIN}.`]], [1, []]]);
  }));

test('what is said of a trip and could not be written is said again, whole, by the next run that the cap holds back', () =>
  useTotals(async (scene) => {
    await spends(scene, 19_930 * CENT);
    const fails = await run(scene, { over: NO_SCREEN });
    const again = await run(scene);
    const after = await run(scene);
    assert.deepEqual([fails.code, fails.sent.length, isWhole(again.err.join('\n')), onTotal(after)], [1, 0, true, []]);
  }));

/** Two runs that the cap holds back: the second one starts while the first is being told, and gets as far as it can by then. Their words come back. */
async function bothTell(scene: Scene, between: () => Promise<unknown> = async () => undefined): Promise<[string[], string[]]> {
  const others: Promise<Run>[] = [];
  const first: string[] = [];
  const tell = async (lines: readonly string[]): Promise<void> => {
    first.push(...lines);
    await between();
    await new Promise<void>((resolve) => {
      const pause = async (): Promise<void> => {
        resolve();
        await new Promise((looksAgain) => setImmediate(looksAgain));
      };
      others.push(run(scene, { entrant: PLAIN, over: { pause } }).finally(resolve));
    });
  };
  await run(scene, { over: { tell } });
  const [second = assert.fail('no second run')] = await Promise.all(others);
  return [first, onTotal(second)];
}

test("an earlier day's file that cannot be opened is passed over, and what could not be said of another day is said", () =>
  useTotals(async (scene) => {
    for (const game of [PISTONS, CANADIENS]) startsLater(scene, game, A_DAY);
    await spends(scene, 19_930 * CENT);
    await run(scene, { over: NO_SCREEN });
    mkdirSync(dayFile(scene, '2026-12-26'));
    scene.passes(TO_LATE_EVENING + OVER_MIDNIGHT);
    const said = onTotal(await run(scene));
    assert.deepEqual([said.filter((line) => line.includes('was reached')).length, said.filter((line) => line.includes('12-26') || line.includes('EISDIR'))], [1, []]);
  }));

test('two runs that end at the same moment tell a trip once', () =>
  useTotals(async (scene) => {
    await spends(scene, 19_990 * CENT);
    const [first, second] = await bothTell(scene);
    assert.deepEqual([isWhole(first.join('\n')), second], [true, [`One more ask was held back on Sun 12/27: the total of game ${PISTONS} for ${PLAIN}.`]]);
  }));

test('a trip under another cap that comes while one is being told is told too, once, and holds', () =>
  useTotals(async (scene) => {
    await spends(scene, 19_990 * CENT);
    const [first, second] = await bothTell(scene, () => raise(scene, 200.4));
    const third = await run(scene);
    const isOf = (text: string[], cap: string): boolean => isWhole(text.join('\n')) && text[0]?.includes(` of ${cap}, and the next call`) === true;
    assert.deepEqual([isOf(first, '$200.00'), isOf(second, '$200.40'), third.sent.length, onTotal(third)], [true, true, 0, []]);
  }));

test('what is said of a trip is never lost, over a stop at any step, also halfway through its writing', async () => {
  let half = 0;
  for (let step = 1, isStopped = true; isStopped; step += 1) {
    await useTotals(async (scene) => {
      await spends(scene, 19_930 * CENT);
      const screen = join(scene.bench.root, 'screen');
      const tell = async (lines: readonly string[]): Promise<void> => writeFileSync(screen, lines.join('\n'));
      isStopped = await stoppedAt(step, () => run(scene, { over: { tell } }));
      const shown = existsSync(screen) ? readFileSync(screen, 'utf8') : '';
      if (shown !== '' && !isWhole(shown)) half += 1;
      const { err } = await run(scene);
      assert.ok(isWhole(shown) || isWhole(err.join('\n')), `stopped at step ${step}`);
    });
  }
  assert.ok(half > 0, 'no stop came halfway through the writing');
});

test('a call in a file of the form before the reserves counts on its day at the most it can have been, and is still one of the two of its market', async () => {
  const [request] = await requestsOf();
  if (request === undefined) assert.fail('no request');
  const least = request.body.max_tokens * PRICE.outputPerMillion;
  const calls: number[] = [];
  for (const cap of [reserveOf(request) + least - LEAST, NO_LIMIT]) {
    await useTotals(async (scene) => {
      const file = marketFile(scene);
      mkdirSync(dirname(file), { recursive: true });
      const made = [{ at: new Date(CAPTURED_AT_MS).toISOString(), end: 'no answer' }];
      writeFileSync(file, JSON.stringify({ version: 'market-calls-v1', calls: made, stopped: [], came: null, after: null, closed: null }));
      calls.push((await run(scene, { cap, gives: faulted(PISTONS) })).sent.length);
    });
  }
  assert.deepEqual(calls, [0, 1]);
});

/** The bytes of the record of an ask that was held until its game had started, made of the record of one that was answered. */
const heldBytes = (record: PublicRecord, change: object = {}): Buffer =>
  Buffer.from(canonicalize({ ...record, tries: [], notAgain: 'cap', answer: { ...record.answer, said: null }, cost: { usd: 0 }, ...change }));

/** The one public record of a scene, of an ask that got its pick. */
async function answered(scene: Scene): Promise<ReturnType<typeof readPublicRecord>> {
  await run(scene);
  const [path = assert.fail('no public record')] = publicIn(scene.bench);
  return readPublicRecord(readFileSync(join(scene.bench.home, path)));
}

test('a public record can have no try where the cap held its ask, and for nothing else', () =>
  useTotals(async (scene) => {
    const { record } = await answered(scene);
    assert.deepEqual(readPublicRecord(heldBytes(record)).record.tries, []);
    const others = { 'no reason': { notAgain: null }, 'a game that had started': { notAgain: 'started' }, 'an answer': { answer: record.answer } };
    for (const [name, change] of Object.entries(others)) assert.throws(() => readPublicRecord(heldBytes(record, change)), `a record with no try and with ${name}`);
  }));

test('each reader of public records takes one with no try: it is no pick and tells of no call, and the recording pass refuses an entry that names it', () =>
  useTotals(async (scene) => {
    const { home } = scene.bench;
    const kept = await answered(scene);
    const bytes = heldBytes(kept.record);
    const sha256 = sha256Hex(bytes);
    const folder = join(home, 'answers', 'public');
    writeFileSync(join(folder, publicName(SEARCH, PISTONS, sha256)), bytes);
    const { records, notUsed } = publicRecords(folder, SEARCH, PISTONS);
    assert.deepEqual([records.length, notUsed], [2, []]);
    const held = records.find((each) => each.sha256 === sha256) ?? assert.fail('it is not read');
    assert.deepEqual([picksIn(held), hasAnswer(held), hasMoved(held), isEndOf(held, kept)], [[], false, false, false]);
    const told = callsTold({ home, trial: false, entrant: SEARCH, game: PISTONS }, 'total');
    assert.deepEqual([told?.most, told?.times.size], [1, 1]);
    const file = `${SEARCH}.${PISTONS}.total.entry`;
    const entry = scene.entry(PISTONS, 'total');
    writeFileSync(join(home, 'answers', file), canonicalize({ ...entry, asked: { ...entry?.asked, record: sha256 } }));
    assert.equal(checkEntry({ home, rows: MODEL_ROWS }, file).fault, 'NOT_FROM_ITS_RECORD');
  }));

/** A board that has no number for some markets of the game that a case is about. */
const hides =
  (...markets: string[]) =>
  (board: Board): Board => {
    changeNumbers({ board }, PISTONS, markets, NO_NUMBER);
    return board;
  };

test('the record of a held ask stops no other market: an answer that waits beside it is settled by a later run', () =>
  Scene.use(async (scene) => {
    scene.only(CANADIENS, 'total');
    scene.blocked = hides('spread');
    const thinks = (): void => {
      scene.blocked = hides('spread', 'total');
    };
    const asks = await run(scene, { thinks });
    await spends(scene, STANDING_CAP);
    scene.blocked = hides('total');
    const holds = await run(scene);
    assert.deepEqual([asks.sent.length, holds.sent.length, scene.waiting(PISTONS, 'total') !== null], [1, 0, true]);
    scene.passes(6 * HOUR);
    scene.blocked = null;
    const ends = await run(scene);
    const held = scene.records().filter(({ tries }) => tries.length === 0);
    assert.deepEqual([ends.sent.length, held.map(({ markets }) => markets[0]?.market), scene.waiting(PISTONS, 'total'), marketIn(scene)?.closed?.how], [0, ['spread'], null, 'no pick']);
  }));

const linuxOnly = { skip: process.platform === 'linux' ? false : 'this system has no flock' };

test("never two runs in the step on the day's sum, also when every file under days is lost while one is in it", linuxOnly, () =>
  useTotals(async (scene) => {
    const { home } = scene.bench;
    const world = { lock: kernelLock, pause: pausesOn(scene), clock: () => scene.bench.clock(), err: () => undefined };
    const steps: string[] = [];
    let second = Promise.resolve();
    await underDayLock(home, world, () => {
      steps.push('the first begins');
      for (const name of readdirSync(daysFolder(scene))) rmSync(join(daysFolder(scene), name));
      second = underDayLock(home, world, () => void steps.push('the second'));
      steps.push('the first ends');
    });
    await second;
    assert.deepEqual(steps, ['the first begins', 'the first ends', 'the second']);
  }));

/** Room for the first call of each entrant, and not for both. */
const ROOM_FOR_ONE = 1.5 * DOLLAR;

test('two processes that start at the same moment never both take the last room: one call goes out, and the other ask is held', linuxOnly, () =>
  Bench.use(async (bench) => {
    const { dayCap } = capFile({ bench }, ROOM_FOR_ONE);
    bench.environment = KEYS;
    const entrants = [SEARCH, PLAIN];
    const asks = entrants.map((entrant) => bench.askWithNoEnd(argvOf(PISTONS, entrant), entrant, dayCap));
    const ends = asks.map((each) => ended(each));
    const calls = (): number => entrants.filter((entrant) => existsSync(join(bench.root, entrant))).length;
    await until('a second call, or one call and the end of the other ask', () => calls() === 2 || (calls() === 1 && asks.some(({ exitCode }) => exitCode !== null)));
    const made = calls();
    for (const each of asks) each.kill('SIGKILL');
    const told = (await Promise.all(ends)).filter(({ err }) => err.startsWith("The cap on what a day's asks cost is reached."));
    assert.deepEqual([made, told.length], [1, 1]);
  }));
