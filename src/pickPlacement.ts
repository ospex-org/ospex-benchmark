import { newPick, savePick, withAsk, withEnding, type Ask, type PickFile, type PickName } from './pickFile.js';
import { runTake, type TakeEnding, type TakeSetup } from './takeRun.js';

/** Where a pick is kept and placed. `say` gets the words of `take`, line by line. */
export interface Placement {
  picks: string;
  take: TakeSetup;
  say: (line: string) => void;
}

/** How a placement went. `saved` is false when the run's ending could not be written: the file then holds the pick as fixed. */
export type Placed = { ran: false } | { ran: true; file: PickFile; ending: TakeEnding; saved: boolean };

/**
 * Places one decided pick: what is asked goes to the disk, then `take` runs once, then its ending goes to
 * the disk. When the first write fails, `take` is not started. It takes the pick as decided, by whomever.
 */
export async function placePick(placement: Placement, pick: PickName, known: PickFile | null, ask: Ask): Promise<Placed> {
  const before = known ?? newPick(pick);
  const asked = withAsk(before, ask, now());
  if (!saves(placement.picks, asked)) return { ran: false };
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
