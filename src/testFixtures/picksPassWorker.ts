import { printError, printLine } from '../console.js';
import { ENTRANTS_FILE } from '../entrants.js';
import { runPicks } from '../picksMain.js';
import { RUN_LIMIT_MS } from '../takeRun.js';
import { fileLock } from './picksBench.js';

const { PICKS_CLOCK_MS, PICKS_KILLED_AFTER } = process.env;
let lines = 0;

/** Prints a line and, once there are as many as the case has set, ends this process where it stands. */
function printCounted(line: string): void {
  printLine(line);
  lines += 1;
  if (lines === Number(PICKS_KILLED_AFTER)) process.kill(process.pid, 'SIGKILL');
}

process.exitCode = await runPicks(process.argv.slice(2), {
  out: printCounted,
  err: printError,
  lock: fileLock,
  runLimitMs: RUN_LIMIT_MS,
  clock: () => Number(PICKS_CLOCK_MS),
  entrants: ENTRANTS_FILE,
});
