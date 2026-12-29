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
 * The chances of a market's two sides with the margin taken out: each price's implied chance over the sum of the two.
 * The first is rounded to three places, and the other is 1 less the first. They are worked in whole numbers of any
 * length, so that a half in the fourth place is rounded up whatever the prices are.
 */
export function fairChances(first: number, second: number): [number, number] {
  const weight = staked(first) * returned(second);
  const sum = weight + staked(second) * returned(first);
  const thousandths = Number((BigInt(PLACES) * weight + sum / HALVES_IN_ONE) / sum);
  return [thousandths / PLACES, (PLACES - thousandths) / PLACES];
}

/** A price's implied chance is what is staked over what is returned. */
const staked = (price: number): bigint => BigInt(price < 0 ? -price : EVEN_MONEY);
const returned = (price: number): bigint => BigInt(EVEN_MONEY) + BigInt(Math.abs(price));
