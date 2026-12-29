import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { answersFolder } from './agentsHome.js';
import { canonicalize } from './canonical.js';
import { redactSecretsInJson } from './config.js';
import { createFile } from './durableFile.js';
import { ENTRY_FORMS, type PERSON_PICK, type RULE_PICK } from './entryForm.js';
import { faultsOf, lineOf, pricesOf, type MarketNumber } from './marketNumber.js';
import { decisionOf, type PickName } from './pickName.js';
import { hasStarted, startedWords, type PlannedGame } from './plannedGame.js';
import { MS_PER_SECOND, type SideName } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The most bytes of an entry, which is the most that the recorder takes. */
export const MOST_BYTES = 4096;

/** An entry that is not written. Its message says why, and holds nothing of a key. */
export class NotWritten extends Error {}

/** One market of a game, as one read of the board gave it. */
export interface ReadMarket {
  planned: PlannedGame;
  market: MarketKey;
  number: MarketNumber;
}

/** What an entry says of its pick, beside the game and the market's number. */
export type Pick =
  | { format: typeof RULE_PICK; rule: string; rules: string; side: SideName; units: 1 }
  | { format: typeof PERSON_PICK; side: SideName; units: number; words: string | null };

/**
 * The text of an entry, whose UTF-8 bytes are the entry: one pick under one address, written as RFC 8785 says. Each time
 * is in whole seconds, rounded down.
 *
 * @throws {NotWritten} for one that does not fit its format, or that holds a key of this program.
 */
export function entryText(author: string, { planned, market, number }: ReadMarket, pick: Pick): string {
  const { away, home, gameId, league, block, readAt } = planned;
  const line = lineOf(market, number);
  const read = ENTRY_FORMS[pick.format].safeParse({
    author,
    ...pick,
    game: { away, home, id: Number(gameId), league },
    market,
    ...(line === null ? {} : { line }),
    price: pricesOf(number),
    read: { block, taken: secondsOf(number.pollCapturedAt), time: secondsOf(readAt) },
  });
  if (!read.success) throw new NotWritten(`The entry does not fit its format (${faultsOf(read.error)}).`);
  const text = canonicalize(read.data);
  if (redactSecretsInJson(text) !== text) throw new NotWritten('The entry holds a key of this program.');
  if (Buffer.byteLength(text) > MOST_BYTES) throw new NotWritten(`The entry has more than ${MOST_BYTES} bytes.`);
  return text;
}

const secondsOf = (ms: number): number => Math.floor(ms / MS_PER_SECOND);

/** The name of an entry's file, which holds its bytes and nothing else. */
export const entryName = (pick: PickName): string => `${decisionOf(pick)}.entry`;

const entryPath = (home: string, pick: PickName): string => join(answersFolder(home), entryName(pick));

export const hasEntry = (home: string, pick: PickName): boolean => existsSync(entryPath(home, pick));

/**
 * Keeps an entry in its file, once, and only before its game starts: the clock is read when the file is whole and has no
 * name yet.
 *
 * @returns false when that pick has an entry already, which stays as it is.
 * @throws {NotWritten} when the game has started.
 */
export const keepEntry = (home: string, pick: PickName, text: string, startsAt: number, clock: () => number): boolean =>
  createFile(entryPath(home, pick), text, () => {
    if (hasStarted(startsAt, clock())) throw new NotWritten(startedWords(pick.game));
  });
