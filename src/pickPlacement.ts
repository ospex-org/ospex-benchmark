import type { SideMarket } from './baselineRules.js';
import type { ByHandSetup } from './byHandRun.js';
import { newPick, readPick, savePick, withAsk, withEnding, type Ask, type PickFile, type PickName } from './pickFile.js';
import { runTake, type TakeEnding } from './takeRun.js';
import type { MarketKey } from './types.js';

/** Where a pick is kept and placed. `say` gets the words of `take`, line by line. */
export interface Placement {
  picks: string;
  take: ByHandSetup;
  say: (line: string) => void;
}

/**
 * How a placement went. One that did not run names the pick that is `standing` in its way, or null when the
 * file could not be written. `saved` is false when the run's ending could not be written: the file then holds
 * the pick as fixed.
 */
export type Placed =
  | { ran: false; standing: PickName | null }
  | { ran: true; file: PickFile; ending: TakeEnding; saved: boolean };

const OTHER_SIDE_MARKET: Readonly<Record<MarketKey, SideMarket | null>> = { moneyline: 'spread', spread: 'moneyline', total: null };

/**
 * The entrant's pick on the game's other side market when a file of it is there, whatever that file holds, or
 * null. An entrant has one side market in a game, for good: beside such a file nothing is decided, written or
 * asked for this pick.
 */
export function standingBeside(picks: string, pick: PickName): PickName | null {
  const market = OTHER_SIDE_MARKET[pick.market];
  if (market === null) return null;
  const other = { entrant: pick.entrant, game: pick.game, market };
  return readPick(picks, other) === null ? null : other;
}

/**
 * Places one decided pick: what is asked goes to the disk, then `take` runs once, then its ending goes to
 * the disk. When the first write fails, or a pick is standing beside this one, `take` is not started. It takes
 * the pick as decided, by whomever.
 */
export async function placePick(placement: Placement, pick: PickName, known: PickFile | null, ask: Ask): Promise<Placed> {
  const standing = standingBeside(placement.picks, pick);
  if (standing !== null) return { ran: false, standing };
  const before = known ?? newPick(pick);
  const asked = withAsk(before, ask, now());
  if (!saves(placement.picks, asked)) return { ran: false, standing: null };
  const bet = { ...pick, side: ask.side, lineTicks: ask.lineTicks, decision: asked.decision };
  const ending = await runTake(placement.take, bet, placement.say);
  const file = withEnding(asked, before.status, ending, now());
  return { ran: true, file, ending, saved: saves(placement.picks, file) };
}

/** Writes a pick's file, and says whether it is on the disk. */
export function saves(folder: string, file: PickFile): boolean {
  try {
    savePick(folder, file);
    return true;
  } catch {
    return false;
  }
}

/** The moment as a pick's file writes it. */
export const now = (): string => new Date().toISOString();
