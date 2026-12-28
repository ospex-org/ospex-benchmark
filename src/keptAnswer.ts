import { join } from 'node:path';
import { z } from 'zod';
import { sideMarketOf } from './baselineRules.js';
import { readNamed, type Decision } from './pickFile.js';
import { blockSchema, marketSchema, offerOf, sideSchema, SIDES_OF_MARKET, type BoardBlock, type BoardGame, type SideName } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The form of a kept answer. A file of another form is not used. */
export const KEPT_ANSWER_VERSION = 'kept-answer-v1';

const NO_ANSWER = 'there is no kept answer for this market';
const NOT_USABLE = 'its kept answer cannot be read, or does not fit its name or its market';
const NO_SIDE = 'the model gave no pick';

const keptAnswerSchema = z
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

/** The folder of the kept answers. The file of each is named as its pick's own file is. */
export const answersFolder = (home: string): string => join(home, 'answers');

/**
 * One decision for each of the game's two markets, by one entrant's kept answers alone. A bet takes the answer's
 * side, and only while the board offers the line that the model was shown. Its block is the one that the model
 * was shown, and its line is as the board offers it now.
 *
 * @throws {BaselineRulesError} for a league whose side market is not known.
 */
export function decideFromAnswers(home: string, entrant: string, game: BoardGame, block: BoardBlock): Decision[] {
  const markets: MarketKey[] = [sideMarketOf(game.league), 'total'];
  return markets.map((market) => {
    const named = { entrant, market, rules: KEPT_ANSWER_VERSION };
    const noBet = (reason: string): Decision => ({ ...named, block, kind: 'no bet', reason });
    const answer = readNamed(answersFolder(home), { entrant, game: game.gameId, market }, keptAnswerSchema);
    if (answer === null) return noBet(NO_ANSWER);
    if (answer === 'unreadable') return noBet(NOT_USABLE);
    if (answer.side === null) return noBet(NO_SIDE);
    const offer = offerOf(game, market);
    if (!offer.offered) return noBet(offer.reason);
    const { lineTicks } = offer.line;
    if (lineTicks !== answer.lineTicks) return noBet(lineMoved(answer.lineTicks, lineTicks));
    return { ...named, block: answer.block, kind: 'bet', side: answer.side, lineTicks, line: offer.line };
  });
}

function isSideOf(market: MarketKey, side: SideName): boolean {
  const sides: readonly SideName[] = SIDES_OF_MARKET[market];
  return sides.includes(side);
}

const lineMoved = (shown: number, offered: number): string =>
  `the model was shown the line ${shown}, and the line is now ${offered}, in tenths of a point`;
