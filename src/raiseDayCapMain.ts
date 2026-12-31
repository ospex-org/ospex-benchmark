import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { agentsHome, HOME_NOT_THERE } from './agentsHome.js';
import { describeErrorWithStack, redactSecretsInJson } from './config.js';
import { printError, printLine } from './console.js';
import { capOf, DAY_CAP_FILE, moneyWords, partsWords, RESUMES, standingCap, standsWords, stopOf } from './dayCap.js';
import { dayFile, dayOf, reckoned, whyNoSum } from './dayFile.js';
import { underDayLock, type LockWorld } from './dayLock.js';
import { mostOfCalls } from './dayMost.js';
import { NotAsked } from './gameInput.js';
import { kernelLock } from './kernelGuard.js';
import { millionthsOf, readPrices } from './modelCost.js';
import { MODELS } from './modelEntrants.js';
import { shortEasternDay } from './slateDate.js';
import { typedLines, type EntryWorld } from './writeEntryMain.js';

/** What the raise gets from outside: the screen, the lines that are typed, whether a person's terminal gives them, the lock of the days, and the file of the standing cap. */
export interface RaiseWorld extends Omit<LockWorld, 'err'>, Pick<EntryWorld, 'say' | 'ask'> {
  isTerminal: boolean;
  dayCap: string;
}

const USAGE = 'usage: yarn -s raise-day-cap --day <YYYY-MM-DD> --usd <dollars, or dollars and cents>';
const DOLLARS = /^[1-9][0-9]{0,8}(\.[0-9]{1,2})?$/;
const WORD = 'raise';
const NOTHING_RAISED = 'Nothing was raised.';
const DONE = 0;
const NOT_DONE = 1;

/** The day whose cap is raised, and the cap that takes the place of the one it has, in millionths of a dollar. */
interface Raise {
  day: string;
  cap: number;
}

/**
 * Puts another cap in the place of the one of this day in the US East, when a person types the word for it. It shows the
 * day's sum, the cap that holds now and the new one first. The next day has the standing cap again. Its exit code is 0 when
 * the day has the new cap.
 */
export async function runRaiseDayCap(argv: readonly string[], world: RaiseWorld): Promise<number> {
  const { say } = world;
  try {
    await raiseOne(readArguments(argv), world);
    return DONE;
  } catch (error) {
    const why = whyNoSum(agentsHome() ?? '', error);
    if (why === null) throw error;
    say(`${why} ${NOTHING_RAISED}`);
    return NOT_DONE;
  }
}

async function raiseOne({ day, cap }: Raise, world: RaiseWorld): Promise<void> {
  const { say, ask, clock, isTerminal, dayCap } = world;
  const home = agentsHome();
  if (home === null) throw new NotAsked(HOME_NOT_THERE);
  const standing = standingCap(dayCap);
  if (cap < standing) throw new NotAsked(`The cap of a day is never below the standing one, which is ${moneyWords(standing)}.`);
  checkDay(day, clock());
  if (!isTerminal) throw new NotAsked('Only a person at a terminal can raise the cap.');

  const onDisk = dayFile(home, day, mostOfCalls(home, MODELS, readPrices()).read);
  const { state, sum } = reckoned(home, onDisk.read());
  say(`${standsWords(day, sum, capOf(state, standing))}.`);
  say(partsWords(sum));
  say(`The new cap for ${shortEasternDay(day)} alone would be ${moneyWords(cap)}.`);
  if ((await ask(`Type "${WORD}" to put it in the place of the one that holds now. Anything else changes nothing: `)) !== WORD) throw new NotAsked('The word was not typed.');

  const raised = await underDayLock(home, { ...world, err: say }, () => {
    const now = clock();
    checkDay(day, now);
    const before = onDisk.read();
    const after = { ...before, raises: [...before.raises, { at: new Date(now).toISOString(), cap }] };
    onDisk.write(after);
    return after;
  });
  const next = stopOf(raised, cap) === null ? RESUMES : 'The day has reached that cap already, so no further call goes out under it.';
  say(`The cap for ${shortEasternDay(day)} is ${moneyWords(cap)} now. ${next} From midnight Eastern the cap is ${moneyWords(standing)} again, for the new day.`);
}

function readArguments(argv: readonly string[]): Raise {
  try {
    const { day = '', usd = '' } = parseArgs({ args: [...argv], options: { day: { type: 'string' }, usd: { type: 'string' } }, strict: true }).values;
    if (DOLLARS.test(usd)) return { day, cap: millionthsOf(Number(usd)) };
  } catch {
    throw new NotAsked(USAGE);
  }
  throw new NotAsked(USAGE);
}

/** @throws {NotAsked} for any day but the one that it is now in the US East. */
function checkDay(day: string, now: number): void {
  const today = dayOf(now);
  if (day !== today) throw new NotAsked(`Only the cap of this day can be raised, and in the US East it is ${today}.`);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const { ask, close } = typedLines(process.stdin, process.stdout);
  const say = (line: string): void => printLine(redactSecretsInJson(line));
  runRaiseDayCap(process.argv.slice(2), { say, ask, isTerminal: process.stdin.isTTY === true, clock: Date.now, pause, lock: kernelLock, dayCap: DAY_CAP_FILE })
    .then(
      (code) => {
        process.exitCode = code;
      },
      (error: unknown) => {
        printError(describeErrorWithStack(error));
        process.exitCode = NOT_DONE;
      },
    )
    .finally(close);
}
