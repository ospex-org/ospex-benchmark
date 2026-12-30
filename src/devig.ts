import { BLEND_CLOSE_SOURCE, CLOSE_SOURCE, type ScoredCloseSource } from './closeSource.js';
import { decimalToAmerican, halfMarginOff } from './odds.js';

/**
 * Two-way de-vig methods — pure math, no I/O.
 *
 * The de-vig method is part of the published metric, so each method carries
 * a versioned name that is stamped on scored output:
 *
 * - `proportional-v1` (PRIMARY for a close of one feed): divide each implied
 *   probability by the two-way booksum. Identical to the formula behind that
 *   feed's `closing_lines.away/home_p_novig` columns, so entry and close are
 *   de-vigged the same way.
 * - `half-margin-v1` (PRIMARY for a close made from several bookmakers'
 *   prices): take half of the margin off each side. Entry and close are both
 *   worked from their two American prices, so anyone can work them again, and
 *   the margin-adjusted CLV of a pick whose market never moves is 0.
 * - `shin-v1` (SENSITIVITY): Shin's insider-trading model — the bookmaker's
 *   margin defends against informed money, which is worth more on the
 *   longshot, so Shin removes MORE vig from the longshot side than
 *   proportional does. Published as a separately-labeled sensitivity variant
 *   so the proportional-vs-Shin methodology debate is inspectable in the
 *   output, never a hidden choice. Beside `half-margin-v1` it is not published:
 *   on two sides with a margin at or above 0 the two are the same sum.
 *
 *   shin-v1 uses the exact two-outcome closed form for the insider fraction
 *   (Jullien–Salanié): with `s = (π₁² + π₂²)/B` and `d = π₁ − π₂`,
 *   `z = 1 + 2(s − 1)/(1 − d²)`, then
 *   `pᵢ = (√(z² + 4(1−z)πᵢ²/B) − z) / (2(1−z))`. Both `1 − d² > 0` and
 *   `z ∈ [0, 1)` hold for every overround pair of decimal quotes (> 1),
 *   because `s < max(πᵢ) < 1`.
 *
 *   DOMAIN — fail closed, never mislabel: shin-v1 is defined only for
 *   quotes with `booksum ≥ 1`. An underround (booksum < 1) has no insider
 *   fraction to attribute margin to, so shinTwoWay returns null rather than
 *   silently substituting another method under the shin-v1 label. A fair
 *   quote (booksum = 1) is in-domain with z = 0, where Shin coincides with
 *   proportional exactly. Outputs are validated (finite, within [0, 1],
 *   summing to 1 within 1e-9) and the pair is refused otherwise.
 *
 * Whether closing-line value should account for the bookmaker's margin at
 * all is a live, documented debate among bettors — the scorer publishes the
 * economic (vig-in entry) and margin-adjusted (de-vigged entry) metrics
 * side by side under the primary method, plus this sensitivity variant.
 */

export const PROPORTIONAL_DEVIG_METHOD = 'proportional-v1';
export const HALF_MARGIN_DEVIG_METHOD = 'half-margin-v1';
export const SHIN_DEVIG_METHOD = 'shin-v1';

/** The methods as every scored run and scorecard names them. */
export const DEVIG_METHODS = {
  primary: PROPORTIONAL_DEVIG_METHOD,
  sensitivity: [SHIN_DEVIG_METHOD],
  blendedClose: HALF_MARGIN_DEVIG_METHOD,
} as const;

export interface TwoWayProbabilities {
  pSelected: number;
  pOpposite: number;
}

/** Proportional (multiplicative) two-way de-vig; null on invalid quotes. */
export function proportionalTwoWay(
  selectedDecimal: number | null,
  oppositeDecimal: number | null,
): TwoWayProbabilities | null {
  if (selectedDecimal === null || oppositeDecimal === null) return null;
  if (!(selectedDecimal > 1) || !(oppositeDecimal > 1)) return null;
  const piSelected = 1 / selectedDecimal;
  const piOpposite = 1 / oppositeDecimal;
  const booksum = piSelected + piOpposite;
  if (!(booksum > 0)) return null;
  return { pSelected: piSelected / booksum, pOpposite: piOpposite / booksum };
}

/**
 * Half-margin two-way de-vig, by {@link halfMarginOff}; null where a decimal is not an American price's. It is worked
 * from the two American prices that {@link decimalToAmerican} gives, and not from the decimals. Where both sides are
 * beyond -3216 each can be read as a neighbor's price, and the chance is then within 0.00001 of the first two prices'.
 */
export function halfMarginTwoWay(
  selectedDecimal: number | null,
  oppositeDecimal: number | null,
): TwoWayProbabilities | null {
  if (selectedDecimal === null || oppositeDecimal === null) return null;
  const [selected, opposite] = [decimalToAmerican(selectedDecimal), decimalToAmerican(oppositeDecimal)];
  if (selected === null || opposite === null) return null;
  const { part, whole } = halfMarginOff(selected, opposite);
  return { pSelected: Number(part) / Number(whole), pOpposite: Number(whole - part) / Number(whole) };
}

/** A way to take the margin out. */
export interface DevigMethod {
  /** Its versioned name, as it stands on a scored record. */
  name: string;
  twoWay: typeof proportionalTwoWay;
  /** How far a close's stored chance may be from the one worked from its two prices. */
  storedWithin: number;
}

/**
 * A blend's chance is stored as it was before its price was rounded to a whole American one. That rounding moves a
 * price's implied chance by less than 0.0025, the step from 100 to 101, so half of it moves the chance without margin.
 */
const DEVIG_BY_SOURCE: Record<ScoredCloseSource, DevigMethod> = {
  [CLOSE_SOURCE]: { name: PROPORTIONAL_DEVIG_METHOD, twoWay: proportionalTwoWay, storedWithin: 1e-9 },
  [BLEND_CLOSE_SOURCE]: { name: HALF_MARGIN_DEVIG_METHOD, twoWay: halfMarginTwoWay, storedWithin: 0.00125 },
};

/** How the margin is taken out of a close, and out of every entry graded against it. */
export const devigFor = (source: ScoredCloseSource): DevigMethod => DEVIG_BY_SOURCE[source];

/** Shin two-way de-vig; null on invalid quotes or out-of-domain booksums. */
export function shinTwoWay(
  selectedDecimal: number | null,
  oppositeDecimal: number | null,
): TwoWayProbabilities | null {
  if (selectedDecimal === null || oppositeDecimal === null) return null;
  if (!(selectedDecimal > 1) || !(oppositeDecimal > 1)) return null;
  const piSelected = 1 / selectedDecimal;
  const piOpposite = 1 / oppositeDecimal;
  const booksum = piSelected + piOpposite;
  // Underround: Shin's insider model is undefined (no margin to attribute).
  // Refuse rather than mislabel another method as shin-v1.
  if (booksum < 1) return null;
  const s = (piSelected * piSelected + piOpposite * piOpposite) / booksum;
  const d = piSelected - piOpposite;
  const z = Math.max(0, 1 + (2 * (s - 1)) / (1 - d * d));
  const shinP = (pi: number): number =>
    z >= 1
      ? Number.NaN
      : (Math.sqrt(z * z + 4 * (1 - z) * ((pi * pi) / booksum)) - z) / (2 * (1 - z));
  const pSelected = shinP(piSelected);
  const pOpposite = shinP(piOpposite);
  const valid =
    Number.isFinite(pSelected) &&
    Number.isFinite(pOpposite) &&
    pSelected >= 0 &&
    pSelected <= 1 &&
    pOpposite >= 0 &&
    pOpposite <= 1 &&
    Math.abs(pSelected + pOpposite - 1) <= 1e-9;
  if (!valid) return null;
  return { pSelected, pOpposite };
}
