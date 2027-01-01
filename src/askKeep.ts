import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { answersFolder, askFolder, locksFolder, namesIn, publicFolder, recordsFolder } from './agentsHome.js';
import type { Ask } from './ask.js';
import type { AfterTry, NotSent, Try } from './askTries.js';
import { REDACTED, redactSecretsInJson } from './config.js';
import { createFile } from './durableFile.js';
import { entryName, keepEntry, NotWritten } from './entry.js';
import { kindOf } from './failedStep.js';
import { GAME_INPUT_VERSION, NOT_GIVEN } from './gameInput.js';
import { ANSWER_VERSION } from './modelAnswer.js';
import { PROVIDER } from './modelCall.js';
import { dollarsOf, sumOf } from './modelCost.js';
import { PLAIN_WORD, type Turn } from './modelTurn.js';
import { decisionOf, pickPath } from './pickName.js';
import { entryOf, hasTry, HELD_BY_CAP, keepPublic, keptAnswerOf, picksIn, publicName, publicRecordOf, publicRecords, withEnd, type KeptPublic, type Told } from './publicRecord.js';
import { numberText, type ShownNumber } from './secondRead.js';
import type { MarketKey } from './types.js';

/** The form of an ask's record. It changes when a field changes what it means, or goes. A field more does not change it. */
export const RECORD_VERSION = 'ask-record-v2';

const NOT_KNOWN = 'not known';
const INDENT = 2;

/** What was kept of an ask's picks: each new entry and kept answer, the markets that had an answer by then, which stays, and why an entry is not there. */
export interface KeptPicks {
  entries: { market: MarketKey; file: string }[];
  answers: { market: MarketKey; side: string; file: string }[];
  answeredBefore: MarketKey[];
  noEntry: string | null;
}

/** The files of one ask: its two records and the SHA-256 of the public one, or why there is none, and what was kept of its picks. */
export interface KeptFiles extends KeptPicks {
  record: string;
  public: string | null;
  sha256: string | null;
  noPublic: string | null;
}

/** Whose ask of which game it is, and where its files go. */
export interface Place {
  home: string;
  trial: boolean;
  entrant: string;
  game: string;
}

/**
 * An ask after its last call and before its end: what its two records say of it by then, the time of the ask, of the end
 * of that call and of the game's start, each in milliseconds, and the number that the model was shown. Or an ask that the
 * cap held back before its first call, whose records say so.
 */
export interface OpenAsk {
  /** Its public record, or why it has none. */
  open: KeptPublic | string;
  own: object;
  at: number;
  cameAt: number;
  start: number;
  shown: ShownNumber;
}

/** How an ask ended: what the read after its last call said, and why there was no other call where one was due. */
export interface AskEnd extends AfterTry {
  notAgain: NotSent | null;
}

/** What the two records of an ask tell of it: `callsBefore` is how many calls had gone out for its market by then, over every run. */
export interface ToldOfMarket extends Told {
  callsBefore: number;
}

/** What is on the disk of an ask before the board is read again. */
export function openAskOf(ask: Ask, told: ToldOfMarket): OpenAsk {
  const { at, start, asked: [{ number }] } = ask;
  const cameAt = told.tries.at(-1)?.cameAt ?? at;
  return { open: orWhyNot(() => publicRecordOf(ask, told)), own: ownRecord(ask, told), at, cameAt, start, shown: { text: numberText(ask, number), changedAt: number.changedAt } };
}

/**
 * Keeps one ask, whatever was answered: first its public record, then its own record, which names it. Then come one entry
 * and one kept answer for each pick, both from the public record alone. No file is put over another. A trial's files are
 * its own, under `trials/`, and it has no entry.
 */
export function keepAsk(place: Place, ask: OpenAsk, { again, start, notAgain }: AskEnd, clock: () => number): KeptFiles {
  const { home, trial, entrant, game } = place;
  const folder = askFolder(home, trial);
  const { open: before } = ask;
  const open = typeof before === 'string' ? before : keepOpen(publicFolder(folder), place, () => withEnd(before, again, notAgain?.why ?? null));
  const { path: record, at } = keepRecord(recordsFolder(folder), place, ask, open, notAgain?.words ?? null);
  if (typeof open === 'string') return { record, public: null, sha256: null, noPublic: open, ...NOTHING_KEPT };
  const kept = trial ? keepTrial(folder, entrant, game, open, stampOf(at)) : keepPicks(home, entrant, game, open, start, clock);
  return { record, public: join(publicFolder(folder), publicName(entrant, game, open.sha256)), sha256: open.sha256, noPublic: null, ...kept };
}

/**
 * Keeps what a stop left out beside the public record of an ask: the ask's own record, and a trial's kept answer. The
 * entry and the kept answer of one that is no trial come of `mendStopped`.
 */
export function keepStopped(place: Place, ask: OpenAsk, open: KeptPublic): void {
  const { home, trial, entrant, game } = place;
  const folder = askFolder(home, trial);
  const records = recordsFolder(folder);
  const callsBefore = ownForm.safeParse(ask.own).data?.callsBefore;
  const isThere = callsBefore !== undefined && ownAsks(records, place).some((own) => own.public?.sha256 === open.sha256 && own.callsBefore === callsBefore);
  if (!isThere) keepRecord(records, place, ask, open, open.record.notAgain);
  if (trial) keepTrial(folder, entrant, game, open, stampOf(ask.at));
}

/** Keeps the records of an ask that the cap held back before its first call. Those that a stop left are not made again. */
export function keepHeld(place: Place, ask: OpenAsk): Pick<KeptFiles, 'public' | 'noPublic'> {
  const { home, trial, entrant, game } = place;
  const folder = askFolder(home, trial);
  const { open: made } = ask;
  const open = typeof made === 'string' ? made : keepOpen(publicFolder(folder), place, () => made);
  if (typeof open === 'string') {
    keepRecord(recordsFolder(folder), place, ask, open, HELD_BY_CAP);
    return { public: null, noPublic: open };
  }
  keepStopped(place, ask, open);
  return { public: join(publicFolder(folder), publicName(entrant, game, open.sha256)), noPublic: null };
}

const timedForm = z.object({ at: z.string().datetime() });

/**
 * What an ask's own record says of its calls and of those before them, whatever else it holds. One that was made before
 * the calls were counted has no `callsBefore`, and the first ones have no `stoppedBefore` and no `tries` either.
 */
const ownForm = z.object({
  public: z.object({ sha256: z.string().optional() }).optional(),
  markets: z.array(z.string()),
  callsBefore: z.number().int().optional(),
  stoppedBefore: z.array(timedForm).default([]),
  tries: z.array(timedForm).default([]),
});
type OwnAsk = z.infer<typeof ownForm>;

/** What each own record in a folder of an entrant's asks about a game says. One that cannot be read says nothing. */
const ownAsks = (folder: string, { entrant, game }: Place): OwnAsk[] =>
  namesIn(folder)
    .filter((name) => name.startsWith(`${entrant}.${game}.`) && name.endsWith('.json'))
    .flatMap((name) => ownAskIn(readFileSync(join(folder, name), 'utf8')) ?? []);

function ownAskIn(text: string): OwnAsk | null {
  try {
    return ownForm.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/** What the records of a market's asks tell of its calls: the most that one of them says there were by the end of its ask, and the time of each call. */
export interface CallsTold {
  most: number;
  times: ReadonlySet<string>;
}

/** The file that had the times of a game's stopped calls before each market had a file of its own. */
const timesOfGame = (folder: string, { entrant, game }: Place): string => join(locksFolder(folder), `${entrant}.${game}.open.json`);

/**
 * What the own records of a market's asks tell of its calls. Two of one ask, which a stop can leave, tell the same. Null
 * where no count can be held against what there is: an own record that does not say how many calls went before its ask, a
 * public one with a try that no own record names, and a file of a game's stopped calls. An own record that cannot be read
 * tells nothing.
 */
export function callsTold(place: Place, market: MarketKey): CallsTold | null {
  const { home, trial, entrant, game } = place;
  const folder = askFolder(home, trial);
  const all = ownAsks(recordsFolder(folder), place);
  const named = new Set(all.map((own) => own.public?.sha256));
  const asks = all.filter(({ markets }) => markets.includes(market));
  if (existsSync(timesOfGame(folder, place))) return null;
  const records = publicRecords(publicFolder(folder), entrant, game).records.filter(hasTry);
  if (records.some(({ sha256, record }) => !named.has(sha256) && record.markets.some((each) => each.market === market))) return null;
  if (asks.some(({ callsBefore }) => callsBefore === undefined)) return null;
  return {
    most: Math.max(0, ...asks.map(({ callsBefore = 0, tries }) => callsBefore + tries.length)),
    times: new Set(asks.flatMap(({ stoppedBefore, tries }) => [...stoppedBefore, ...tries].map(({ at }) => at))),
  };
}

const NOTHING_KEPT: KeptPicks = { entries: [], answers: [], answeredBefore: [], noEntry: null };

/** Keeps the public record that is made of an ask, or says why it has none. */
const keepOpen = (folder: string, { entrant, game }: Place, make: () => KeptPublic): KeptPublic | string =>
  orWhyNot(() => {
    const open = make();
    keepPublic(folder, entrant, game, open);
    return open;
  });

/** The public record that a step gives, or why there is none. */
function orWhyNot(step: () => KeptPublic): KeptPublic | string {
  try {
    return step();
  } catch (error) {
    return NotWritten.is(error) ? error.message : `The making of the public record failed (${kindOf(error)}).`;
  }
}

/**
 * Makes each entry and each kept answer that is not there from the public records of an entrant's asks about a game.
 * Nothing is made from a file that is no public record or has other bytes than its name says: `notUsed` names it.
 */
export function mendStopped(home: string, entrant: string, game: string, start: number, clock: () => number): { kept: KeptPicks[]; notUsed: string[] } {
  const { records, notUsed } = publicRecords(publicFolder(answersFolder(home)), entrant, game);
  return { kept: records.map((open) => keepPicks(home, entrant, game, open, start, clock)), notUsed };
}

/** Keeps the entry of each pick of a public record while the game has not started, and then its kept answer. */
const keepPicks = (home: string, entrant: string, game: string, open: KeptPublic, start: number, clock: () => number): KeptPicks => ({
  ...keepEntries(home, entrant, game, open, start, clock),
  ...keepAnswers(open, entrant, (market) => pickPath(answersFolder(home), { entrant, game, market })),
});

/**
 * Keeps the entries of a public record that are not there yet: none of them when the text of one cannot be made, and no
 * later one from the time when the game has started.
 */
function keepEntries(home: string, entrant: string, game: string, open: KeptPublic, start: number, clock: () => number): Pick<KeptPicks, 'entries' | 'noEntry'> {
  const entries: KeptPicks['entries'] = [];
  try {
    const made = picksIn(open).map((market) => ({ pick: { entrant, game, market }, text: entryOf(open, market) }));
    for (const { pick, text } of made) {
      if (keepEntry(home, pick, text, start, clock)) entries.push({ market: pick.market, file: join(answersFolder(home), entryName(pick)) });
    }
    return { entries, noEntry: null };
  } catch (error) {
    if (error instanceof NotWritten) return { entries, noEntry: error.message };
    throw error;
  }
}

const keepTrial = (folder: string, entrant: string, game: string, open: KeptPublic, stamp: string): KeptPicks => ({
  entries: [],
  noEntry: null,
  ...keepAnswers(open, entrant, (market) => join(folder, `${decisionOf({ entrant, game, market })}.${stamp}.json`)),
});

function keepAnswers(open: KeptPublic, entrant: string, pathOf: (market: MarketKey) => string): Pick<KeptPicks, 'answers' | 'answeredBefore'> {
  const kept: Pick<KeptPicks, 'answers' | 'answeredBefore'> = { answers: [], answeredBefore: [] };
  const { file: name } = nameOf(open, entrant);
  for (const market of picksIn(open)) {
    const answer = keptAnswerOf(open, name, entrant, market);
    const file = pathOf(market);
    if (createFile(file, textOf(answer))) kept.answers.push({ market, side: answer.side, file });
    else kept.answeredBefore.push(market);
  }
  return kept;
}

/** A public record as the other files of its ask name it: its file, by the path from their own folder of answers, and its SHA-256. */
const nameOf = ({ record, sha256 }: KeptPublic, entrant: string): { file: string; sha256: string } => ({
  file: `${basename(publicFolder(''))}/${publicName(entrant, String(record.game.id), sha256)}`,
  sha256,
});

/** Keeps the record under the time of its ask, or under the next millisecond that no other record has. */
function keepRecord(folder: string, { entrant, game }: Place, ask: OpenAsk, open: KeptPublic | string, notAgain: string | null): { path: string; at: number } {
  const named = typeof open === 'string' ? { file: null, why: open } : nameOf(open, entrant);
  for (let { at } = ask; ; at += 1) {
    const path = join(folder, `${entrant}.${game}.${stampOf(at)}.json`);
    const text = textOf({ version: RECORD_VERSION, at: new Date(at).toISOString(), public: named, ...ask.own, notAgain });
    if (createFile(path, text)) return { path, at };
  }
}

/** What an ask's own record says of it, but for its time, its public record and why there was no other call. */
function ownRecord({ entrant, game, block, asked, prompt, input }: Ask, { tries, callsBefore, stoppedBefore }: ToldOfMarket): object {
  const last = tries.filter(({ checked }) => checked !== null).at(-1);
  const faults = last?.checked?.faults ?? [];
  return {
    entrant,
    game,
    markets: asked.map(({ market }) => market),
    block,
    numbers: Object.fromEntries(asked.map(({ market, number }) => [market, number.asWritten])),
    prompt: { file: prompt.file, version: prompt.version, sha256: prompt.sha256 },
    given: { search: entrant.search, sheet: NOT_GIVEN, notebook: NOT_GIVEN },
    input: { version: GAME_INPUT_VERSION, sent: input },
    callsBefore,
    stoppedBefore: stoppedBefore.map((stopped) => ({ at: stopped, cost: NOT_KNOWN })),
    tries: tries.map(tryRecord),
    notAgain: null,
    answer: { version: ANSWER_VERSION, came: last?.turn.answer ?? null },
    check: { passed: last !== undefined && faults.length === 0, faults },
    cost: costWords(sumOf(tries.map(({ cost }) => cost))),
  };
}

/** A cost as a record holds it: in dollars, or that it is not known. */
const costWords = (cost: number | null): number | string => (cost === null ? NOT_KNOWN : dollarsOf(cost));

/**
 * One try as a record holds it: the request but for its key, what was read of the body, and the provider's own count. The
 * body itself is not kept: a stream has a text in pieces, and a secret that is split over two of them shows in neither.
 */
const tryRecord = ({ at, seconds, request, came, turn, checked, cost, price }: Try) => ({
  at: new Date(at).toISOString(),
  seconds,
  sent: { to: `https://${PROVIDER.host}${PROVIDER.path}`, version: PROVIDER.version, body: request },
  call: came.id,
  status: came.status,
  came: turn.read,
  broken: came.broken,
  turn: turn.id,
  model: turn.model,
  ...usedKept(turn.usage),
  cost: costWords(cost),
  price,
  searches: turn.searches,
  noAnswer: turn.why,
  faults: checked?.faults ?? null,
});

/**
 * The provider's count as a record holds it: its whole numbers, its plain words, and each null, true and false, under
 * names that are plain words, and how many values and fields are left out. The cost is reckoned from the count as it came.
 */
function usedKept(usage: Turn['usage']): { used: unknown; usedLeftOut: number } {
  if (usage === null) return { used: NOT_KNOWN, usedLeftOut: 0 };
  let usedLeftOut = 0;
  const leaveOut = (): [] => {
    usedLeftOut += 1;
    return [];
  };
  const keptField = ([name, value]: [string, unknown]): [string, unknown][] => (PLAIN_WORD.test(name) ? kept(value).map((one) => [name, one]) : leaveOut());
  const kept = (value: unknown): unknown[] => {
    if (Array.isArray(value)) return [value.flatMap(kept)];
    if (typeof value === 'object' && value !== null) return [Object.fromEntries(Object.entries(value).flatMap(keptField))];
    return isKept(value) ? [value] : leaveOut();
  };
  const [used] = kept(usage);
  return { used, usedLeftOut };
}

const isKept = (value: unknown): boolean =>
  value === null || typeof value === 'boolean' || Number.isSafeInteger(value) || (typeof value === 'string' && PLAIN_WORD.test(value));

/** The text of a file, with any secret of this process struck out of each value in it. */
export const textOf = (value: object): string => `${JSON.stringify(value, withoutSecrets, INDENT)}\n`;

/**
 * A value as a file holds it. One that is no text goes by its spelling, and an object by the names of its fields: where
 * that holds a secret, the mark stands in the place of the whole value.
 */
function withoutSecrets(_: string, value: unknown): unknown {
  if (typeof value === 'string') return redactSecretsInJson(value);
  const spelled = typeof value === 'object' ? Object.keys(value ?? {}) : [String(value)];
  return spelled.every(isClean) ? value : REDACTED;
}

const isClean = (text: string): boolean => redactSecretsInJson(text) === text;

/** A time as a part of a file's name, in UTC to the millisecond. */
const stampOf = (at: number): string => new Date(at).toISOString().replace(/[-:.]/g, '');
