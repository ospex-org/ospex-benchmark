import { BLEND_CLOSE_SOURCE, CLOSE_SOURCE } from './closeSource.js';
import { HALF_MARGIN_DEVIG_METHOD, PROPORTIONAL_DEVIG_METHOD, SHIN_DEVIG_METHOD } from './devig.js';
import { LADDER_VERSION, MAX_LADDER_LINE } from './ladder.js';
import { MARKETS, SCHEDULE_CHANGE_TOLERANCE_MS, SCORING_POLICY_VERSION } from './scoring.js';
import type { LadderParams } from './ladder.js';
import type { MarketStats, ParticipantStats, ScoredPick, SourceRun } from './scoring.js';
import { SMOKE_LABEL } from './types.js';
import type { MarketKey } from './types.js';

/**
 * Human-readable scorecard. Never starts with raw JSON; leads with the
 * honest-labeling banner and states the metric precisely:
 * reference-closing CLV on decisions (no execution), late entries. The
 * primary summary is the equal-weight game-level aggregate; per-pick numbers
 * are secondary. Cross-participant comparison lives in the per-market
 * section — vig differs by market, so pooled numbers are context, never the
 * comparison surface for participants with different market exposure.
 * Coverage comes first — arm failures never leave the denominators.
 */

/** Exhaustive by construction: adding a MarketKey without a label is a compile error. */
const MARKET_LABEL: Record<MarketKey, string> = {
  moneyline: 'Moneyline',
  spread: 'Spread (run line)',
  total: 'Total',
};

function fmt(value: number | null, suffix = ''): string {
  return value === null ? '—' : `${value}${suffix}`;
}

function outcomes(stat: ParticipantStats): string {
  const entries = Object.entries(stat.armOutcomes);
  if (entries.length === 0) return '—';
  return entries.map(([outcome, count]) => `${outcome} ${count}`).join(' · ');
}

function reasons(counts: Record<string, number>): string {
  const entries = Object.entries(counts);
  if (entries.length === 0) return '—';
  return entries.map(([reason, count]) => `${reason} ${count}`).join(', ');
}

/**
 * The held-out cell. Two numbers, because they answer different questions
 * and only the first explains the scoreable gap: how many tagged picks
 * carried a value the tag withheld, and — when it differs — how many picks
 * the tag touched at all (the remainder were already refused by an earlier
 * gate and are disclosed under that gate's reason).
 */
function heldOut(stat: { scheduleChangedExcluded: number; scheduleChangedTagged: number }): string {
  return stat.scheduleChangedTagged === stat.scheduleChangedExcluded
    ? `${stat.scheduleChangedExcluded}`
    : `${stat.scheduleChangedExcluded} (of ${stat.scheduleChangedTagged} tagged)`;
}

function coverageRow(stat: ParticipantStats): string {
  return (
    `| ${stat.participantId} | ${stat.games} | ${outcomes(stat)} | ${stat.eligibleMarkets} | ` +
    `${stat.validDecisions} | ${stat.primaryScoreable} | ${stat.conditionalOnly} | ` +
    `${heldOut(stat)} | ${reasons(stat.unscoredByReason)} |`
  );
}

function clvRow(stat: ParticipantStats): string {
  return (
    `| ${stat.participantId} | ${stat.gamesScoreable} | ${fmt(stat.gameLevel.meanClvPct)} | ` +
    `${fmt(stat.gameLevel.medianClvPct)} | ${fmt(stat.gameLevel.beatClosePct, '%')} | ` +
    `${fmt(stat.gameLevelMarginAdjusted.meanClvPct)} | ${fmt(stat.gameLevelMarginAdjusted.medianClvPct)} | ` +
    `${fmt(stat.gameLevelMarginAdjusted.beatClosePct, '%')} | ` +
    `${stat.primaryScoreable}/${stat.eligibleMarkets} | ${fmt(stat.perPick.meanClvPct)} | ` +
    `${fmt(stat.perPickMarginAdjusted.meanClvPct)} |`
  );
}

function marketRow(stat: ParticipantStats, market: MarketStats): string {
  return (
    `| ${stat.participantId} | ${market.picks} | ${market.scoreable}/${market.eligible} | ${market.gamesScoreable} | ` +
    `${fmt(market.gameLevel.meanClvPct)} | ${fmt(market.gameLevel.medianClvPct)} | ` +
    `${fmt(market.gameLevel.beatClosePct, '%')} | ${fmt(market.gameLevelMarginAdjusted.meanClvPct)} | ` +
    `${fmt(market.gameLevelMarginAdjusted.medianClvPct)} | ${fmt(market.gameLevelMarginAdjusted.beatClosePct, '%')} | ` +
    `${heldOut(market)} | ${reasons(market.unscoredByReason)} |`
  );
}

function ladderRow(stat: ParticipantStats): string {
  const ladder = stat.totalsLadder;
  if (ladder === null) return '';
  const exact = stat.byMarket['total'];
  return (
    `| ${stat.participantId} | ${ladder.totalsPicks} | ${ladder.ladderScoreable} | ` +
    `${fmt(ladder.gameLevel.meanClvPct)} | ${fmt(ladder.gameLevel.medianClvPct)} | ` +
    `${fmt(ladder.gameLevelMarginAdjusted.meanClvPct)} | ${fmt(ladder.gameLevelMarginAdjusted.medianClvPct)} | ` +
    `${exact === undefined ? '—' : `${fmt(exact.gameLevel.meanClvPct)} (${exact.scoreable})`} | ` +
    `${fmt(ladder.meanSignedMovement)} | ${ladder.scheduleChangedExcluded} | ` +
    `${reasons(ladder.unscoredByReason)} |`
  );
}

/**
 * Reschedule-sensitivity stratum row (SPEC-line-open-evidence-model.md §7):
 * the primary aggregates recomputed over the picks the schedule tag held
 * out. Published so the exclusion is inspectable rather than merely counted.
 */
function stratumRow(stat: ParticipantStats): string {
  const s = stat.scheduleChangedStratum;
  return (
    `| ${stat.participantId} | ${s.picks} | ${s.scoreable} | ${s.gamesScoreable} | ` +
    `${fmt(s.gameLevel.meanClvPct)} | ${fmt(s.gameLevel.medianClvPct)} | ` +
    `${fmt(s.gameLevelMarginAdjusted.meanClvPct)} | ${fmt(s.gameLevelMarginAdjusted.medianClvPct)} |`
  );
}

function sensitivityRow(stat: ParticipantStats): string {
  const delta = (a: number | null, b: number | null): string =>
    a === null || b === null ? '—' : `${Math.round((b - a) * 1e4) / 1e4}`;
  const s = stat.sensitivity;
  return (
    `| ${stat.participantId} | ${s.pairedPicksEconomic}/${stat.primaryScoreable} · ${s.pairedPicksMarginAdjusted}/${stat.marginAdjustedScoreable} | ` +
    `${fmt(s.economic.proportional.meanClvPct)} | ${fmt(s.economic.shin.meanClvPct)} | ` +
    `${delta(s.economic.proportional.meanClvPct, s.economic.shin.meanClvPct)} | ` +
    `${fmt(s.marginAdjusted.proportional.meanClvPct)} | ${fmt(s.marginAdjusted.shin.meanClvPct)} | ` +
    `${delta(s.marginAdjusted.proportional.meanClvPct, s.marginAdjusted.shin.meanClvPct)} |`
  );
}

export function buildScorecardMarkdown(
  run: SourceRun,
  scored: ScoredPick[],
  stats: ParticipantStats[],
  scoredAt: string,
  ladderParams: LadderParams,
): string {
  const lines: string[] = [];
  const closesFrom = (source: string): number => scored.filter((p) => p.close?.source === source).length;
  const models = stats.filter((s) => s.kind === 'model');
  const baselines = stats.filter((s) => s.kind === 'baseline');

  lines.push(`# Reference-closing CLV scorecard — ${run.slateDate}`);
  lines.push('');
  // The RUN's label, not a constant — the scored records derive theirs the
  // same way. The shakedown warning belongs to the smoke label specifically;
  // a run under any other label must not inherit smoke prose.
  lines.push(
    run.label === SMOKE_LABEL
      ? `**Label: \`${run.label}\`** — pipeline shakedown, not a scored cohort.`
      : `**Label: \`${run.label}\`**`,
  );
  lines.push(
    run.watch !== null && run.runId.startsWith('watch-v0-')
      ? `Entry prices are the first-eligible board, fired at detection under the late-detection gate ` +
          `(board completed ${run.watch.boardCompletedAt}, detected ${run.watch.detectedAt}, ` +
          `opener age ${run.watch.openerAgeMinutes}m ≤ threshold ${run.watch.lateThresholdMinutes}m — ` +
          'verified from run_meta by the integrity gate). Still plumbing validation — this data must never appear on a leaderboard.'
      : 'Entry prices were captured LATE (lines opened days earlier), so this CLV does not reflect a real early-entry policy. This data must never appear on a leaderboard.',
  );
  lines.push('');
  lines.push(`- Source run: \`${run.runId}\` (slate sha \`${run.slateSha256.slice(0, 16)}…\`, integrity verified)`);
  lines.push(`- Scored: ${scoredAt}`);
  lines.push(`- Scoring policy: \`${SCORING_POLICY_VERSION}\` (stamped on every scored record)`);
  lines.push(
    '- Metrics: **reference-closing CLV** in expected-ROI percentage points, computed BOTH ways from the same formula and always shown side by side — **economic** (the vig-in entry price against the no-vig close: the industry-standard reading, which sits at about minus the vig when nothing moves) and **margin-adjusted** (the entry de-vigged as the close is, against the same close: 0 means the forecast exactly matched the market). Neither replaces the other. Decision CLV only; nothing was executed.',
  );
  lines.push(
    `- De-vig method: it follows the close, and one method is used at both ends of a pick. A close of one feed (${closesFrom(CLOSE_SOURCE)} picks) has \`${PROPORTIONAL_DEVIG_METHOD}\`, identical to the production closing-line capture. A close made from several bookmakers' prices (${closesFrom(BLEND_CLOSE_SOURCE)} picks) has \`${HALF_MARGIN_DEVIG_METHOD}\`: half of the margin off each side, worked from the two American prices. For the first, a \`${SHIN_DEVIG_METHOD}\` sensitivity recompute of both metrics is reported separately below — the proportional-vs-Shin choice is published, not hidden.`,
  );
  lines.push(
    '- Primary summary: **equal-weight game-level aggregate** (per-game mean CLV, averaged across games). Per-pick numbers are secondary.',
  );
  lines.push(
    '- Comparison rule: **never pool CLV across markets when comparing participants with different market exposure** — vig differs by market (a moneyline-only baseline and a three-market model are not on the same footing). Pooled tables are context; cross-participant comparison belongs in the per-market section.',
  );
  lines.push(
    '- Policy (price representation and line matching; close TIMING is a separate policy, stated in the next line): `fresh`-confidence closes only; a close whose stored no-vig probabilities disagree with its raw two-sided quotes is refused outright (`close_inconsistent`); price CLV only at the unchanged line (moved lines report signed favorable movement instead); integer push-capable lines report separately-labeled conditional variants of BOTH metrics, never pooled into primary.',
  );
  lines.push(
    `- Close timing: a close whose market the odds feed was still quoting AFTER the row's own recorded lock (a negative poll gap) is refused outright (\`close_after_start\`) — the feed's behaviour contradicts the recorded cutoff, so the row's pre-game status is not established, and it is refused for every participant and side alike (the totals ladder honors the same verdict). This is a CONSERVATIVE refusal on ambiguous evidence, not a proof of contamination: a negative gap fits at least three readings — the recorded start was early and the captured value is a genuine pre-game price, the feed quotes in-play, or the feed had simply not yet dropped the game from its live snapshot — and the row alone cannot separate them. Separately, a close whose lock differs from the frozen bundle's scheduled start by at least ${SCHEDULE_CHANGE_TOLERANCE_MS} ms is TAGGED \`scheduleChanged\`: its CLV is still computed and recorded in full and it stays in every coverage denominator, but it is held out of the primary same-schedule estimate, disclosed in the Schedule-changed column below, and republished in its own reschedule-sensitivity table.`,
  );
  lines.push(
    "- Known limitation, stated rather than smoothed over: the recorded lock is the scheduled start as it was known when the close was captured — a PREDICTION of first pitch, never ground truth. Neither check above detects a start that moved EARLIER without the upstream capture noticing; in that case the lock, the schedule row it came from, and the frozen bundle start are the SAME wrong instant, and no comparison available to this scorer can separate them. Detecting that needs an independent start-time source (the on-chain contest start served by the public API, or a league schedule feed). A close passing these gates is therefore not evidence that the game had not started.",
  );
  lines.push(
    `- Totals ladder: \`${LADDER_VERSION}\` is the preregistered CANDIDATE line-value method (dispersion parameter \`${ladderParams.parameterVersion}\`, k = ${ladderParams.k}) — its independent alternate-ladder validation is pending, so ladder columns are sensitivity output: separately labeled, never pooled into the primary columns. Line movement alone never disqualifies a totals pick; the shared close-quality gates and the method domain (MLB, half-step lines up to ${MAX_LADDER_LINE}, solvable closes) still can, each disclosed with a typed reason. Known approximation: the smooth model's push probability runs roughly 1-2 percentage points HIGH at even integer lines and LOW at odd ones (parity oscillation; see docs/TOTALS_DISPERSION.md).`,
  );
  lines.push('');

  lines.push('## Coverage (failures stay in the denominators)');
  lines.push('');
  lines.push(
    'A schedule-changed pick is never dropped: it keeps its place in Eligible markets and Valid decisions, its CLV is computed and recorded on its own scored record whenever the close-quality gates allow, and only its membership in the primary same-schedule estimate is withheld — the withheld values are republished in the reschedule-sensitivity table below. The Schedule-changed column counts the tagged picks that CARRIED a value, which is exactly what the tag removed from Primary-scoreable; when the tag also touched picks an earlier gate had already refused, that larger count is shown in parentheses and those picks are disclosed under their own reason.',
  );
  lines.push('');
  lines.push(
    '| Participant | Games | Arm outcomes | Eligible markets | Valid decisions | Primary-scoreable | Conditional-only | Schedule-changed (held out) | Unscored (reason) |',
  );
  lines.push('|---|---|---|---|---|---|---|---|---|');
  for (const stat of models) lines.push(coverageRow(stat));
  for (const stat of baselines) lines.push(coverageRow(stat));
  lines.push('');

  lines.push('## Reference-closing CLV (pooled across each participant’s markets — context only)');
  lines.push('');
  lines.push(
    'Model rows pool moneyline, spread, and total exposure; single-market baselines pool nothing. Compare participants in the per-market section below.',
  );
  lines.push('');
  const CLV_HEADER =
    '| Participant | Games scoreable | Econ game-mean | Econ median | Econ beat close | Margin-adj game-mean | Margin-adj median | Margin-adj beat close | Scoreable/eligible | Per-pick econ mean | Per-pick margin-adj mean |';
  const CLV_DIVIDER = '|---|---|---|---|---|---|---|---|---|---|---|';
  lines.push(CLV_HEADER);
  lines.push(CLV_DIVIDER);
  for (const stat of models) lines.push(clvRow(stat));
  lines.push('');
  lines.push('### Deterministic baselines');
  lines.push('');
  lines.push(CLV_HEADER);
  lines.push(CLV_DIVIDER);
  for (const stat of baselines) lines.push(clvRow(stat));
  lines.push('');

  lines.push('## By market (game-level — the cross-participant comparison surface)');
  lines.push('');
  lines.push(
    'One table per market, every participant active in it — the only like-for-like comparison when market exposure differs. Rows are ordered by the market’s own game-level mean (not the pooled aggregate). Within a market each game contributes at most one pick per participant, so game-level and per-pick aggregates coincide today; the within-game clustering is applied regardless.',
  );
  lines.push('');
  for (const marketKey of MARKETS) {
    const active = stats
      .map((stat) => ({ stat, market: stat.byMarket[marketKey] }))
      .filter((entry): entry is { stat: ParticipantStats; market: MarketStats } => entry.market !== undefined);
    if (active.length === 0) continue;
    // Ranked by THIS market's result — the pooled ordering must not leak
    // into the per-market comparison surface. Nulls (nothing scoreable) last.
    active.sort((a, b) => {
      const aMean = a.market.gameLevel.meanClvPct;
      const bMean = b.market.gameLevel.meanClvPct;
      if (aMean === null && bMean === null) return 0;
      if (aMean === null) return 1;
      if (bMean === null) return -1;
      return bMean - aMean;
    });
    lines.push(`### ${MARKET_LABEL[marketKey]}`);
    lines.push('');
    lines.push(
      '| Participant | Picks | Scoreable/eligible | Games scoreable | Econ mean | Econ median | Econ beat close | Margin-adj mean | Margin-adj median | Margin-adj beat close | Schedule-changed (held out) | Unscored (reason) |',
    );
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const { stat, market } of active) lines.push(marketRow(stat, market));
    lines.push('');
  }

  const withLadder = stats.filter((stat) => stat.totalsLadder !== null);
  if (withLadder.length > 0) {
    // Ranked by the ladder's own game-level mean, nulls last — same
    // own-column ranking rule as the per-market tables.
    withLadder.sort((a, b) => {
      const aMean = a.totalsLadder?.gameLevel.meanClvPct ?? null;
      const bMean = b.totalsLadder?.gameLevel.meanClvPct ?? null;
      if (aMean === null && bMean === null) return 0;
      if (aMean === null) return 1;
      if (bMean === null) return -1;
      return bMean - aMean;
    });
    lines.push(`## Totals ladder (\`${LADDER_VERSION}\` candidate — sensitivity output pending validation)`);
    lines.push('');
    lines.push(
      `Generalized push-aware CLV \`100·(q_W·D_e + q_P − 1)\` (economic) and \`100·(q_W/q_entry + q_P − 1)\` (margin-adjusted), with q_W/q_P from the \`${LADDER_VERSION}\` negative-binomial ladder — mean solved from the close (push-conditioned at integer lines), evaluated at the ENTRY line, so line movement alone never disqualifies a pick (the shared close-quality gates and the method domain still can; refusals are typed in the Unscored column). At an unchanged half-line the ladder value equals the exact-line value; at an unchanged integer line it equals the conditional CLV shrunk by the push mass. \`${LADDER_VERSION}\` is the preregistered CANDIDATE line-value method: until its independent alternate-ladder validation artifact is published these columns are sensitivity output, never pooled into primary, and integer same-line picks remain conditional-only in the primary metrics. The exact-line column repeats the conservative same-line-only reading from the per-market table above; signed movement needs no model (0 = unmoved) and is averaged over the ladder-scored picks.`,
    );
    lines.push('');
    lines.push(
      '| Participant | Totals picks | Ladder-scored | Ladder econ mean | Ladder econ median | Ladder margin-adj mean | Ladder margin-adj median | Exact-line econ mean (n) | Mean signed movement | Schedule-changed (held out) | Unscored (reason) |',
    );
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|');
    for (const stat of withLadder) lines.push(ladderRow(stat));
    lines.push('');
  }

  // Reschedule-sensitivity stratum — rendered only when the tag touched
  // something, so a same-schedule slate is not padded with an empty table.
  const tagged = stats.filter((stat) => stat.scheduleChangedStratum.picks > 0);
  if (tagged.length > 0) {
    lines.push('## Reschedule-sensitivity stratum (held out of primary — shown, not discarded)');
    lines.push('');
    lines.push(
      `The picks whose close locked at least ${SCHEDULE_CHANGE_TOLERANCE_MS} ms away from the frozen bundle start, aggregated exactly like the primary columns but over that set alone. Their values are withheld from the primary same-schedule estimate, never from publication — the point of the stratum is that a reader can see whether the rescheduled picks behaved differently rather than take the exclusion on trust. Small-n by construction; never pooled with primary.`,
    );
    lines.push('');
    lines.push(
      '| Participant | Tagged picks | Scoreable | Games scoreable | Econ mean | Econ median | Margin-adj mean | Margin-adj median |',
    );
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const stat of tagged) lines.push(stratumRow(stat));
    lines.push('');
  }

  lines.push(`## De-vig sensitivity (\`${SHIN_DEVIG_METHOD}\` vs \`${PROPORTIONAL_DEVIG_METHOD}\`)`);
  lines.push('');
  lines.push(
    'Both metrics recomputed under the Shin de-vig, from the raw two-sided quotes at entry and close. This is a within-participant method-sensitivity readout (pooled game-level means), not a comparison surface. It is a PAIRED comparison: a pick enters only when both methods produced a value, and the proportional columns are re-aggregated over that identical paired set — so a Δ can only ever reflect the method, never coverage (unpaired picks are disclosed in the paired-picks column; a close whose stored probabilities disagree with its raw quotes is refused outright as `close_inconsistent`). If the deltas are small, the conclusions do not depend on the de-vig choice. A pick with a close made from several bookmakers\' prices is never paired: on two sides its method and the Shin de-vig are the same sum.',
  );
  lines.push('');
  lines.push(
    '| Participant | Paired picks (econ · margin-adj) | Econ (proportional, paired) | Econ (shin) | Δ | Margin-adj (proportional, paired) | Margin-adj (shin) | Δ |',
  );
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const stat of models) lines.push(sensitivityRow(stat));
  for (const stat of baselines) lines.push(sensitivityRow(stat));
  lines.push('');

  const moved = scored.filter((p) => p.result.unscoredReason === 'line_moved');
  if (moved.length > 0) {
    lines.push('## Moved lines (exact-line CLV unavailable; ladder CLV + favorable movement reported)');
    lines.push('');
    lines.push(
      '| Participant | Game | Market | Selection | Entry line | Closing line | Favorable movement | Ladder econ | Ladder margin-adj |',
    );
    lines.push('|---|---|---|---|---|---|---|---|---|');
    for (const pick of moved) {
      lines.push(
        `| ${pick.participantId} | \`${pick.gameId}\` | ${pick.market} | ${pick.selection} | ${pick.line ?? '—'} | ${pick.close?.line ?? '—'} | ${fmt(pick.result.lineMovementFavorable)} | ${fmt(pick.ladder?.economicClvPct ?? null)} | ${fmt(pick.ladder?.marginAdjustedClvPct ?? null)} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Caveats');
  lines.push('');
  lines.push('- One reference close for each pick: this is reference-closing CLV, not a market consensus close.');
  lines.push(
    '- Every participant saw the same games, so participant rows are not independent samples; uncertainty intervals are out of scope for the smoke.',
  );
  lines.push('- No execution layer existed: decision CLV only, no fills, no execution CLV.');
  lines.push('');
  return lines.join('\n');
}
