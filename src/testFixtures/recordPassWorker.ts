import { printError, printLine } from '../console.js';
import { runRecordEntries } from '../recordEntriesMain.js';
import { SEND_LIMIT_MS, SIGN_LIMIT_MS } from '../entryRuns.js';
import { fileLock } from './picksBench.js';

const { PICKS_CLOCK_MS, RECORD_ENTRANTS } = process.env;

process.exitCode = await runRecordEntries(process.argv.slice(2), {
  out: printLine,
  err: printError,
  lock: fileLock,
  signLimitMs: SIGN_LIMIT_MS,
  sendLimitMs: SEND_LIMIT_MS,
  clock: () => Number(PICKS_CLOCK_MS),
  lot: Math.random,
  entrants: RECORD_ENTRANTS ?? '',
});
