import { z } from 'zod';
import { isAmericanPrice } from './odds.js';
import { shown, type BoardGame, type SideName } from './publicBoard.js';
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
}

const ticksOf = (line: number): number => Math.round(line * TICKS_PER_POINT);
const isInTenths = (line: number): boolean => ticksOf(line) / TICKS_PER_POINT === line;

const lineForm = z.number().safe().refine(isInTenths, 'it is not a whole number of tenths');
const priceForm = z.number().safe().refine(isAmericanPrice, 'it is not an American price');
const changedAt = z.string().datetime({ offset: true }).transform((time) => Date.parse(time)).refine(Number.isFinite, 'it is no time that can be read');
const teamPrices = { awayOddsAmerican: priceForm, homeOddsAmerican: priceForm };

const teamSides = (read: { awayOddsAmerican: number; homeOddsAmerican: number }): MarketNumber['sides'] => [
  { side: 'away', price: read.awayOddsAmerican },
  { side: 'home', price: read.homeOddsAmerican },
];

/** The market's number as the board writes it for each market, read only when it is whole. */
const NUMBER_FORMS: Record<MarketKey, z.ZodType<MarketNumber, z.ZodTypeDef, unknown>> = {
  moneyline: z
    .object({ ...teamPrices, changedAt })
    .transform((read) => ({ lineTicks: MONEYLINE_TICKS, sides: teamSides(read), changedAt: read.changedAt })),
  spread: z
    .object({ ...teamPrices, awayLine: lineForm, homeLine: lineForm, changedAt })
    .refine(({ awayLine, homeLine }) => awayLine + homeLine === 0, 'its two lines do not mirror each other')
    .transform((read) => ({ lineTicks: ticksOf(read.homeLine), sides: teamSides(read), changedAt: read.changedAt })),
  total: z
    .object({ line: lineForm.refine((line) => line > 0, 'a total is above 0'), overOddsAmerican: priceForm, underOddsAmerican: priceForm, changedAt })
    .transform((read) => ({
      lineTicks: ticksOf(read.line),
      sides: [
        { side: 'over', price: read.overOddsAmerican },
        { side: 'under', price: read.underOddsAmerican },
      ],
      changedAt: read.changedAt,
    })),
};

const numbersSchema = shown(z.record(z.unknown()));

/** The market's number for one market of a game, or why the board does not show it whole. */
export function marketNumber({ reference }: BoardGame, market: MarketKey): MarketNumber | string {
  const numbers = numbersSchema.safeParse(reference);
  if (!numbers.success) return `the market's numbers have another form (${faultsOf(numbers.error)})`;
  if (!numbers.data.shown) return `the market's numbers are not shown (${numbers.data.why})`;
  const number = NUMBER_FORMS[market].safeParse(numbers.data.value[market]);
  return number.success ? number.data : `the market's number is not whole (${faultsOf(number.error)})`;
}

/** What is wrong with a part of the board, each fault with its place. */
export const faultsOf = ({ issues }: z.ZodError): string =>
  issues.map(({ path, message }) => (path.length === 0 ? message : `${path.join('.')}: ${message}`)).join('; ');
