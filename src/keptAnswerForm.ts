import { z } from 'zod';
import { blockSchema, marketSchema, sideSchema, SIDES_OF_MARKET, type BoardBlock, type SideName } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The form of a kept answer that `picks` places. It uses no file of another form. */
export const KEPT_ANSWER_VERSION = 'kept-answer-v1';

export const keptAnswerSchema = z
  .object({
    version: z.literal(KEPT_ANSWER_VERSION),
    entrant: z.string(),
    game: z.string(),
    market: marketSchema,
    side: sideSchema.nullable(),
    lineTicks: z.number().int(),
    block: blockSchema,
  })
  .refine(({ market, side }) => side === null || isSideOf(market, side), 'a side is one of its market');

/**
 * What is read of a model's answer for one market of one game: any other field beside these is ignored. A `side`
 * of null says that the model gave no pick. `lineTicks` is the line that the model was shown, in tenths of a
 * point and 0 for a moneyline, and `block` is the board's block that it was shown.
 */
export type KeptAnswer = z.infer<typeof keptAnswerSchema>;

/** The form in which `ask` keeps an answer. */
export const KEPT_ANSWER_V2 = 'kept-answer-v2';

/**
 * The second form of a kept answer, beside what the model said of its pick. `lineTicks` and `price` are what the pick
 * is recorded at: the market's line as the model was shown it, which is the total or the home team's spread in tenths
 * of a point and 0 for a moneyline, and the market's American price for the side that was picked. `block` is the
 * board's block of that read.
 */
export interface KeptAnswerV2 {
  version: typeof KEPT_ANSWER_V2;
  entrant: string;
  game: string;
  market: MarketKey;
  side: SideName;
  lineTicks: number;
  price: number;
  block: BoardBlock;
}

function isSideOf(market: MarketKey, side: SideName): boolean {
  const sides: readonly SideName[] = SIDES_OF_MARKET[market];
  return sides.includes(side);
}
