import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { replaceFile } from './durableFile.js';
import { blockSchema, boardLineSchema, marketSchema, sideSchema, type BoardBlock, type BoardLine, type SideName } from './publicBoard.js';
import { parsedJson, takeEndingSchema, type TakeEnding } from './takeRun.js';
import type { MarketKey } from './types.js';

const FILE_VERSION = 'pick-file-v1';
const INDENT = 2;

/** The refusals after which a person has to look: this program and `take` do not agree on what was asked. */
const FOR_A_PERSON: ReadonlySet<string> = new Set(['ANOTHER_PICK', 'ARGUMENTS']);
/** The refusals that do not rule out an order: the record may be saved, or the line hides what happened. */
const ORDER_MAY_EXIST: ReadonlySet<string> = new Set(['RECORD_NOT_SAVED', 'WITHHELD']);

const seenSchema = { firstSeen: z.string(), lastSeen: z.string() };

const askSchema = z.object({
  side: sideSchema,
  lineTicks: z.number().int(),
  rules: z.string(),
  board: z.object({ block: blockSchema, line: boardLineSchema }),
});

const pickFileSchema = z
  .object({
    version: z.literal(FILE_VERSION),
    decision: z.string(),
    entrant: z.string(),
    game: z.string(),
    market: marketSchema,
    status: z.enum(['free', 'fixed', 'final', 'for a person']),
    asked: z.array(
      askSchema.extend({ ...seenSchema, answered: z.boolean(), endings: z.array(takeEndingSchema.extend(seenSchema)) }),
    ),
    noBet: z.array(z.object({ reason: z.string(), rules: z.string(), block: blockSchema, firstSeen: z.string() })),
  })
  .refine(({ status, asked }) => status === 'free' || asked.length > 0, 'a pick that is not free has been asked')
  .refine((file) => file.decision === decisionOf(file), "a decision's name is made of the entrant, the game and the market");

/**
 * What one pick's file holds. `free`: the next pass decides it from the board. `fixed`: an order may exist,
 * so only what was asked last is asked again. `final`: it is never run again. `for a person`: neither.
 */
export type PickFile = z.infer<typeof pickFileSchema>;
export type PickStatus = PickFile['status'];
/** What is asked of `take` for a pick, and what that was decided from. */
export type Ask = z.infer<typeof askSchema>;

/** One pick: one entrant in one game on one market. */
export interface PickName {
  entrant: string;
  game: string;
  market: MarketKey;
}

/**
 * What was decided for one entrant on one market of a game, by the rules or by a model: a bet and the board's line
 * for it, or why there is none. `rules` names what decided it, and `block` is the board's block that it was decided from.
 */
export type Decision = { entrant: string; market: MarketKey; rules: string; block: BoardBlock } & (
  | { kind: 'bet'; side: SideName; lineTicks: number; line: BoardLine }
  | { kind: 'no bet'; reason: string }
);

/** The one name that a pick ever has with `take`. */
export const decisionOf = ({ entrant, game, market }: PickName): string => `${entrant}.${game}.${market}`;

export const pickPath = (folder: string, pick: PickName): string => join(folder, `${decisionOf(pick)}.json`);

/** A pick of which nothing is known yet. */
export function newPick(pick: PickName): PickFile {
  return { version: FILE_VERSION, decision: decisionOf(pick), ...pick, status: 'free', asked: [], noBet: [] };
}

/** A pick's file, or null when there is none. `unreadable` is any other case: it never means that nothing is known. */
export const readPick = (folder: string, pick: PickName): PickFile | null | 'unreadable' => readNamed(folder, pick, pickFileSchema);

/**
 * What a folder's file for a pick holds, by its schema, or null when there is no such file. `unreadable` is any
 * other case, a file that says that it is another pick's included.
 */
export function readNamed<T extends PickName>(
  folder: string,
  pick: PickName,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): T | null | 'unreadable' {
  let text: string;
  try {
    text = readFileSync(pickPath(folder, pick), 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable';
  }
  const read = schema.safeParse(parsedJson(text));
  return read.success && decisionOf(read.data) === decisionOf(pick) ? read.data : 'unreadable';
}

export function savePick(folder: string, file: PickFile): void {
  replaceFile(pickPath(folder, file), `${JSON.stringify(file, null, INDENT)}\n`);
}

/** The pick as it stands while `take` runs for it: fixed, and marked as not yet answered. */
export function withAsk(file: PickFile, ask: Ask, at: string): PickFile {
  const last = file.asked.at(-1);
  const repeated = last !== undefined && last.side === ask.side && last.lineTicks === ask.lineTicks && last.rules === ask.rules;
  const asked = repeated
    ? replaceLast(file.asked, { ...last, lastSeen: at, answered: false })
    : [...file.asked, { ...ask, firstSeen: at, lastSeen: at, answered: false, endings: [] }];
  return { ...file, status: 'fixed', asked };
}

/** The pick once a run has ended. `before` is its status as it stood before that run was asked. */
export function withEnding(file: PickFile, before: PickStatus, ending: TakeEnding, at: string): PickFile {
  const ask = file.asked.at(-1);
  if (ask === undefined) throw new Error('an ending needs what was asked');
  const last = ask.endings.at(-1);
  const endings =
    last !== undefined && sameEnding(last, ending)
      ? replaceLast(ask.endings, { ...last, lastSeen: at })
      : [...ask.endings, { ...ending, firstSeen: at, lastSeen: at }];
  const status = statusAfter(ending);
  return {
    ...file,
    status: status === 'free' && before !== 'free' ? before : status,
    asked: replaceLast(file.asked, { ...ask, answered: true, endings }),
  };
}

/** Whether a run ended otherwise than the pick's last one. After a run that was cut off, any ending is another. */
export function isNewEnding(file: PickFile, ending: TakeEnding): boolean {
  const ask = file.asked.at(-1);
  const last = ask?.answered === true ? ask.endings.at(-1) : undefined;
  return last === undefined || !sameEnding(last, ending);
}

/** The pick with a reason for no bet, or the same object when that reason is the last one already. */
export function withNoBet(file: PickFile, reason: string, rules: string, block: BoardBlock, at: string): PickFile {
  if (file.noBet.at(-1)?.reason === reason) return file;
  return { ...file, noBet: [...file.noBet, { reason, rules, block, firstSeen: at }] };
}

function statusAfter({ problem, state, refusal, orderHash }: TakeEnding): PickStatus {
  if (problem !== null) return 'fixed';
  if (state === 'filled' || state === 'started') return 'final';
  if (state === 'refused' && refusal !== null && FOR_A_PERSON.has(refusal)) return 'for a person';
  if (orderHash !== null || (refusal !== null && ORDER_MAY_EXIST.has(refusal))) return 'fixed';
  if (state === 'no quote') return 'free';
  return state === 'refused' && refusal !== null ? 'free' : 'fixed';
}

function sameEnding(a: TakeEnding, b: TakeEnding): boolean {
  return a.problem === b.problem && a.state === b.state && a.refusal === b.refusal && a.orderHash === b.orderHash;
}

const replaceLast = <T>(list: readonly T[], last: T): T[] => [...list.slice(0, -1), last];
