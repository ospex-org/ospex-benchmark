import { uptime } from 'node:os';
import { readListed, readWholeBoard, type Listed, type WholeBoard } from './plannedGame.js';
import { MS_PER_SECOND, type BoardBlock } from './publicBoard.js';

/** How long this system has been up, in whole milliseconds. Linux and Windows have the time in it that they were asleep, and no change of the clock moves it. */
export const timeUp = (): number => Math.round(uptime() * MS_PER_SECOND);

/** What a run knows of the time from outside: this machine's clock, in milliseconds, and a count of whole milliseconds that no change of that clock moves. */
export interface Times {
  clock: () => number;
  count: () => number;
}

/** The time in a run, in milliseconds, and a read of the board for one game, by which that time goes too. */
export interface RunClock {
  clock: () => number;
  read: (game: string) => Promise<Listed>;
}

/** The same with a read of the whole board, by which that time goes too. */
export interface BoardClock extends RunClock {
  readBoard: () => Promise<WholeBoard>;
}

/**
 * Starts the clock of a run. It gives this machine's time, and never less than the time by the count: that goes on from
 * the start of the run, and from the block of each read of the board where that is later. So nothing seems fresher or
 * nearer than it is where this machine's clock is behind, or is set back while the run goes on.
 */
export function runClock({ clock, count }: Times): BoardClock {
  let countFrom = clock() - count();
  const goesBy = ({ time }: BoardBlock): void => {
    countFrom = Math.max(countFrom, Number(time) * MS_PER_SECOND - count());
  };
  return {
    clock: () => Math.max(clock(), countFrom + count()),
    read: async (game) => {
      const listed = await readListed(game);
      if (typeof listed !== 'string') goesBy(listed.block);
      return listed;
    },
    readBoard: async () => {
      const board = await readWholeBoard();
      for (const { block } of board.games) goesBy(block);
      return board;
    },
  };
}
