import { z } from 'zod/v4';
import { redactSecretsInJson } from './config.js';
import { SIDES_OF_MARKET } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The form of what a model answers. */
export const ANSWER_VERSION = 'answer-v1';

/** The league whose games have a goalie to name. */
const HOCKEY = 'nhl';
const MOST_OUT = 8;
const EXPECTS_WORDS = 40;
const REASONS_WORDS = 80;
const HIGHEST_RATING = 5;
const HALF_POINT = 0.5;
const EVEN_MONEY = 100;
const FAULT_LENGTH = 300;

/** Every string of a JSON text, whole, with its colon when it is the name of a field. */
const STRINGS = /"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?/g;

const RATINGS = ['valuation', 'trend', 'consensus', 'news', 'softness'] as const;

const nameForm = z.string().refine((name) => name.trim() !== '', 'a name is not empty');
const chanceForm = z.number().min(0).max(1);
const ratingForm = z.int().min(1).max(HIGHEST_RATING);
const wordsForm = (most: number) => z.string().refine((text) => isWithin(wordsOf(text), most), `1 to ${most} words`);

/** What a market's outside number can be: a line in half points, or an American price. */
const CLOSE_FORMS = {
  moneyline: z.int().refine((price) => Math.abs(price) >= EVEN_MONEY, 'an American price is +100 or more, or -100 or less'),
  spread: z.number().multipleOf(HALF_POINT),
  total: z.number().positive().multipleOf(HALF_POINT),
};

function factsForm(league: string) {
  const out = z.array(nameForm).max(MOST_OUT);
  const goalie = nameForm.nullable();
  return z.strictObject({
    out: z.strictObject({ home: out, away: out }),
    ...(league === HOCKEY ? { goalies: z.strictObject({ home: goalie, away: goalie }) } : {}),
  });
}

const pickForm = (market: MarketKey) =>
  z.strictObject({
    side: z.enum(SIDES_OF_MARKET[market]),
    valuation: ratingForm,
    trend: ratingForm,
    consensus: ratingForm,
    news: ratingForm,
    softness: ratingForm,
    driver: z.enum(RATINGS),
    expects: wordsForm(EXPECTS_WORDS),
    close: CLOSE_FORMS[market],
    wins: chanceForm,
    beatsClose: chanceForm,
    wouldPass: z.boolean(),
    reasons: wordsForm(REASONS_WORDS),
  });

/** The form of an answer for a game of a league: its facts, and one pick for each market that is asked. */
const answerForm = (league: string, markets: readonly MarketKey[]) =>
  z.strictObject({
    facts: factsForm(league),
    picks: z.strictObject(Object.fromEntries(markets.map((market) => [market, pickForm(market)]))),
  });

/** What a model says of one market. */
export type ModelPick = z.infer<ReturnType<typeof pickForm>>;

/** An answer's picks by their markets, when it has no fault; or every fault that it has. */
export type Checked = { faults: []; picks: Record<string, ModelPick> } | { faults: string[]; picks: null };

/** The same form as a JSON schema. It cannot say how many words a text may have, nor what an American price is. */
export const answerSchema = (league: string, markets: readonly MarketKey[]) => z.toJSONSchema(answerForm(league, markets));

/** Checks an answer as it came against the form. */
export function checkAnswer(body: string, league: string, markets: readonly MarketKey[]): Checked {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { faults: ['it is not JSON'], picks: null };
  }
  const read = answerForm(league, markets).safeParse(parsed);
  const faults = read.success ? [] : read.error.issues.map(({ path, message }) => faultOf(path.join('.'), message));
  if (fieldsWritten(body) !== fieldsIn(parsed)) faults.push('a field is there twice');
  return read.success && faults.length === 0 ? { faults: [], picks: read.data.picks } : { faults, picks: null };
}

/** A fault as one line, whatever text of the answer it quotes. A secret in it is struck out while it is whole. */
const faultOf = (path: string, message: string): string =>
  redactSecretsInJson(`${path === '' ? '' : `${path}: `}${message}`).replace(/[^\x20-\x7e]+/g, ' ').slice(0, FAULT_LENGTH);

const fieldsWritten = (json: string): number => [...json.matchAll(STRINGS)].filter(([, colon]) => colon !== undefined).length;

function fieldsIn(json: unknown): number {
  let count = 0;
  const left = [json];
  while (left.length > 0) {
    const value = left.pop();
    if (value === null || typeof value !== 'object') continue;
    const children: unknown[] = Object.values(value);
    if (!Array.isArray(value)) count += children.length;
    for (const child of children) left.push(child);
  }
  return count;
}

const wordsOf = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;
const isWithin = (count: number, most: number): boolean => count >= 1 && count <= most;
