import { join } from 'node:path';
import { sideMarketOf } from './baselineRules.js';
import type { MarketKey } from './types.js';

/** A game's number as the board gives it: digits with no leading zero. */
export const GAME_ID = /^[1-9][0-9]*$/;

/**
 * The two markets in which a model picks in a league's games: the one of the sides, and the total.
 *
 * @throws {BaselineRulesError} for a league whose side market is not known.
 */
export const marketsOf = (league: string): MarketKey[] => [sideMarketOf(league), 'total'];

/** One pick: one entrant in one game on one market. */
export interface PickName {
  entrant: string;
  game: string;
  market: MarketKey;
}

/** The one name that a pick ever has with `take`. */
export const decisionOf = ({ entrant, game, market }: PickName): string => `${entrant}.${game}.${market}`;

/** The file of a pick in a folder: its own file, or its kept answer. */
export const pickPath = (folder: string, pick: PickName): string => join(folder, `${decisionOf(pick)}.json`);
