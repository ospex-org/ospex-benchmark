import { BaselineRulesError, runBaselineRules, type BaselineRulesInput, type BaselineRulesPick } from './baselineRules.js';
import { rowsAt, type EntrantRow } from './entrants.js';
import { entryText, hasEntry, keepEntry, NotWritten, type ReadMarket } from './entry.js';
import { RULE_PICK } from './entryForm.js';
import { marketNumber, type Offered } from './marketNumber.js';
import { americanToDecimal } from './odds.js';
import { marketsOf, type PickName } from './pickName.js';
import { plannedGame } from './plannedGame.js';
import { gameName, type BoardBlock, type BoardGame, type SideName } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** Where the rules' entries go, under whose addresses, and what is said of each. */
export interface RuleEntries {
  home: string;
  rows: readonly EntrantRow[];
  clock: () => number;
  /** An entry was written. */
  wrote: (pick: PickName, side: SideName) => void;
  /** A pick has an entry already, which stays. */
  stands: (pick: PickName) => void;
  /** Something has no entry: what, and why. */
  fails: (what: string, why: string) => void;
}

/**
 * Writes the entries that these rules have not written yet for one game, from the market's number as the board gave it.
 * Each market is decided alone, so one with no number, or with one that is too old, holds back no other.
 */
export function writeRuleEntries(game: BoardGame, block: BoardBlock, entrants: readonly string[], to: RuleEntries): void {
  const planned = plannedGame(game, block, to.clock());
  if (typeof planned === 'string') return to.fails(gameName(game.gameId), planned);
  for (const market of marketsOf(game.league)) {
    const what = `${gameName(game.gameId)}, ${market}`;
    const number = marketNumber(game, market, planned.now);
    if ('why' in number) {
      to.fails(what, number.why);
      continue;
    }
    try {
      writeMarket({ planned, market, number }, entrants, to);
    } catch (error) {
      if (!(error instanceof BaselineRulesError || error instanceof NotWritten)) throw error;
      to.fails(what, error.message);
    }
  }
}

function writeMarket(read: ReadMarket, entrants: readonly string[], { home, rows, clock, wrote, stands, fails }: RuleEntries): void {
  const { planned: { gameId, league, block, startsAt }, market, number } = read;
  const counting = rowsAt(rows, block);
  for (const { participantId: entrant, policyVersion: rules, side } of rulePicks(league, market, number)) {
    if (!entrants.includes(entrant)) continue;
    const pick: PickName = { entrant, game: gameId, market };
    const row = counting.find((each) => each.entrant === entrant);
    if (hasEntry(home, pick)) stands(pick);
    else if (row === undefined) fails(entrant, 'it is not in the list of entrants');
    else if (keepEntry(home, pick, entryText(row.address, read, { format: RULE_PICK, rule: entrant, rules, side, units: 1 }), startsAt, clock)) wrote(pick, side);
    else stands(pick);
  }
}

type RulePick = ReturnType<typeof runBaselineRules>[number] & BaselineRulesPick;

/** What the rules pick on one market of a game at the market's number. */
export const rulePicks = (league: string, market: MarketKey, offered: Offered): RulePick[] =>
  runBaselineRules({ league, ...offerOf(market, offered) }).filter((answer): answer is RulePick => answer.kind === 'pick');

function offerOf(market: MarketKey, { lineTicks, sides: [away, home] }: Offered): Pick<BaselineRulesInput, 'sideMarket' | 'total'> {
  if (market === 'total') return { sideMarket: null, total: { lineTicks } };
  if (market === 'spread') return { sideMarket: { market, homeLineTicks: lineTicks }, total: null };
  return { sideMarket: { market, homeDecimal: americanToDecimal(home.price), awayDecimal: americanToDecimal(away.price) }, total: null };
}

/** Whether each of these rules has its one entry for a game, whichever of the league's markets it picks on. */
export const allWritten = (home: string, entrants: readonly string[], { gameId, league }: { gameId: string; league: string }): boolean =>
  entrants.every((entrant) => marketsOf(league).some((market) => hasEntry(home, { entrant, game: gameId, market })));
