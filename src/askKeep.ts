import { basename, dirname, join } from 'node:path';
import { answersFolder, recordsFolder, trialsFolder } from './agentsHome.js';
import type { Ask } from './ask.js';
import { sha256Hex } from './canonical.js';
import { REDACTED, redactSecretsInJson } from './config.js';
import { createFile } from './durableFile.js';
import { GAME_INPUT_VERSION, NOT_GIVEN, type AskedMarket } from './gameInput.js';
import { KEPT_ANSWER_V2, type KeptAnswerV2 } from './keptAnswerForm.js';
import { ANSWER_VERSION, type Checked, type ModelPick } from './modelAnswer.js';
import { decisionOf, pickPath } from './pickName.js';

/** The form of an ask's record. */
export const RECORD_VERSION = 'ask-record-v1';

const COST_NOT_KNOWN = 'not known';
const INDENT = 2;

/** The files of one ask: its record, the kept answers beside it, and the markets that had one by then, which stays. */
export interface KeptFiles {
  record: string;
  answers: string[];
  answeredBefore: string[];
}

/** The record that a kept answer comes from, by its file's name and the SHA-256 of that file. */
interface RecordName {
  file: string;
  sha256: string;
}

/**
 * Keeps one ask: first its record whole, whatever was answered, then one kept answer for each market of an answer
 * that has no fault. No file is put over another. A trial's files are its own, under `trials/`.
 */
export function keepAsk(home: string, ask: Ask, body: string, checked: Checked): KeptFiles {
  const folder = ask.trial ? trialsFolder(home) : answersFolder(home);
  const { path: record, at, name } = keepRecord(recordsFolder(folder), ask, body, checked);
  const kept: KeptFiles = { record, answers: [], answeredBefore: [] };
  for (const asked of ask.asked) {
    const { market } = asked;
    const pick = checked.picks?.[market];
    if (pick === undefined) continue;
    const named = { entrant: ask.entrant.entrant, game: ask.game, market };
    const path = ask.trial ? join(folder, `${decisionOf(named)}.${stampOf(at)}.json`) : pickPath(folder, named);
    if (createFile(path, answerText(ask, asked, pick, name))) kept.answers.push(path);
    else kept.answeredBefore.push(market);
  }
  return kept;
}

/** Keeps the record under the time of its ask, or under the next millisecond that no other record has. */
function keepRecord(folder: string, ask: Ask, body: string, { faults }: Checked): { path: string; at: number; name: RecordName } {
  for (let { at } = ask; ; at += 1) {
    const path = join(folder, `${ask.entrant.entrant}.${ask.game}.${stampOf(at)}.json`);
    const text = recordText(ask, at, body, faults);
    if (createFile(path, text)) return { path, at, name: { file: `${basename(folder)}/${basename(path)}`, sha256: sha256Hex(text) } };
  }
}

const recordText = ({ entrant, game, block, asked, prompt, input }: Ask, at: number, body: string, faults: string[]): string =>
  textOf({
    version: RECORD_VERSION,
    at: new Date(at).toISOString(),
    entrant,
    game,
    markets: asked.map(({ market }) => market),
    block,
    prompt: { file: prompt.file, version: prompt.version, sha256: prompt.sha256 },
    given: { search: entrant.search, sheet: NOT_GIVEN, notebook: NOT_GIVEN },
    input: { version: GAME_INPUT_VERSION, sent: input },
    answer: { version: ANSWER_VERSION, came: body },
    check: { passed: faults.length === 0, faults },
    cost: COST_NOT_KNOWN,
  });

function answerText({ entrant, game, block }: Ask, { market, number }: AskedMarket, pick: ModelPick, record: RecordName): string {
  const { side, ...said } = pick;
  const { lineTicks, sides: [first, second] } = number;
  const { price } = first.side === side ? first : second;
  const kept: KeptAnswerV2 = { version: KEPT_ANSWER_V2, entrant: entrant.entrant, game, market, side, lineTicks, price, block };
  return textOf({ ...kept, ...said, record });
}

/** The text of a file, with any secret of this process struck out of each value in it. */
const textOf = (value: object): string => `${JSON.stringify(value, withoutSecrets, INDENT)}\n`;

/** A value as a file holds it. One that is no text goes by its spelling: where that holds a secret, the mark stands in its place. */
function withoutSecrets(_: string, value: unknown): unknown {
  if (typeof value === 'string') return redactSecretsInJson(value);
  if (typeof value === 'object') return value;
  const spelling = String(value);
  return redactSecretsInJson(spelling) === spelling ? value : REDACTED;
}

/** A time as a part of a file's name, in UTC to the millisecond. */
const stampOf = (at: number): string => new Date(at).toISOString().replace(/[-:.]/g, '');
