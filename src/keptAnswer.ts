import { answersFolder } from './agentsHome.js';
import { KEPT_ANSWER_VERSION, keptAnswerSchema } from './keptAnswerForm.js';
import { readNamed, type Decision } from './pickFile.js';
import { marketsOf } from './pickName.js';
import { offerOf, type BoardBlock, type BoardGame } from './publicBoard.js';

const NO_ANSWER = 'there is no kept answer for this market';
const NOT_USABLE = 'its kept answer cannot be read, or does not fit its name or its market';
const NO_SIDE = 'the model gave no pick';

/**
 * One decision for each of the game's two markets, by one entrant's kept answers alone. A bet takes the answer's
 * side, and only while the board offers the line that the model was shown. Its block is the one that the model
 * was shown, and its line is as the board offers it now.
 *
 * @throws {BaselineRulesError} for a league whose side market is not known.
 */
export function decideFromAnswers(home: string, entrant: string, game: BoardGame, block: BoardBlock): Decision[] {
  return marketsOf(game.league).map((market) => {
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

const lineMoved = (shown: number, offered: number): string =>
  `the model was shown the line ${shown}, and the line is now ${offered}, in tenths of a point`;
