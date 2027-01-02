import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { wholeOf, type DayState, type DaySum, type Stop, type Wait } from './dayFile.js';
import { NotAsked } from './gameInput.js';
import { dollarsOf, millionthsOf } from './modelCost.js';
import { shortEasternDay, shortEasternTime } from './slateDate.js';

/** The file of the standing cap: the most dollars that the calls to models of one day in the US East may come to. */
export const DAY_CAP_FILE = fileURLToPath(new URL('../operations/day-cap.json', import.meta.url));

const capForm = z.strictObject({ usd: z.number().positive() });

/**
 * The standing cap that a file holds, in millionths of a dollar.
 *
 * @throws {NotAsked} when the file cannot be read or has another form.
 */
export function standingCap(path: string): number {
  try {
    return millionthsOf(capForm.parse(JSON.parse(readFileSync(path, 'utf8'))).usd);
  } catch {
    throw new NotAsked(`The file ${basename(path)}, which has the cap on what a day's asks cost, is not there or does not hold one field, usd, with a number above 0.`);
  }
}

/** The one cap of a day: the last one that took the place of the standing one, or that. */
export const capOf = ({ raises }: DayState, standing: number): number => raises.at(-1)?.cap ?? standing;

/** Why no further call goes out on a day under the cap that it has, or null. Another cap than the one that was reached ends it, and after the loss of the day's file any that a person puts there. */
export function stopOf({ stop, raises }: DayState, cap: number): Stop | null {
  if (stop === null) return null;
  const holds = stop.why === 'file lost' ? raises.length === 0 : stop.cap === cap;
  return holds ? stop : null;
}

const CENT = 10_000;
const CENTS = 100;
const WHOLE_DOLLAR = CENT * CENTS;

/** How far above the cap the sum lies that the words of a trip propose. */
const PROPOSED_RAISE = 50 * WHOLE_DOLLAR;

/** A sum as a person reads it: in dollars and cents, with a part of a cent as a whole one. */
export const moneyWords = (sum: number): string => `$${(Math.ceil(sum / CENT) / CENTS).toFixed(2)}`;

/** A sum as the raise takes it: whole dollars, or dollars and cents. */
const typedSum = (sum: number): string => (sum % WHOLE_DOLLAR === 0 ? String(dollarsOf(sum)) : dollarsOf(sum).toFixed(2));

/** Where a day stands under its cap. */
export const standsWords = (day: string, sum: DaySum, cap: number): string => `${shortEasternDay(day)} stands at ${moneyWords(wholeOf(sum))} of ${moneyWords(cap)}`;

/** The two parts of a day's sum. */
export const partsWords = ({ known, reserve, notKnown }: DaySum): string =>
  `Of that, ${moneyWords(known)} is known as a cost, and ${moneyWords(reserve)} is the reserve of ${countOf(notKnown, 'call')} whose cost is not known.`;

/** The asks that wait, and the first start among their games. */
export function waitingWords(waits: readonly Wait[]): string[] {
  const [first] = waits;
  if (first === undefined) return ['No ask waits.'];
  const wait = `${countOf(waits.length, 'ask')} ${waits.length === 1 ? 'waits' : 'wait'}`;
  return [`${wait}, and the first of their games starts ${shortEasternTime(first.start)}:`, ...waits.map(({ file }) => `- ${askWords(file)}`)];
}

/** So many things of a kind: "1 call" or "2 calls". */
export const countOf = (count: number, thing: string): string => `${count} ${thing}${count === 1 ? '' : 's'}`;

/** A market's file by its path under the home folder: whether it is a trial's, its entrant, its game and its market. */
const ASK_FILE = /^(trials)?.*\/([^/]+)\.(\d+)\.([a-z]+)\.open\.json$/;

/** An ask by the file of its market: "the total of game 769 for an-entrant". */
export function askWords(file: string): string {
  const [, trial, entrant, game, market] = ASK_FILE.exec(file) ?? [];
  if (market === undefined) return file;
  return `the ${market} of game ${game} for ${entrant}${trial === undefined ? '' : ', a trial'}`;
}

/** What is said of a day under a cap that it has reached. */
export const NO_FURTHER_CALL = 'No further call goes out to a model on this day under this cap.';

/** What the next run does with an ask that waits, once the cap that was reached holds no more. */
export const RESUMES = 'The next run asks what waits, where the cap of its day has room, the game has not started and nothing else holds the ask back.';

/** What is said of a day whose file was lost. */
export const lostWords = (day: string): string =>
  `The file of what the asks of ${shortEasternDay(day)} cost was damaged or gone. It can have said that the day had reached its cap, so the day is taken to have reached it.`;

/** A day at the time at which the operator is told of its stop: where it stands, the standing cap, the asks that wait, and whether it is over by then. */
export interface StoppedDay {
  day: string;
  state: DayState;
  sum: DaySum;
  standing: number;
  waits: readonly Wait[];
  isOver: boolean;
}

/**
 * What the operator is told once of a stop: what happened, with what stood then, where the day stands now, what it touches,
 * and what can be done. Where the stop holds nothing any more, it is what the next run does.
 */
export function stopWords(stop: Stop, { day, state, sum, standing, waits, isOver }: StoppedDay): string[] {
  const cap = capOf(state, standing);
  const holds = !isOver && stopOf(state, cap) !== null;
  const [first, ...asks] = waitingWords(waits);
  const stands = [`${happenedWords(stop, day, holds)} ${standsWords(day, sum, cap)} now.`, partsWords(sum)];
  if (!holds) return [...stands, `${isOver ? 'That day is over.' : 'The cap of this day is another one by now.'} ${first}`, ...asks, RESUMES];
  const enough = Math.ceil((wholeOf(sum) + (stop.why === 'reached' ? stop.next : 0)) / WHOLE_DOLLAR) * WHOLE_DOLLAR;
  return [
    ...stands,
    `${NO_FURTHER_CALL} ${first}`,
    ...asks,
    'An ask whose game starts while it waits gets no pick. Answers that came are kept. Entries, the baselines and the recording go on.',
    `To raise the cap for ${shortEasternDay(day)} alone, type this line here, and then the word that it asks for:`,
    `yarn -s raise-day-cap --day ${day} --usd ${typedSum(Math.max(cap + PROPOSED_RAISE, enough))}`,
    `Any sum above ${moneyWords(standing)} can stand there. From midnight Eastern the cap is ${moneyWords(standing)} again, for the new day.`,
  ];
}

function happenedWords(stop: Stop, day: string, holds: boolean): string {
  if (stop.why === 'file lost') return lostWords(day);
  const { at, sum, cap, next } = stop;
  return `The cap on what a day's asks cost ${holds ? 'is' : 'was'} reached. On ${shortEasternTime(Date.parse(at))} the day stood at ${moneyWords(sum)} of ${moneyWords(cap)}, and the next call could cost ${moneyWords(next)}.`;
}

/** What is said of an ask that is held back once the operator knows of the day's stop. */
export const oneMoreWords = (day: string, file: string): string => `One more ask was held back on ${shortEasternDay(day)}: ${askWords(file)}.`;
