import { z } from 'zod';
import { isAmericanPrice } from './odds.js';
import { MOST_OF_A_TIME, shown, type BoardGame, type SideName } from './publicBoard.js';
import type { MarketKey } from './types.js';

export const TICKS_PER_POINT = 10;

const MONEYLINE_TICKS = 0;

/** One side of a market, with its American price. */
export interface PricedSide {
  side: SideName;
  price: number;
}

/** The market's number for one market of a game, whole. Our own lines have no part in it. */
export interface MarketNumber {
  /** The total, or the home team's spread, in tenths of a point; 0 for a moneyline. */
  lineTicks: number;
  /** Its two sides: away or over, then home or under. */
  sides: readonly [PricedSide, PricedSide];
  /** When it last changed, in milliseconds. */
  changedAt: number;
  /** When the board last fetched it, in milliseconds. */
  pollCapturedAt: number;
  /** The two times as the board writes them. */
  asWritten: { changedAt: string; pollCapturedAt: string };
}

/** What a market offers: its line and its two sides with their prices. */
export type Offered = Pick<MarketNumber, 'lineTicks' | 'sides'>;

const ticksOf = (line: number): number => Math.round(line * TICKS_PER_POINT);
const isInTenths = (line: number): boolean => ticksOf(line) / TICKS_PER_POINT === line;

/** A line in points: a whole number of tenths. */
export const lineForm = z.number().safe().refine(isInTenths, 'it is not a whole number of tenths');
/** The line of a total. */
export const totalForm = lineForm.refine((line) => line > 0, 'a total is above 0');
export const priceForm = z.number().safe().refine(isAmericanPrice, 'it is not an American price');
const writtenTime = z.string().datetime({ offset: true }).max(MOST_OF_A_TIME, `at most ${MOST_OF_A_TIME} characters`);
const instantForm = writtenTime.transform((time) => Date.parse(time)).refine(Number.isFinite, 'it is no time that can be read');
const times = { changedAt: instantForm, pollCapturedAt: instantForm };
const writtenForm = z.object({ changedAt: z.string(), pollCapturedAt: z.string() });
const teamPrices = { awayOddsAmerican: priceForm, homeOddsAmerican: priceForm };

const teamSides = (read: { awayOddsAmerican: number; homeOddsAmerican: number }): MarketNumber['sides'] => [
  { side: 'away', price: read.awayOddsAmerican },
  { side: 'home', price: read.homeOddsAmerican },
];

const timesOf = ({ changedAt, pollCapturedAt }: { changedAt: number; pollCapturedAt: number }) => ({ changedAt, pollCapturedAt });

/** The market's number as the board writes it for each market, read only when it is whole. */
const NUMBER_FORMS: Record<MarketKey, z.ZodType<Omit<MarketNumber, 'asWritten'>, z.ZodTypeDef, unknown>> = {
  moneyline: z
    .object({ ...teamPrices, ...times })
    .transform((read) => ({ ...timesOf(read), lineTicks: MONEYLINE_TICKS, sides: teamSides(read) })),
  spread: z
    .object({ ...teamPrices, awayLine: lineForm, homeLine: lineForm, ...times })
    .refine(({ awayLine, homeLine }) => awayLine + homeLine === 0, 'its two lines do not mirror each other')
    .transform((read) => ({ ...timesOf(read), lineTicks: ticksOf(read.homeLine), sides: teamSides(read) })),
  total: z
    .object({ line: totalForm, overOddsAmerican: priceForm, underOddsAmerican: priceForm, ...times })
    .transform((read) => ({
      ...timesOf(read),
      lineTicks: ticksOf(read.line),
      sides: [
        { side: 'over', price: read.overOddsAmerican },
        { side: 'under', price: read.underOddsAmerican },
      ],
    })),
};

const numbersSchema = shown(z.record(z.unknown()));

/** The market's number for one market of a game, or why the board does not show it whole. */
export function marketNumber({ reference }: BoardGame, market: MarketKey): MarketNumber | string {
  const numbers = numbersSchema.safeParse(reference);
  if (!numbers.success) return `the market's numbers have another form (${faultsOf(numbers.error)})`;
  if (!numbers.data.shown) return `the market's numbers are not shown (${numbers.data.why})`;
  const read = numbers.data.value[market];
  const number = NUMBER_FORMS[market].safeParse(read);
  return number.success ? { ...number.data, asWritten: writtenForm.parse(read) } : `the market's number is not whole (${faultsOf(number.error)})`;
}

/** A market's line in points as it is shown: each team's on a spread, one number on a total, and null on a moneyline. */
export function lineOf(market: MarketKey, { lineTicks }: MarketNumber): { away: number; home: number } | number | null {
  const line = lineTicks / TICKS_PER_POINT;
  if (market === 'moneyline') return null;
  return market === 'spread' ? { away: -line, home: line } : line;
}

/** A market, its line in points and its two prices, as an entry holds them. */
export type HeldNumber =
  | { market: 'moneyline'; price: { away: number; home: number } }
  | { market: 'spread'; line: { home: number }; price: { away: number; home: number } }
  | { market: 'total'; line: number; price: { over: number; under: number } };

/** What the market offered, from what an entry holds of it. */
export function offeredIn(held: HeldNumber): Offered {
  if (held.market === 'total') {
    const { over, under } = held.price;
    return { lineTicks: ticksOf(held.line), sides: [{ side: 'over', price: over }, { side: 'under', price: under }] };
  }
  const { away, home } = held.price;
  return {
    lineTicks: held.market === 'spread' ? ticksOf(held.line.home) : MONEYLINE_TICKS,
    sides: [{ side: 'away', price: away }, { side: 'home', price: home }],
  };
}

/** A market's two American prices, each under its side. */
export const pricesOf = ({ sides }: MarketNumber): Partial<Record<SideName, number>> =>
  Object.fromEntries(sides.map(({ side, price }) => [side, price]));

/** What is wrong with a value that was held to a form, each fault with its place. */
export const faultsOf = ({ issues }: z.ZodError): string =>
  issues.map(({ path, message }) => (path.length === 0 ? message : `${path.join('.')}: ${message}`)).join('; ');
