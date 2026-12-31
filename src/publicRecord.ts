import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { namesIn } from './agentsHome.js';
import type { Ask } from './ask.js';
import type { Tried, Try } from './askTries.js';
import { canonicalize, SHA256_HEX, sha256Hex } from './canonical.js';
import { redactSecretsInJson } from './config.js';
import { createFile } from './durableFile.js';
import { heldText, NO_AUTHOR, NotWritten } from './entry.js';
import { GAME_INPUT_VERSION } from './gameInput.js';
import { KEPT_ANSWER_V2, type KeptAnswerV2 } from './keptAnswerForm.js';
import { isTooOld, TICKS_PER_POINT, lineOf, pricesOf, type MarketNumber } from './marketNumber.js';
import { ANSWER_VERSION, answerForm, type ModelPick } from './modelAnswer.js';
import { dollarsOf, priceForm, searchesOf, sumOf } from './modelCost.js';
import { MODEL_ENTRY_FORM, MODEL_PICK } from './modelEntryForm.js';
import { NO_ANSWER, type Turn } from './modelTurn.js';
import { BLOCK_HASH, marketSchema, MS_PER_SECOND, type BoardBlock } from './publicBoard.js';
import { searchedForm, searchedOf } from './searched.js';
import type { MarketKey } from './types.js';
import { utf8Text } from './utf8Text.js';

/** The form of the record of an ask that anyone may read. Each is of one market. */
export const PUBLIC_RECORD = 'public-ask-v2';

/** The form of the first records, each of every market of its ask. They say nothing of a read after an answer, and are read as ever. */
export const FIRST_PUBLIC_RECORD = 'public-ask-v1';

/** How the read after an answer ends where the number that the model was shown stands. An answer is a pick with this end alone. */
export const STOOD = 'stood';

/** What stands in the place of a model's name that is no plain token. With its space it is no such token itself. */
export const OTHER_MODEL = 'another model';

const MODEL_NAME = /^(?=.{1,64}$)[a-z0-9]+([.-][a-z0-9]+)*$/;
const HASH_OF_NOTHING_YET = sha256Hex('');
const HALF_OF_A_PAIR = /\p{Surrogate}/u;

const countForm = z.int().min(0);
const secondsForm = z.int().min(0);
const marketForm = z.enum(marketSchema.options);

/** The block of a read as a record holds it. */
export const blockForm = z.strictObject({ block: z.int().positive(), hash: z.string().regex(BLOCK_HASH), time: secondsForm });

const lineForm = z.union([z.number(), z.strictObject({ away: z.number(), home: z.number() })]);
const pricesForm = z.union([z.strictObject({ away: z.int(), home: z.int() }), z.strictObject({ over: z.int(), under: z.int() })]);

/** What the read after a call said of the number that the model was shown, with the number that the board had then. */
export const againForm = z.strictObject({
  end: z.enum([STOOD, 'moved', 'started', 'not settled']),
  why: z.enum(['not read', 'no number', 'too old']).nullable(),
  late: z.boolean(),
  read: blockForm.nullable(),
  line: lineForm.optional(),
  price: pricesForm.optional(),
  taken: secondsForm.optional(),
  changed: secondsForm.optional(),
});
export type Again = z.infer<typeof againForm>;

/** What stands for the read after a call until there is one. */
export const NOT_READ_YET: Again = { end: 'not settled', why: 'not read', late: false, read: null };

const firstTryForm = z.strictObject({
  at: secondsForm,
  seconds: z.number().min(0),
  sent: z.enum(['first', 'correction']),
  model: z.union([z.string().regex(MODEL_NAME), z.literal(OTHER_MODEL)]).nullable(),
  end: z.enum(['kept', 'faults', 'no answer']),
  why: z.enum(NO_ANSWER).nullable(),
  faults: z.array(z.strictObject({ place: z.string(), message: z.string() })),
  tokens: z.strictObject({
    input: countForm.nullable(),
    output: countForm.nullable(),
    cacheWritten: countForm.nullable(),
    cacheRead: countForm.nullable(),
  }),
  searches: countForm.nullable(),
  usd: z.number().min(0).nullable(),
  price: priceForm.nullable(),
});
const tryForm = firstTryForm.extend({ searched: z.array(searchedForm), again: againForm });

/** Whether each text in a value is whole Unicode, its names too. RFC 8785 refuses one with half of a pair. */
const isWhole = (value: unknown): boolean =>
  typeof value === 'string'
    ? !HALF_OF_A_PAIR.test(value)
    : typeof value !== 'object' || value === null || Object.entries(value).every(([name, each]) => isWhole(name) && isWhole(each));

const firstForm = z.strictObject({
  version: z.literal(FIRST_PUBLIC_RECORD),
  at: secondsForm,
  author: z.string().nullable(),
  game: z.strictObject({ id: z.int().positive(), league: z.string(), away: z.string(), home: z.string() }),
  read: blockForm,
  markets: z.array(z.strictObject({ market: marketForm, line: lineForm.optional(), price: pricesForm, taken: secondsForm, changed: secondsForm })),
  prompt: z.strictObject({ file: z.string(), version: z.string(), sha256: z.string().regex(SHA256_HEX) }),
  settings: z.strictObject({ model: z.string(), effort: z.string(), mostOutput: countForm, mostSearches: countForm }),
  input: z.strictObject({ version: z.string(), text: z.string() }),
  tries: z.array(firstTryForm).min(1),
  notAgain: z.enum(['started', 'old', 'secret', 'failed']).nullable(),
  stoppedBefore: z.array(secondsForm),
  answer: z.strictObject({ version: z.string(), said: z.unknown() }),
  cost: z.strictObject({ usd: z.number().min(0).nullable() }),
});

/** Why a call was not made where the cap on what a day's asks cost held it back. A record can have no try for this alone. */
export const HELD_BY_CAP = 'cap';

const currentForm = firstForm
  .extend({
    version: z.literal(PUBLIC_RECORD),
    after: z.string().regex(SHA256_HEX).nullable(),
    markets: firstForm.shape.markets.length(1),
    tries: z.array(tryForm),
    notAgain: z.enum(['started', 'secret', 'failed', HELD_BY_CAP]).nullable(),
  })
  .refine(({ tries, notAgain, answer, cost }) => tries.length > 0 || (notAgain === HELD_BY_CAP && answer.said === null && cost.usd === 0), { path: ['tries'] });

const recordForm = z.discriminatedUnion('version', [firstForm, currentForm]).refine(isWhole, { path: ['a text that is not whole Unicode'] });

/** The record of one ask that anyone may read. Null in it says that a thing is not known. */
export type PublicRecord = z.infer<typeof recordForm>;
type CurrentRecord = z.infer<typeof currentForm>;

/** A public record as its file holds it: its bytes, their SHA-256, and what they say. */
export interface KeptPublic {
  text: string;
  sha256: string;
  record: PublicRecord;
}

/** A time in milliseconds as a record holds it. */
const secondsOf = (ms: number): number => Math.floor(ms / MS_PER_SECOND);

/** The block of a read as a record holds it. */
export const blockIn = ({ number, hash, time }: BoardBlock): PublicRecord['read'] => ({ block: Number(number), hash, time: Number(time) });

/** A market's number as a record holds it: its line, its two prices, when it was last fetched and when it last changed. */
export function numberIn(market: MarketKey, number: MarketNumber) {
  const line = lineOf(market, number);
  return { ...(line === null ? {} : { line }), price: pricesOf(number) as z.infer<typeof pricesForm>, taken: secondsOf(number.pollCapturedAt), changed: secondsOf(number.changedAt) };
}

/** What a public record says of an ask before it says what came of it. A trial stands under no address. */
function askedOf({ entrant, author, game, league, away, home, block, asked, prompt, input, at }: Ask) {
  return {
    version: PUBLIC_RECORD,
    at: secondsOf(at),
    author,
    game: { id: Number(game), league, away, home },
    read: blockIn(block),
    markets: asked.map(({ market, number }) => ({ market, ...numberIn(market, number) })),
    prompt: { file: prompt.file, version: prompt.version, sha256: prompt.sha256 },
    settings: { model: entrant.model, effort: entrant.effort, mostOutput: entrant.mostOutput, mostSearches: entrant.search.most },
    input: { version: GAME_INPUT_VERSION, text: input },
  } as const;
}

/**
 * What a record tells of an ask: its tries, the time of each earlier call that was stopped before its end, and the SHA-256
 * of the public record of the answer that did not stand before it, or null.
 */
export interface Told extends Tried {
  stoppedBefore: readonly string[];
  after: string | null;
}

/**
 * The public record of an ask that reached a call, or that the cap held back before one, written as RFC 8785 says.
 *
 * @throws {NotWritten} when it would hold a key of this program, or a value of another form. Then no part of it is kept.
 */
export function publicRecordOf(ask: Ask, { tries, notAgain, stoppedBefore, after }: Told): KeptPublic {
  const said = tries.at(-1)?.checked?.said ?? null;
  const usd = sumOf(tries.map(({ cost }) => cost));
  return heldRecord({
    ...askedOf(ask),
    after,
    tries: tries.map(tryOf),
    notAgain: notAgain?.why ?? null,
    stoppedBefore: stoppedBefore.map((time) => secondsOf(Date.parse(time))),
    answer: { version: ANSWER_VERSION, said },
    cost: { usd: usd === null ? null : dollarsOf(usd) },
  });
}

/** @throws {NotWritten} as `publicRecordOf` does. */
function heldRecord(record: object): KeptPublic {
  const places = recordForm.safeParse(record).error?.issues.map(({ path }) => path.join('.')) ?? [];
  if (places.length > 0) throw new NotWritten(`The public record would have another form (${places.join(', ')}).`);
  const text = canonicalize(record);
  if (redactSecretsInJson(text) !== text) throw new NotWritten('The public record would hold a key of this program.');
  return readPublicRecord(Buffer.from(text));
}

/**
 * A record of an ask that reached a call, with its end: what the read after its last call said, and why there was no other
 * call where one was due.
 *
 * @throws {NotWritten} as `publicRecordOf` does.
 */
export function withEnd({ record: { tries, ...rest } }: KeptPublic, again: Again, notAgain: CurrentRecord['notAgain']): KeptPublic {
  return heldRecord({ ...rest, notAgain, tries: [...tries.slice(0, -1), { ...tries.at(-1), again }] });
}

/** Whether a record tells of a call: one with no try is of an ask that was held back until its game started. */
export const hasTry = ({ record }: KeptPublic): boolean => record.tries.length > 0;

/** Whether a record is what another one, whose last call came back, became by its end. */
export const isEndOf = (kept: KeptPublic, open: KeptPublic): boolean =>
  kept.record.version === PUBLIC_RECORD && hasTry(kept) && withEnd(kept, NOT_READ_YET, null).text === open.text;

function tryOf({ at, seconds, request, turn, checked, cost, price, again }: Try): CurrentRecord['tries'][number] {
  const isKept = checked?.faults.length === 0;
  return {
    at: secondsOf(at),
    seconds,
    sent: request.messages.length === 1 ? 'first' : 'correction',
    model: turn.model === null || MODEL_NAME.test(turn.model) ? turn.model : OTHER_MODEL,
    end: checked === null ? 'no answer' : isKept ? 'kept' : 'faults',
    why: turn.noAnswer,
    faults: checked?.publicFaults ?? [],
    tokens: tokensOf(turn),
    searches: searchesOf(turn),
    usd: cost === null ? null : dollarsOf(cost),
    price,
    searched: turn.searches.map(searchedOf),
    again,
  };
}

const usedForm = z.object({
  input_tokens: countForm.nullable().catch(null),
  output_tokens: countForm.nullable().catch(null),
  cache_creation_input_tokens: countForm.nullable().catch(null),
  cache_read_input_tokens: countForm.nullable().catch(null),
});

function tokensOf({ usage }: Turn): PublicRecord['tries'][number]['tokens'] {
  const used = usedForm.parse(usage ?? {});
  return { input: used.input_tokens, output: used.output_tokens, cacheWritten: used.cache_creation_input_tokens, cacheRead: used.cache_read_input_tokens };
}

/** Reads a public record from its bytes. Throws for bytes that are not UTF-8, of another form, or written in another way. */
export function readPublicRecord(bytes: Buffer): KeptPublic {
  const text = utf8Text(bytes);
  if (text === null) throw new Error('a public record is not UTF-8');
  const record = recordForm.parse(JSON.parse(text));
  if (canonicalize(record) !== text) throw new Error('a public record is written in another way');
  return { text, sha256: sha256Hex(bytes), record };
}

/** Whether a public record holds an answer that passed its check, whatever became of its number. */
export const hasAnswer = ({ record }: KeptPublic): boolean => record.answer.said !== null;

/** Whether the number of a record's answer stood at the read after it. The first records say nothing of one, and their answers all count. */
const hasStood = (record: PublicRecord): boolean => record.version === FIRST_PUBLIC_RECORD || record.tries.at(-1)?.again.end === STOOD;

/** Whether the read after a record's last call showed that the number had moved. The first records say nothing of one. */
export const hasMoved = ({ record }: KeptPublic): boolean => record.version === PUBLIC_RECORD && record.tries.at(-1)?.again.end === 'moved';

/** Whether the next ask of the same market names a record as the one that it follows: its number had moved, or the cap held back its next call. */
export const isFollowed = (kept: KeptPublic): boolean => hasMoved(kept) || kept.record.notAgain === HELD_BY_CAP;

/** What a record's answer says, or null where it is no pick. */
function saidIn(record: PublicRecord) {
  const { answer, game, markets } = record;
  return answer.said === null || !hasStood(record) ? null : answerForm(game.league, markets.map(({ market }) => market)).parse(answer.said);
}

/** The markets for which a public record has a pick to make an entry of: one at a number that was not too old when the market was asked. */
export const picksIn = ({ record }: KeptPublic): MarketKey[] =>
  saidIn(record) === null ? [] : record.markets.filter(({ taken }) => !isTooOld({ pollCapturedAt: taken * MS_PER_SECOND }, askedAt(record))).map(({ market }) => market);

/** When a record's markets were asked, in milliseconds: by the clock or by the block of the read, whichever is later. */
const askedAt = ({ at, read }: PublicRecord): number => Math.max(at, read.time) * MS_PER_SECOND;

/**
 * The entry of a public record's pick on one market. It is made from the record's bytes and from nothing else.
 *
 * @throws {NotWritten} when it does not fit its format.
 */
export function entryOf({ record, sha256 }: KeptPublic, market: MarketKey): string {
  const { said, on } = pickedOn(record, market);
  return heldText(MODEL_ENTRY_FORM, entryValue({ ...record, sha256 }, on, said));
}

function pickedOn(record: PublicRecord, market: MarketKey) {
  const said = saidIn(record);
  const on = record.markets.find((each) => each.market === market);
  const pick = said?.picks[market];
  if (said === null || on === undefined || pick === undefined) throw new Error(`the public record has no pick on the ${market}`);
  return { said: { facts: said.facts, pick }, on };
}

type Asked = Pick<PublicRecord, 'author' | 'game' | 'read' | 'prompt'> & { sha256: string };

function entryValue({ author, game, read, prompt, sha256 }: Asked, on: PublicRecord['markets'][number], { facts, pick }: { facts: object; pick: ModelPick }): unknown {
  const { close, ...picked } = pick;
  const { market, line, price, taken } = on;
  return {
    format: MODEL_PICK,
    author,
    game,
    market,
    ...(line === undefined ? {} : { line }),
    price,
    read: { block: read.block, taken, time: read.time },
    units: 1,
    asked: { prompt: prompt.sha256, record: sha256 },
    ...picked,
    ...(market === 'moneyline' ? { closePrice: close } : { closeLine: close }),
    ...facts,
  };
}

/**
 * Why the entries of an answer would not fit their format, by market, while the record that they will name is not there
 * yet: the hash of an empty text, which has the same length, stands in the place of its own.
 */
export function misfitsOf(ask: Ask, said: { facts: object; picks: Record<string, ModelPick> }): { market: MarketKey; why: string }[] {
  const { markets, ...asked } = askedOf(ask);
  return markets.flatMap((on) => {
    const pick = said.picks[on.market];
    if (pick === undefined) return [];
    try {
      heldText(MODEL_ENTRY_FORM, entryValue({ ...asked, author: ask.author ?? NO_AUTHOR, sha256: HASH_OF_NOTHING_YET }, on as PublicRecord['markets'][number], { facts: said.facts, pick }));
      return [];
    } catch (error) {
      if (!NotWritten.is(error)) throw error;
      return [{ market: on.market, why: error.message.replace(/\.$/, '') }];
    }
  });
}

/** The kept answer of a public record's pick on one market, from the record's bytes alone but for the entrant's name. */
export function keptAnswerOf({ record, sha256 }: KeptPublic, file: string, entrant: string, market: MarketKey): KeptAnswerV2 & Record<string, unknown> {
  const { said: { pick }, on } = pickedOn(record, market);
  const { side, ...rest } = pick;
  const line = on.line === undefined ? 0 : typeof on.line === 'number' ? on.line : on.line.home;
  const price = (on.price as Record<string, number>)[side];
  if (price === undefined) throw new Error(`the public record has no price of the ${side}`);
  const { block: number, hash, time } = record.read;
  return {
    version: KEPT_ANSWER_V2,
    entrant,
    game: String(record.game.id),
    market,
    side,
    lineTicks: Math.round(line * TICKS_PER_POINT),
    price,
    block: { number: String(number), hash, time: String(time) },
    ...rest,
    record: { file, sha256 },
  };
}

/** The name of a public record's file: whose ask it was, of which game, and the SHA-256 of its bytes. */
export const publicName = (entrant: string, game: string, sha256: string): string => `${entrant}.${game}.${sha256}.json`;

/**
 * Keeps a public record in a folder. Where its name is there already, the file is shared when its bytes are the record's.
 *
 * @throws {NotWritten} when they are not. The file stays as it is.
 */
export function keepPublic(folder: string, entrant: string, game: string, { text, sha256 }: KeptPublic): void {
  const path = join(folder, publicName(entrant, game, sha256));
  if (createFile(path, text) || hashAt(path) === sha256) return;
  throw new NotWritten("What has the public record's name already is not that record, or cannot be read.");
}

function hashAt(path: string): string | null {
  try {
    return sha256Hex(readFileSync(path));
  } catch {
    return null;
  }
}

/**
 * Every public record in a folder of an entrant's asks about a game, the earliest first, and the name of each file that
 * is not used: its bytes do not have the hash in its name, or are no public record.
 */
export function publicRecords(folder: string, entrant: string, game: string): { records: KeptPublic[]; notUsed: string[] } {
  const records: KeptPublic[] = [];
  const notUsed: string[] = [];
  for (const name of namesIn(folder).filter((each) => each.startsWith(`${entrant}.${game}.`) && each.endsWith('.json'))) {
    const bytes = readFileSync(join(folder, name));
    const read = name === publicName(entrant, game, sha256Hex(bytes)) ? readOrNull(bytes) : null;
    if (read === null) notUsed.push(name);
    else records.push(read);
  }
  return { records: records.sort((one, other) => one.record.at - other.record.at), notUsed };
}

function readOrNull(bytes: Buffer): KeptPublic | null {
  try {
    return readPublicRecord(bytes);
  } catch {
    return null;
  }
}
