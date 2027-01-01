import { pathToFileURL } from 'node:url';
import { agentsHome, HOME_NOT_THERE } from './agentsHome.js';
import { describeErrorWithStack, redactSecretsInJson } from './config.js';
import { printError, printLine } from './console.js';
import { capOf, DAY_CAP_FILE, lostWords, NO_FURTHER_CALL, partsWords, standingCap, standsWords, stopOf, waitingWords } from './dayCap.js';
import { dayFile, dayOf, reckoned, waitingIn, whyNoSum } from './dayFile.js';
import { mostOfCalls } from './dayMost.js';
import { NotAsked } from './gameInput.js';
import { readPrices } from './modelCost.js';
import { MODELS } from './modelEntrants.js';
import { shortEasternTime } from './slateDate.js';

/** What the reading of a day gets from outside: the screen, the time now in milliseconds, and the file of the standing cap. */
export interface DayCostWorld {
  say: (line: string) => void;
  clock: () => number;
  dayCap: string;
}

const USAGE = 'usage: yarn -s day-cost';
const DONE = 0;
const NOT_DONE = 1;

/**
 * Shows what the calls to models of this day in the US East come to: the sum and the cap, how much of it is known as a cost,
 * the calls that have no end, and the asks that wait. It writes nothing, takes no lock and reads no board. Its exit code is 0
 * when the day was shown.
 */
export async function runDayCost(argv: readonly string[], { say, clock, dayCap }: DayCostWorld): Promise<number> {
  try {
    if (argv.length > 0) throw new NotAsked(USAGE);
    const home = agentsHome();
    if (home === null) throw new NotAsked(HOME_NOT_THERE);
    const now = clock();
    const day = dayOf(now);
    const standing = standingCap(dayCap);
    const { state, sum, out } = reckoned(home, dayFile(home, day, mostOfCalls(home, MODELS, readPrices()).read).read());
    const cap = capOf(state, standing);
    say(`${standsWords(day, sum, cap)}.`);
    say(partsWords(sum));
    const stop = stopOf(state, cap);
    if (stop !== null) say(`${stop.why === 'file lost' ? lostWords(day) : `The cap was reached on ${shortEasternTime(Date.parse(stop.at))}.`} ${NO_FURTHER_CALL}`);
    say(`${out} ${out === 1 ? 'call is' : 'calls are'} out, or stopped before the end.`);
    for (const line of waitingWords(waitingIn(home, state, now))) say(line);
    return DONE;
  } catch (error) {
    const why = whyNoSum(agentsHome() ?? '', error);
    if (why === null) throw error;
    say(why);
    return NOT_DONE;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  runDayCost(process.argv.slice(2), { say: (line) => printLine(redactSecretsInJson(line)), clock: Date.now, dayCap: DAY_CAP_FILE }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      printError(describeErrorWithStack(error));
      process.exitCode = NOT_DONE;
    },
  );
}
