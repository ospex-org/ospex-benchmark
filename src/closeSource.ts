/**
 * The one feed that the closes of a measured corpus come from: the close-schedule
 * audit and the totals data.
 *
 * A corpus's comparability rests on every close in it being priced
 * by the SAME book at the SAME cutoff semantics. A corpus silently mixing two
 * feeds is not a worse measurement, it is a different measurement wearing the
 * same name — so this is a binding identity, enforced, not a default.
 *
 * Deliberately NOT reused from `oddsHistory.ts`, which enumerates the source of
 * `odds_history` rows — a different table with its own vocabulary. One shared
 * constant would weld two enumerations that are free to diverge.
 *
 * Measured on the captured corpus (2026-07-30): all 3609 rows of
 * `closing_lines` are `polygon / jsonodds`, so enforcing this refuses nothing
 * that exists today. It exists to keep it that way, and to make a new feed an
 * explicit decision rather than a silent blend.
 */
export const CLOSE_SOURCE = 'jsonodds';

/** The source of a close that is made from several bookmakers' prices. */
export const BLEND_CLOSE_SOURCE = 'ospex_blend';

/** The sources that a pick is graded against. A game's market has one close, so a pick has one of them. */
export const SCORED_CLOSE_SOURCES = [CLOSE_SOURCE, BLEND_CLOSE_SOURCE] as const;

export type ScoredCloseSource = (typeof SCORED_CLOSE_SOURCES)[number];

export const isScoredCloseSource = (source: string): source is ScoredCloseSource =>
  (SCORED_CLOSE_SOURCES as readonly string[]).includes(source);
