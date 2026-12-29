import { basename, dirname, join } from 'node:path';
import { answersFolder, askFolder, publicFolder, recordsFolder } from './agentsHome.js';
import type { Ask } from './ask.js';
import type { Tried, Try } from './askTries.js';
import { REDACTED, redactSecretsInJson } from './config.js';
import { createFile } from './durableFile.js';
import { entryName, keepEntry, NotWritten } from './entry.js';
import { kindOf } from './failedStep.js';
import { GAME_INPUT_VERSION, NOT_GIVEN } from './gameInput.js';
import { ANSWER_VERSION } from './modelAnswer.js';
import { PROVIDER } from './modelCall.js';
import { dollarsOf, sumOf } from './modelCost.js';
import type { Turn } from './modelTurn.js';
import { decisionOf, pickPath } from './pickName.js';
import { entryOf, keepPublic, keptAnswerOf, picksIn, publicName, publicRecordOf, publicRecords, type KeptPublic } from './publicRecord.js';
import type { MarketKey } from './types.js';

/** The form of an ask's record. It changes when a field changes what it means, or goes. A field more does not change it. */
export const RECORD_VERSION = 'ask-record-v2';

const NOT_KNOWN = 'not known';
const INDENT = 2;

/** The texts that a record keeps of the provider's count, and the names of its fields. */
const PLAIN_WORD = /^[a-z0-9_]{1,64}$/;

/** What was kept of an ask's picks: each new entry and kept answer, the markets that had an answer by then, which stays, and why an entry is not there. */
export interface KeptPicks {
  entries: { market: MarketKey; file: string }[];
  answers: { market: MarketKey; side: string; file: string }[];
  answeredBefore: MarketKey[];
  noEntry: string | null;
}

/** The files of one ask: its two records, or why there is no public one, and what was kept of its picks. */
export interface KeptFiles extends KeptPicks {
  record: string;
  public: string | null;
  noPublic: string | null;
}

/** What a record tells of an ask: its tries, and the time of each earlier ask that was stopped before its end. */
export interface Told extends Tried {
  stoppedBefore: readonly string[];
}

/** What keeping an ask gets from outside: the time now, and what to do as soon as one record tells of the ask. */
export interface KeepWorld {
  clock: () => number;
  recorded: () => void;
}

/**
 * Keeps one ask, whatever was answered: first its public record, then its own record, which names it. Then come one entry
 * and one kept answer for each pick, both from the public record alone. No file is put over another. A trial's files are
 * its own, under `trials/`, and it has no entry.
 */
export function keepAsk(home: string, ask: Ask, told: Told, { clock, recorded }: KeepWorld): KeptFiles {
  const folder = askFolder(home, ask.trial);
  const { entrant: { entrant }, game, start } = ask;
  const open = keepOpen(publicFolder(folder), ask, told);
  if (typeof open !== 'string') recorded();
  const { path: record, at } = keepRecord(recordsFolder(folder), ask, told, open);
  recorded();
  if (typeof open === 'string') return { record, public: null, noPublic: open, ...NOTHING_KEPT };
  const kept = ask.trial ? keepTrial(folder, entrant, game, open, stampOf(at)) : keepPicks(home, entrant, game, open, start, clock);
  return { record, public: join(publicFolder(folder), publicName(entrant, game, open.sha256)), noPublic: null, ...kept };
}

const NOTHING_KEPT: KeptPicks = { entries: [], answers: [], answeredBefore: [], noEntry: null };

/** Keeps the public record of an ask, or says why it has none. */
function keepOpen(folder: string, ask: Ask, told: Told): KeptPublic | string {
  try {
    const open = publicRecordOf(ask, told);
    keepPublic(folder, ask.entrant.entrant, ask.game, open);
    return open;
  } catch (error) {
    return error instanceof NotWritten ? error.message : `The making of the public record failed (${kindOf(error)}).`;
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
function keepRecord(folder: string, ask: Ask, told: Told, open: KeptPublic | string): { path: string; at: number } {
  for (let { at } = ask; ; at += 1) {
    const path = join(folder, `${ask.entrant.entrant}.${ask.game}.${stampOf(at)}.json`);
    if (createFile(path, recordText(ask, at, told, open))) return { path, at };
  }
}

function recordText({ entrant, game, block, asked, prompt, input }: Ask, at: number, { tries, notAgain, stoppedBefore }: Told, open: KeptPublic | string): string {
  const last = tries.filter(({ checked }) => checked !== null).at(-1);
  const faults = last?.checked?.faults ?? [];
  return textOf({
    version: RECORD_VERSION,
    at: new Date(at).toISOString(),
    public: typeof open === 'string' ? { file: null, why: open } : nameOf(open, entrant.entrant),
    entrant,
    game,
    markets: asked.map(({ market }) => market),
    block,
    numbers: Object.fromEntries(asked.map(({ market, number }) => [market, number.asWritten])),
    prompt: { file: prompt.file, version: prompt.version, sha256: prompt.sha256 },
    given: { search: entrant.search, sheet: NOT_GIVEN, notebook: NOT_GIVEN },
    input: { version: GAME_INPUT_VERSION, sent: input },
    stoppedBefore: stoppedBefore.map((stopped) => ({ at: stopped, cost: NOT_KNOWN })),
    tries: tries.map(tryRecord),
    notAgain: notAgain?.words ?? null,
    answer: { version: ANSWER_VERSION, came: last?.turn.answer ?? null },
    check: { passed: last !== undefined && faults.length === 0, faults },
    cost: costWords(sumOf(tries.map(({ cost }) => cost))),
  });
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
const textOf = (value: object): string => `${JSON.stringify(value, withoutSecrets, INDENT)}\n`;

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
