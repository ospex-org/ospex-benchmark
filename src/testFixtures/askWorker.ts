import { writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { runAsk } from '../askMain.js';
import { printError, printErrorsWhole, printLine } from '../console.js';
import { ENTRANTS_FILE } from '../entrants.js';
import { kernelLock } from '../kernelGuard.js';
import { readPrices } from '../modelCost.js';
import { MODELS } from '../modelEntrants.js';
import { PROMPTS } from './askBench.js';

const HOUR_MS = 3_600_000;
const [called = '', dayCap = '', ...argv] = process.argv.slice(2);

/** Says in a file that a model was called, and never answers. */
function neverAnswers(): Promise<never> {
  writeFileSync(called, '');
  return new Promise(() => setInterval(() => undefined, HOUR_MS));
}

const clock = (): number => Number(process.env.PICKS_CLOCK_MS);

const world = {
  out: printLine,
  err: printError,
  tell: printErrorsWhole,
  clock,
  count: clock,
  models: MODELS,
  prompts: PROMPTS,
  entrants: ENTRANTS_FILE,
  prices: readPrices(),
  call: neverAnswers,
  lock: kernelLock,
  pause,
  dayCap,
};

process.exitCode = await runAsk(argv, world);
