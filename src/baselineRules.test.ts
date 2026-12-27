import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  BASELINE_RULES_PARTICIPANTS,
  BASELINE_RULES_VERSION,
  BaselineRulesError,
  runBaselineRules,
  type BaselineRulesAnswer,
  type BaselineRulesErrorCode,
  type BaselineRulesInput,
  type BaselineRulesParticipantId,
  type BaselineRulesPick,
} from './baselineRules.js';

const ENTRANT_COUNT = 6;
const LINE_BOUND = 1_000_000;
const TOTAL = { lineTicks: 2255 };

function nba(homeLineTicks: number): BaselineRulesInput {
  return { league: 'nba', sideMarket: { market: 'spread', homeLineTicks }, total: TOTAL };
}

function nhl(homeDecimal: number, awayDecimal: number): BaselineRulesInput {
  return { league: 'nhl', sideMarket: { market: 'moneyline', homeDecimal, awayDecimal }, total: TOTAL };
}

function withTotal(lineTicks: number): BaselineRulesInput {
  return { ...nba(-35), total: { lineTicks } };
}

const SPREAD_LINES = [-LINE_BOUND, -35, -1, 0, 1, 35, LINE_BOUND];
const PRICE_PAIRS = [
  [1.65, 2.3],
  [2.3, 1.65],
  [1.91, 1.91],
  [1.001, 101],
] as const;
const TOTAL_LINES = [1, 55, 2255, LINE_BOUND];

const VALID_INPUTS: BaselineRulesInput[] = [
  ...SPREAD_LINES.map(nba),
  ...PRICE_PAIRS.map(([home, away]) => nhl(home, away)),
].flatMap((input) => TOTAL_LINES.map((lineTicks) => ({ ...input, total: { lineTicks } })));

function answerOf(input: BaselineRulesInput, participantId: BaselineRulesParticipantId): BaselineRulesAnswer {
  const answer = runBaselineRules(input).find((entry) => entry.participantId === participantId);
  assert.ok(answer, `${participantId} must answer`);
  return answer;
}

function pickOf(input: BaselineRulesInput, participantId: BaselineRulesParticipantId): BaselineRulesPick {
  const answer = answerOf(input, participantId);
  assert.ok(answer.kind === 'pick', `${participantId} must pick`);
  return answer;
}

function outcomes(input: BaselineRulesInput): string[] {
  return runBaselineRules(input).map((answer) => (answer.kind === 'pick' ? answer.side : answer.reason));
}

function assertRefused(code: BaselineRulesErrorCode, input: BaselineRulesInput): void {
  assert.throws(
    () => runBaselineRules(input),
    (error) => error instanceof BaselineRulesError && error.code === code,
    `${JSON.stringify(input)} must be refused as ${code}`,
  );
}

function assertSixPicks(input: BaselineRulesInput): void {
  const picks = runBaselineRules(input).filter((answer) => answer.kind === 'pick');
  assert.equal(picks.length, ENTRANT_COUNT, `${JSON.stringify(input)} must give six picks`);
}

test('the units: both teams carry the home handicap as their line, in tenths', () => {
  assert.deepEqual(answerOf(nba(-35), 'baseline-away'), {
    policyVersion: 'baseline-rules-v1',
    participantId: 'baseline-away',
    kind: 'pick',
    market: 'spread',
    side: 'away',
    lineTicks: -35,
  });
  assert.deepEqual(answerOf(nba(-35), 'baseline-home'), {
    policyVersion: 'baseline-rules-v1',
    participantId: 'baseline-home',
    kind: 'pick',
    market: 'spread',
    side: 'home',
    lineTicks: -35,
  });
});

test('the units: a total carries its own line, and a moneyline carries zero', () => {
  assert.deepEqual(answerOf(withTotal(2205), 'baseline-over'), {
    policyVersion: 'baseline-rules-v1',
    participantId: 'baseline-over',
    kind: 'pick',
    market: 'total',
    side: 'over',
    lineTicks: 2205,
  });
  assert.deepEqual(answerOf(nhl(1.65, 2.3), 'baseline-away'), {
    policyVersion: 'baseline-rules-v1',
    participantId: 'baseline-away',
    kind: 'pick',
    market: 'moneyline',
    side: 'away',
    lineTicks: 0,
  });
});

test('the favorite by the line: the team that gives points, and home at zero', () => {
  assert.equal(pickOf(nba(-35), 'baseline-favorite').side, 'home');
  assert.equal(pickOf(nba(35), 'baseline-favorite').side, 'away');
  assert.equal(pickOf(nba(0), 'baseline-favorite').side, 'home');
});

test('the favorite by the price: the lower decimal price, and home on a tie', () => {
  assert.equal(pickOf(nhl(1.65, 2.3), 'baseline-favorite').side, 'home');
  assert.equal(pickOf(nhl(2.3, 1.65), 'baseline-favorite').side, 'away');
  assert.equal(pickOf(nhl(1.91, 1.91), 'baseline-favorite').side, 'home');
});

test('mirrors: each pair takes opposite sides of one market at one line', () => {
  for (const input of VALID_INPUTS) {
    const label = JSON.stringify(input);
    const favorite = pickOf(input, 'baseline-favorite');
    const underdog = pickOf(input, 'baseline-underdog');
    const home = pickOf(input, 'baseline-home');
    const away = pickOf(input, 'baseline-away');
    const over = pickOf(input, 'baseline-over');
    const under = pickOf(input, 'baseline-under');

    assert.deepEqual([home.side, away.side], ['home', 'away'], label);
    assert.deepEqual([favorite.side, underdog.side].sort(), ['away', 'home'], label);
    assert.deepEqual([over.side, under.side], ['over', 'under'], label);
    for (const pick of [away, favorite, underdog]) {
      assert.deepEqual([pick.market, pick.lineTicks], [home.market, home.lineTicks], label);
    }
    assert.equal(home.market, input.sideMarket?.market, label);
    assert.deepEqual([over.market, over.lineTicks], ['total', input.total?.lineTicks], label);
    assert.deepEqual([under.market, under.lineTicks], [over.market, over.lineTicks], label);
  }
});

test("the league's market: only the spread for the NBA and only the moneyline for the NHL", () => {
  assertSixPicks(nba(-35));
  assertSixPicks(nhl(1.65, 2.3));
  assertRefused('wrong_side_market', { ...nhl(1.65, 2.3), league: 'nba' });
  assertRefused('wrong_side_market', { ...nba(-35), league: 'nhl' });
  for (const league of ['mlb', 'NBA', '', 'constructor']) {
    assertRefused('league_not_covered', { ...nba(-35), league });
    assertRefused('league_not_covered', { league, sideMarket: null, total: null });
  }
  assert.throws(() => runBaselineRules({ ...nba(-35), league: 'mlb' }), /"mlb"/);
});

test('absent is said: a market that is not offered is named by each entrant that needs it', () => {
  const noSide = 'side market not offered';
  const noTotal = 'total not offered';
  for (const input of [nba(-35), nhl(1.65, 2.3)]) {
    assert.deepEqual(outcomes(input), ['home', 'away', 'home', 'away', 'over', 'under']);
    assert.deepEqual(outcomes({ ...input, total: null }), ['home', 'away', 'home', 'away', noTotal, noTotal]);
    assert.deepEqual(outcomes({ ...input, sideMarket: null }), [noSide, noSide, noSide, noSide, 'over', 'under']);
    assert.deepEqual(
      outcomes({ ...input, sideMarket: null, total: null }),
      [noSide, noSide, noSide, noSide, noTotal, noTotal],
    );
  }
});

test('refusals: a line that is not whole tenths or is beyond the bound', () => {
  for (const line of [LINE_BOUND, -LINE_BOUND]) assertSixPicks(nba(line));
  assertSixPicks(withTotal(LINE_BOUND));
  for (const line of [-3.5, LINE_BOUND + 1, -LINE_BOUND - 1, NaN, Infinity, -Infinity]) {
    assertRefused('bad_line_ticks', nba(line));
    assertRefused('bad_line_ticks', withTotal(line));
  }
});

test('refusals: a total at or below zero', () => {
  assertSixPicks(withTotal(1));
  for (const line of [0, -1, -2255]) assertRefused('total_not_positive', withTotal(line));
});

test('refusals: a price that is not a finite number above 1, on either team', () => {
  assertSixPicks(nhl(1.01, 1.01));
  for (const price of [1, 0.5, 0, -150, NaN, Infinity]) {
    assertRefused('bad_price', nhl(price, 2.3));
    assertRefused('bad_price', nhl(2.3, price));
  }
  const textPrice: BaselineRulesInput = JSON.parse(
    '{"league":"nhl","sideMarket":{"market":"moneyline","homeDecimal":"1.65","awayDecimal":2.3},"total":null}',
  );
  assertRefused('bad_price', textPrice);
});

test('the same bytes: one argument run twice gives one JSON text, in the fixed order', () => {
  const order = [
    'baseline-home',
    'baseline-away',
    'baseline-favorite',
    'baseline-underdog',
    'baseline-over',
    'baseline-under',
  ];
  assert.equal(BASELINE_RULES_VERSION, 'baseline-rules-v1');
  assert.deepEqual([...BASELINE_RULES_PARTICIPANTS], order);
  for (const input of [...VALID_INPUTS, { ...nba(-35), sideMarket: null }, { ...nhl(1.65, 2.3), total: null }]) {
    const before = JSON.stringify(input);
    const first = runBaselineRules(input);
    const second = runBaselineRules(input);
    assert.deepEqual(first, second);
    assert.equal(JSON.stringify(first), JSON.stringify(second));
    assert.deepEqual(first.map((answer) => answer.participantId), order);
    assert.equal(JSON.stringify(input), before);
  }
});

test('pure: the module takes in one type and reads no clock, chance, environment, file or network', () => {
  const lines = readFileSync(new URL('./baselineRules.ts', import.meta.url), 'utf8').split(/\r?\n/);
  assert.deepEqual(
    lines.filter((line) => /\b(import|require)\b/.test(line)),
    ["import type { MarketKey } from './types.js';"],
  );
  assert.deepEqual(
    lines.filter((line) => /\b(Date|performance|random|crypto|process|globalThis|fetch|console)\b/.test(line)),
    [],
  );
});
