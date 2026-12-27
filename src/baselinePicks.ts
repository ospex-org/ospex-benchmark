import {
  runBaselineRules,
  sideMarketOf,
  TOTAL_NOT_OFFERED,
  type BaselineRulesInput,
  type BaselineRulesParticipantId,
  type SideMarket,
} from './baselineRules.js';
import { offerOf, type BoardGame, type BoardLine, type SideName } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** What the rules make of one entrant in one game: a bet and the line it was decided from, or why there is none. */
export type BaselineDecision = { entrant: BaselineRulesParticipantId; market: MarketKey; rules: string } & (
  | { kind: 'bet'; side: SideName; lineTicks: number; line: BoardLine }
  | { kind: 'no bet'; reason: string }
);

const NO_PICK = 'the rules gave no pick';

/**
 * Asks the rules once for one game as the board gave it: six decisions, in the rules' own order.
 *
 * @throws {BaselineRulesError} for a league or a line that the rules refuse.
 */
export function decideBaselines(game: BoardGame): BaselineDecision[] {
  const sideMarket = sideMarketOf(game.league);
  const side = offerOf(game, sideMarket);
  const total = offerOf(game, 'total');
  const answers = runBaselineRules({
    league: game.league,
    sideMarket: side.offered ? sideInput(sideMarket, side.line) : null,
    total: total.offered ? { lineTicks: total.line.lineTicks } : null,
  });
  return answers.map((answer) => {
    const absent = answer.kind === 'absent';
    const market = absent ? (answer.reason === TOTAL_NOT_OFFERED ? 'total' : sideMarket) : answer.market;
    const offer = market === 'total' ? total : side;
    const asked = { entrant: answer.participantId, market, rules: answer.policyVersion };
    if (!offer.offered) return { ...asked, kind: 'no bet', reason: offer.reason };
    if (absent) return { ...asked, kind: 'no bet', reason: NO_PICK };
    return { ...asked, kind: 'bet', side: answer.side, lineTicks: answer.lineTicks, line: offer.line };
  });
}

function sideInput(market: SideMarket, line: BoardLine): BaselineRulesInput['sideMarket'] {
  if (market === 'spread') return { market, homeLineTicks: line.lineTicks };
  return {
    market,
    homeDecimal: Number(line.prices.home?.priceDecimal),
    awayDecimal: Number(line.prices.away?.priceDecimal),
  };
}
