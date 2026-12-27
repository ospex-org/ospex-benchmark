import type { MarketKey } from './types.js';

/**
 * Six fixed entrants. For each game, each of them picks on one of the game's two markets.
 *
 * | Entrant              | Market | Takes                                             |
 * | -------------------- | ------ | ------------------------------------------------- |
 * | `baseline-home`      | side   | the home team                                     |
 * | `baseline-away`      | side   | the away team                                     |
 * | `baseline-favorite`  | side   | on a spread, the team that gives points; on a     |
 * |                      |        | moneyline, the team at the lower decimal price;   |
 * |                      |        | the home team when the two are level              |
 * | `baseline-underdog`  | side   | the team that `baseline-favorite` does not take   |
 * | `baseline-over`      | total  | over                                              |
 * | `baseline-under`     | total  | under                                             |
 *
 * The side market is the spread for `nba` and the moneyline for `nhl`. The leagues, their markets
 * and the six rules are all fixed by this version: a change to any of them is a new version.
 */
export const BASELINE_RULES_VERSION = 'baseline-rules-v1';

/** The six entrants, in the order in which every game is answered. */
export const BASELINE_RULES_PARTICIPANTS = Object.freeze([
  'baseline-home',
  'baseline-away',
  'baseline-favorite',
  'baseline-underdog',
  'baseline-over',
  'baseline-under',
] as const);

export type BaselineRulesParticipantId = (typeof BASELINE_RULES_PARTICIPANTS)[number];

export const SIDE_MARKET_NOT_OFFERED = 'side market not offered';
export const TOTAL_NOT_OFFERED = 'total not offered';

/** A spread as it is offered. `homeLineTicks` is the home team's handicap in tenths: -35 is -3.5. */
export interface SpreadOffer {
  market: 'spread';
  homeLineTicks: number;
}

/** A moneyline as it is offered, in decimal prices. */
export interface MoneylineOffer {
  market: 'moneyline';
  homeDecimal: number;
  awayDecimal: number;
}

/** A total as it is offered. `lineTicks` is the total in tenths: 2205 is 220.5. */
export interface TotalOffer {
  lineTicks: number;
}

/**
 * One game's league and markets at one moment. `null` says that a market is not offered. Where the
 * numbers came from, how old they are and which game they belong to are the caller's to hold.
 */
export interface BaselineRulesInput {
  league: string;
  sideMarket: SpreadOffer | MoneylineOffer | null;
  total: TotalOffer | null;
}

/**
 * A pick in the matching contract's own units. `lineTicks` is "The line, scaled by 10: for a spread,
 * the home team's handicap; for a total, the total; for a moneyline, zero". It is the same number for
 * both teams: the away team at +3.5 is `side: 'away'` with `lineTicks: -35`.
 */
export interface BaselineRulesPick {
  kind: 'pick';
  market: MarketKey;
  side: 'home' | 'away' | 'over' | 'under';
  lineTicks: number;
}

/** The answer of an entrant whose market is not offered. */
export interface BaselineRulesAbsence {
  kind: 'absent';
  reason: typeof SIDE_MARKET_NOT_OFFERED | typeof TOTAL_NOT_OFFERED;
}

export type BaselineRulesAnswer = {
  policyVersion: typeof BASELINE_RULES_VERSION;
  participantId: BaselineRulesParticipantId;
} & (BaselineRulesPick | BaselineRulesAbsence);

export type BaselineRulesErrorCode =
  | 'league_not_covered'
  | 'wrong_side_market'
  | 'bad_line_ticks'
  | 'total_not_positive'
  | 'bad_price';

/** An argument that was refused. No entrant has an answer for that game. */
export class BaselineRulesError extends Error {
  constructor(
    readonly code: BaselineRulesErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = 'BaselineRulesError';
  }
}

/** The markets that a league's side market can be. */
export type SideMarket = 'spread' | 'moneyline';

type SideRoles = { favorite: 'home'; underdog: 'away' } | { favorite: 'away'; underdog: 'home' };

type SideBoard = { market: SideMarket; lineTicks: number } & SideRoles;

interface Board {
  side: SideBoard | null;
  total: TotalOffer | null;
}

type Rule = (board: Board) => BaselineRulesPick | BaselineRulesAbsence;

const SIDE_MARKET_BY_LEAGUE: ReadonlyMap<string, SideMarket> = new Map<string, SideMarket>([
  ['nba', 'spread'],
  ['nhl', 'moneyline'],
]);

const MAX_LINE_TICKS = 1_000_000;
const MONEYLINE_LINE_TICKS = 0;
const STAKE_ONLY_DECIMAL = 1;

const HOME_FAVORED: SideRoles = { favorite: 'home', underdog: 'away' };
const AWAY_FAVORED: SideRoles = { favorite: 'away', underdog: 'home' };

const RULES: Readonly<Record<BaselineRulesParticipantId, Rule>> = {
  'baseline-home': sideRule(() => 'home'),
  'baseline-away': sideRule(() => 'away'),
  'baseline-favorite': sideRule((roles) => roles.favorite),
  'baseline-underdog': sideRule((roles) => roles.underdog),
  'baseline-over': totalRule('over'),
  'baseline-under': totalRule('under'),
};

/** The leagues that these rules cover. */
export const BASELINE_RULES_LEAGUES: readonly string[] = [...SIDE_MARKET_BY_LEAGUE.keys()];

/**
 * The side market of a league that these rules cover.
 *
 * @throws {BaselineRulesError}
 */
export function sideMarketOf(league: string): SideMarket {
  const market = SIDE_MARKET_BY_LEAGUE.get(league);
  if (market === undefined) {
    throw new BaselineRulesError('league_not_covered', `these rules do not cover the league "${league}"`);
  }
  return market;
}

/**
 * One answer for each entrant, in the order of `BASELINE_RULES_PARTICIPANTS`: a pick, or the name of
 * the market that is not offered. An argument that is not valid is refused whole, before any answer.
 *
 * @throws {BaselineRulesError}
 */
export function runBaselineRules(input: BaselineRulesInput): BaselineRulesAnswer[] {
  const board: Board = {
    side: readSideMarket(input.league, input.sideMarket),
    total: readTotal(input.total),
  };
  return BASELINE_RULES_PARTICIPANTS.map((participantId) => ({
    policyVersion: BASELINE_RULES_VERSION,
    participantId,
    ...RULES[participantId](board),
  }));
}

function sideRule(team: (roles: SideRoles) => 'home' | 'away'): Rule {
  return ({ side }) =>
    side === null
      ? { kind: 'absent', reason: SIDE_MARKET_NOT_OFFERED }
      : { kind: 'pick', market: side.market, side: team(side), lineTicks: side.lineTicks };
}

function totalRule(side: 'over' | 'under'): Rule {
  return ({ total }) =>
    total === null
      ? { kind: 'absent', reason: TOTAL_NOT_OFFERED }
      : { kind: 'pick', market: 'total', side, lineTicks: total.lineTicks };
}

function readSideMarket(league: string, offer: BaselineRulesInput['sideMarket']): SideBoard | null {
  const leagueMarket = sideMarketOf(league);
  if (offer === null) return null;
  if (offer.market !== leagueMarket) {
    throw new BaselineRulesError(
      'wrong_side_market',
      `the side market of "${league}" is the ${leagueMarket}, not the ${offer.market}`,
    );
  }
  return offer.market === 'spread' ? readSpread(offer) : readMoneyline(offer);
}

function readSpread(offer: SpreadOffer): SideBoard {
  const lineTicks = readLineTicks('the home handicap', offer.homeLineTicks);
  return { market: 'spread', lineTicks, ...(lineTicks <= 0 ? HOME_FAVORED : AWAY_FAVORED) };
}

function readMoneyline(offer: MoneylineOffer): SideBoard {
  const home = readPrice('the home price', offer.homeDecimal);
  const away = readPrice('the away price', offer.awayDecimal);
  return {
    market: 'moneyline',
    lineTicks: MONEYLINE_LINE_TICKS,
    ...(home <= away ? HOME_FAVORED : AWAY_FAVORED),
  };
}

function readTotal(offer: TotalOffer | null): TotalOffer | null {
  if (offer === null) return null;
  const lineTicks = readLineTicks('the total', offer.lineTicks);
  if (lineTicks <= 0) {
    throw new BaselineRulesError('total_not_positive', `the total must be above zero, not ${lineTicks}`);
  }
  return { lineTicks };
}

function readLineTicks(name: string, value: number): number {
  if (!Number.isInteger(value) || Math.abs(value) > MAX_LINE_TICKS) {
    throw new BaselineRulesError(
      'bad_line_ticks',
      `${name} must be a whole number of tenths within ${MAX_LINE_TICKS} either way, not ${value}`,
    );
  }
  return value;
}

function readPrice(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= STAKE_ONLY_DECIMAL) {
    throw new BaselineRulesError(
      'bad_price',
      `${name} must be a finite decimal above ${STAKE_ONLY_DECIMAL}, not ${value}`,
    );
  }
  return value;
}
