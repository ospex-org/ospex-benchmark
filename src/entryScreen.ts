import { MOST_BYTES, type ReadMarket } from './entry.js';
import { durationOf } from './gameInput.js';
import { lineOf, MOST_SECONDS_OLD, type MarketNumber, type NoNumber } from './marketNumber.js';
import { americanToDecimal } from './odds.js';
import type { PlannedGame } from './plannedGame.js';
import type { SideName } from './publicBoard.js';
import { shortEasternTime } from './slateDate.js';
import type { MarketKey } from './types.js';

/** One side of one market that a person can pick, as the screen numbers them. */
export interface Choice {
  market: MarketKey;
  side: SideName;
  number: MarketNumber;
}

/** What a person picked: a side, its units, and words or none. */
export interface Chosen {
  side: SideName;
  units: number;
  words: string | null;
}

/** The word that a person types to keep an entry. */
export const KEEP = 'write';

const GAP = 3;
const signed = (value: number): string => (value > 0 ? `+${value}` : `${value}`);

/** The two sides of a market. */
export const choicesOf = (market: MarketKey, number: MarketNumber): Choice[] => number.sides.map(({ side }) => ({ market, side, number }));

/** A side as a person reads it, with its line: "Dallas Stars to win", "Dallas Stars -1.5" or "Over 5.5". */
export function sideWords(planned: PlannedGame, { market, side, number }: Choice): string {
  const line = lineOf(market, number);
  if (side === 'over' || side === 'under') return `${side === 'over' ? 'Over' : 'Under'} ${String(line)}`;
  const team = planned[side];
  return line === null || typeof line === 'number' ? `${team} to win` : `${team} ${signed(line[side])}`;
}

/** The American price of a side, with its sign. */
export const priceWords = ({ side, number: { sides: [first, second] } }: Choice): string =>
  signed((first.side === side ? first : second).price);

/** Why a market has no number to pick at, and what a person does about one that is too old. */
export const noNumberWords = ({ why, secondsOld }: NoNumber): string =>
  secondsOld === null
    ? `${why}.`
    : `its number was last taken ${secondsOld} seconds ago, and a pick needs one that is at most ${MOST_SECONDS_OLD} seconds old. The next one comes within about a minute: run this command again then.`;

/** The top of the screen: the two teams, the start, and each side with its price under a number of its own. */
export function listWords(planned: PlannedGame, choices: readonly Choice[]): string[] {
  const { away, home, league, startsAt, readAt } = planned;
  const [awayRole, homeRole] = rolesOf(choices);
  const labels = choices.map((choice) => sideWords(planned, choice));
  const width = Math.max(...labels.map((label) => label.length)) + GAP;
  const oldest = Math.min(...choices.map(({ number }) => number.pollCapturedAt));
  return [
    '',
    `${away} (away${awayRole}) at ${home} (home${homeRole}), ${league.toUpperCase()}`,
    `Starts ${shortEasternTime(startsAt)}, in ${durationOf(startsAt - readAt)}.`,
    '',
    `The market's numbers, read at ${shortEasternTime(readAt)}, each taken at ${shortEasternTime(oldest)} or later:`,
    ...choices.map((choice, index) => `  ${index + 1}  ${(labels[index] ?? '').padEnd(width)}${priceWords(choice)}`),
    '',
  ];
}

/** Who is the favorite, by the moneyline's prices or, without them, by the spread. A level market has none. */
function rolesOf(choices: readonly Choice[]): [string, string] {
  const numberOf = (market: MarketKey): MarketNumber | undefined => choices.find((choice) => choice.market === market)?.number;
  const [away, home] = numberOf('moneyline')?.sides ?? [];
  const lean = away !== undefined && home !== undefined ? americanToDecimal(home.price) - americanToDecimal(away.price) : (numberOf('spread')?.lineTicks ?? 0);
  if (lean === 0) return ['', ''];
  return lean > 0 ? [', favorite', ', underdog'] : [', underdog', ', favorite'];
}

/** The last screen: the pick in words, and the exact text of its entry. */
export function entryWords({ planned, market, number }: ReadMarket, { side, units, words }: Chosen, text: string): string[] {
  const choice = { market, side, number };
  return [
    '',
    'This is your entry. Nothing is written yet.',
    '',
    `  ${sideWords(planned, choice)} at ${priceWords(choice)}, for ${units} ${units === 1 ? 'unit' : 'units'}`,
    `  ${planned.away} (away) at ${planned.home} (home)`,
    `  ${words === null ? 'No words' : `Your words: ${words}`}`,
    '',
    `Its exact text, ${Buffer.byteLength(text)} of at most ${MOST_BYTES.toLocaleString('en-US')} bytes:`,
    text,
    '',
    'Once it is sent, anyone can read it, before the game too.',
    'It can never be changed or taken back.',
    `The board is read once more when you type "${KEEP}", so its block and its two times will be newer.`,
  ];
}

/** What a market's number became between two reads, a line for each side that changed. */
export function movedWords(before: ReadMarket, after: ReadMarket): string[] {
  const { market } = after;
  const wordsOf = ({ planned, number }: ReadMarket): string[] =>
    choicesOf(market, number).map((choice) => `${sideWords(planned, choice)} at ${priceWords(choice)}`);
  const now = wordsOf(after);
  return wordsOf(before).flatMap((was, index) => (was === now[index] ? [] : [`It moved while you typed: ${was} is now ${now[index]}.`]));
}
