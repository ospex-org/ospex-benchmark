import { basename, dirname, join } from 'node:path';
import { askFolder, recordsFolder } from './agentsHome.js';
import type { Ask } from './ask.js';
import type { Tried, Try } from './askTries.js';
import { sha256Hex } from './canonical.js';
import { REDACTED, redactSecretsInJson } from './config.js';
import { createFile } from './durableFile.js';
import { GAME_INPUT_VERSION, NOT_GIVEN, type AskedMarket } from './gameInput.js';
import { KEPT_ANSWER_V2, type KeptAnswerV2 } from './keptAnswerForm.js';
import { ANSWER_VERSION, type ModelPick } from './modelAnswer.js';
import { PROVIDER } from './modelCall.js';
import { dollarsOf, sumOf } from './modelCost.js';
import type { Turn } from './modelTurn.js';
import { decisionOf, pickPath } from './pickName.js';
import type { MarketKey } from './types.js';

/** The form of an ask's record. It changes when a field changes what it means, or goes. A field more does not change it. */
export const RECORD_VERSION = 'ask-record-v2';

const NOT_KNOWN = 'not known';
const INDENT = 2;

/** The texts that a record keeps of the provider's count, and the names of its fields. */
const PLAIN_WORD = /^[a-z0-9_]{1,64}$/;

/** The files of one ask: its record, the kept answers beside it, and the markets that had one by then, which stays. */
export interface KeptFiles {
  record: string;
  answers: { market: MarketKey; side: string; file: string }[];
  answeredBefore: MarketKey[];
}

/** What a record tells of an ask: its tries, and the time of each earlier ask that was stopped before its end. */
export interface Told extends Tried {
  stoppedBefore: readonly string[];
}

/** The record that a kept answer comes from, by its file's name and the SHA-256 of that file. */
interface RecordName {
  file: string;
  sha256: string;
}

/**
 * Keeps one ask: first its record whole with every try, whatever was answered, then one kept answer for each market of
 * an answer that has no fault. No file is put over another. A trial's files are its own, under `trials/`.
 */
export function keepAsk(home: string, ask: Ask, told: Told): KeptFiles {
  const folder = askFolder(home, ask.trial);
  const { path: record, at, name } = keepRecord(recordsFolder(folder), ask, told);
  const kept: KeptFiles = { record, answers: [], answeredBefore: [] };
  const picks = told.tries.at(-1)?.checked?.picks;
  for (const asked of ask.asked) {
    const { market } = asked;
    const pick = picks?.[market];
    if (pick === undefined) continue;
    const named = { entrant: ask.entrant.entrant, game: ask.game, market };
    const file = ask.trial ? join(folder, `${decisionOf(named)}.${stampOf(at)}.json`) : pickPath(folder, named);
    if (createFile(file, answerText(ask, asked, pick, name))) kept.answers.push({ market, side: pick.side, file });
    else kept.answeredBefore.push(market);
  }
  return kept;
}

/** Keeps the record under the time of its ask, or under the next millisecond that no other record has. */
function keepRecord(folder: string, ask: Ask, told: Told): { path: string; at: number; name: RecordName } {
  for (let { at } = ask; ; at += 1) {
    const path = join(folder, `${ask.entrant.entrant}.${ask.game}.${stampOf(at)}.json`);
    const text = recordText(ask, at, told);
    if (createFile(path, text)) return { path, at, name: { file: `${basename(folder)}/${basename(path)}`, sha256: sha256Hex(text) } };
  }
}

function recordText({ entrant, game, block, asked, prompt, input }: Ask, at: number, { tries, notAgain, stoppedBefore }: Told): string {
  const last = tries.filter(({ checked }) => checked !== null).at(-1);
  const faults = last?.checked?.faults ?? [];
  return textOf({
    version: RECORD_VERSION,
    at: new Date(at).toISOString(),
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
    notAgain,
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

function answerText({ entrant, game, block }: Ask, { market, number }: AskedMarket, pick: ModelPick, record: RecordName): string {
  const { side, ...said } = pick;
  const { lineTicks, sides: [first, second] } = number;
  const { price } = first.side === side ? first : second;
  const kept: KeptAnswerV2 = { version: KEPT_ANSWER_V2, entrant: entrant.entrant, game, market, side, lineTicks, price, block };
  return textOf({ ...kept, ...said, record });
}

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
