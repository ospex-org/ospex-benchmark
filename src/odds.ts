/**
 * American → decimal odds conversion.
 *
 * The upstream reference-odds snapshot stores American prices; the bundle and
 * the closing-line capture use decimal. Rounded to 5 decimal places to match
 * the closing capture's numeric(10,5) storage, so entry and close compare on
 * equal precision.
 */
export function americanToDecimal(american: number): number {
  if (!isAmericanPrice(american)) {
    throw new Error(`not a valid American price: ${american}`);
  }
  const decimal = american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american);
  return Math.round(decimal * 1e5) / 1e5;
}

const EVEN_MONEY = 100;
const PLACES = 1000;
const HALVES_IN_ONE = 2n;

/** Whether a number can be an American price: a whole one, at or beyond 100 either way. */
export const isAmericanPrice = (price: number): boolean => Number.isInteger(price) && Math.abs(price) >= EVEN_MONEY;

/**
 * The American price that a decimal one was made of by {@link americanToDecimal}, or null where there is none. Two
 * prices beyond -3216 can have the same decimal. The one given then implies a chance within 0.00001 of the other's.
 */
export function decimalToAmerican(decimal: number): number | null {
  const won = decimal - 1;
  const price = won >= 1 ? Math.round(won * EVEN_MONEY) : -Math.round(EVEN_MONEY / won);
  return won > 0 && isAmericanPrice(price) && americanToDecimal(price) === decimal ? price : null;
}

/**
 * The chance of the first of a market's two sides with half of the margin taken off each side, from the two prices. It
 * is a fraction of whole numbers of any length, so nothing in it is rounded.
 */
export function halfMarginOff(first: number, second: number): { part: bigint; whole: bigint } {
  const returns = returned(first) * returned(second);
  const lead = staked(first) * returned(second) - staked(second) * returned(first);
  return { part: returns + lead, whole: HALVES_IN_ONE * returns };
}

/**
 * The chances of a market's two sides with the margin taken out, by {@link halfMarginOff}. The first is rounded to three
 * places, a half in the fourth going up, and the other is 1 less the first.
 */
export function fairChances(first: number, second: number): [number, number] {
  const { part, whole } = halfMarginOff(first, second);
  const thousandths = Number((BigInt(PLACES) * part + whole / HALVES_IN_ONE) / whole);
  return [thousandths / PLACES, (PLACES - thousandths) / PLACES];
}

/** A price's implied chance is what is staked over what is returned. */
const staked = (price: number): bigint => BigInt(price < 0 ? -price : EVEN_MONEY);
const returned = (price: number): bigint => BigInt(EVEN_MONEY) + BigInt(Math.abs(price));
