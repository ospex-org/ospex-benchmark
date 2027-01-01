import { z } from 'zod';
import { BASELINE_RULES_LEAGUES } from './baselineRules.js';
import { DEFAULT_OSPEX_API_URL, envValue } from './config.js';
import { faultsOf } from './marketNumber.js';
import { MS_PER_SECOND, readEveryEntry, readGame, shown, startSchema, type BoardBlock, type BoardGame, type EntryOfGame } from './publicBoard.js';

/** A game that has not started, as one read of the board gave it. */
export interface PlannedGame {
  gameId: string;
  league: string;
  away: string;
  home: string;
  /** Its start, in milliseconds. */
  startsAt: number;
  /** The number of the block at which the board was read, and that block's time in milliseconds. */
  block: number;
  readAt: number;
  /** The time now, in milliseconds: this machine's clock, or that block's time where the clock is behind it. */
  now: number;
}

/** What is read here of a game's entry on the board, with the time and the number of the block of that read. */
const entrySchema = z.object({
  start: startSchema,
  read: startSchema,
  block: startSchema,
  identity: shown(z.object({ home: z.string(), away: z.string() })),
});

/** What a read of the board says of a game that has not started, now or at that read; or why it cannot be used. */
export function plannedGame(game: BoardGame, block: BoardBlock, clock: number): PlannedGame | string {
  const { gameId, league } = game;
  const entry = entrySchema.safeParse({ ...game, read: block.time, block: block.number });
  if (!entry.success) return otherForm(gameId, entry.error);
  const { identity } = entry.data;
  const startsAt = Number(entry.data.start) * MS_PER_SECOND;
  const readAt = Number(entry.data.read) * MS_PER_SECOND;
  const now = Math.max(clock, readAt);
  if (hasStarted(startsAt, now)) return startedWords(gameId);
  if (!identity.shown) return `The board does not show the teams of game ${gameId} (${identity.why}).`;
  const { away, home } = identity.value;
  return { gameId, league, away, home, startsAt, block: Number(entry.data.block), readAt, now };
}

/** What is said of a game whose entry on the board has another form. */
export const otherForm = (game: string, error: z.ZodError): string => `The board's entry of game ${game} has another form (${faultsOf(error)}).`;

/** Whether a game that starts at a time has started, both in milliseconds. */
export const hasStarted = (start: number, now: number): boolean => start <= now;

/** What is said of a game that has started. */
export const startedWords = (game: string): string => `Game ${game} has started.`;

/** One game as a read of the public board lists it, with the block of that read; or why there is none. */
export type Listed = { game: BoardGame; block: BoardBlock } | string;

/** Reads the public board now for one game. */
export async function readListed(gameId: string): Promise<Listed> {
  const read = await readGame(boardUrl(), gameId, BASELINE_RULES_LEAGUES);
  if (read.kind === 'listed') return read;
  return read.kind === 'not read' ? notReadWords(read.why) : notThereWords(gameId);
}

/** Every game that one read of the public board gave, soonest start first, and what could not be read of it, a line for each part. */
export interface WholeBoard {
  games: readonly EntryOfGame[];
  gaps: readonly string[];
  /** One game as this read lists it, or why there is none. */
  listed: (game: string) => Listed;
}

/** Reads the public board now, whole. */
export async function readWholeBoard(): Promise<WholeBoard> {
  const { games, gaps } = await readEveryEntry(boardUrl(), BASELINE_RULES_LEAGUES);
  const byNumber = new Map(games.map((entry) => [entry.game.gameId, entry]));
  const lines = gaps.map(({ what, why }) => `${what}: ${why}`);
  return { games, gaps: lines, listed: (game) => byNumber.get(game) ?? (lines.length === 0 ? notThereWords(game) : notReadWords(lines.join('; '))) };
}

const boardUrl = (): string => envValue('OSPEX_API_URL') ?? DEFAULT_OSPEX_API_URL;
const notReadWords = (why: string): string => `The board was not read: ${why}.`;
const notThereWords = (game: string): string => `Game ${game} is not on the board, which was read to its end for ${BASELINE_RULES_LEAGUES.join(' and ')}.`;
