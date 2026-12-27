import { printError, printLine } from '../console.js';
import { runPicks } from '../picksMain.js';
import { RUN_LIMIT_MS } from '../takeRun.js';
import { fileLock } from './picksBench.js';

process.exitCode = await runPicks(process.argv.slice(2), {
  out: printLine,
  err: printError,
  lock: fileLock,
  runLimitMs: RUN_LIMIT_MS,
});
