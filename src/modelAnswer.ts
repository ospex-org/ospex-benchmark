import { z } from 'zod/v4';
import { plainLine } from './console.js';
import { isAmericanPrice } from './odds.js';
import { SIDES_OF_MARKET } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The form of what a model answers. */
export const ANSWER_VERSION = 'answer-v1';

/** The league whose games have a goalie to name. */
const HOCKEY = 'nhl';
const MOST_PLAYERS = 6;
const NAME_LENGTH = 60;
const NOTE_WORDS = 15;
const NOTE_LENGTH = 160;
const EXPECTS_WORDS = 40;
const EXPECTS_LENGTH = 400;
const REASONS_WORDS = 80;
const REASONS_LENGTH = 800;
const LOWEST_RATING = 1;
const HALF_POINT = 0.5;

/** Every string of a JSON text, whole, with its colon when it is the name of a field. */
const STRINGS = /"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?/g;

/** A control or a format character, among them a tab and the marks that turn the reading direction, or a break of a line. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const RATINGS = ['valuation', 'trend', 'consensus', 'news', 'softness'] as const;
/** The driver of a pick whose number has nothing that moves it. */
const NO_DRIVER = 'none';
const TEAMS = SIDES_OF_MARKET.spread;

/** A text of an answer: its length is bounded and it stays on its line. It can hold markup, so a page shows it as plain text. */
const textForm = (most: number) =>
  z.string().max(most, `at most ${most} characters`).refine((text) => !UNSEEN.test(text), 'it holds a character that cannot be seen');
/** A name that a model says, or is shown: not empty, of a bounded length, and with no character that cannot be seen. */
export const nameForm = textForm(NAME_LENGTH).refine((name) => name.trim() !== '', 'a name is not empty');
const chanceForm = z.number().min(0).max(1);
const ratingForm = z.literal([LOWEST_RATING, 2, 3, 4, 5]);
const wordsForm = (most: number, length: number) => textForm(length).refine((text) => isWithin(wordsOf(text), most), `1 to ${most} words`);

/** What the market's number can be at a game's start: a line in half points, or an American price. */
const CLOSE_FORMS = {
  moneyline: z.int().refine(isAmericanPrice, 'an American price is +100 or more, or -100 or less'),
  spread: z.number().multipleOf(HALF_POINT),
  total: z.number().positive().multipleOf(HALF_POINT),
};

const playerForm = z.strictObject({ team: z.enum(TEAMS), name: nameForm, plays: z.boolean(), note: wordsForm(NOTE_WORDS, NOTE_LENGTH) });
/** The players of a game. A list that is too long is one fault, however many of its entries have one of their own. */
const playersForm = z.array(z.unknown()).max(MOST_PLAYERS, { abort: true }).pipe(z.array(playerForm));

function factsForm(league: string) {
  const goalie = nameForm.nullable();
  return z.strictObject({
    players: playersForm,
    ...(league === HOCKEY ? { goalies: z.strictObject({ home: goalie, away: goalie }) } : {}),
  });
}

/** A pick has no driver exactly when each of its ratings is the lowest. This is read of a pick with other faults too. */
const DRIVER_RULE = {
  path: ['driver'],
  message: `it is "${NO_DRIVER}" exactly when every rating is ${LOWEST_RATING}`,
  when: ({ value }: { value: unknown }) => isObject(value),
};
const driverFits = (pick: Record<(typeof RATINGS)[number] | 'driver', unknown>): boolean =>
  (pick.driver === NO_DRIVER) === RATINGS.every((name) => pick[name] === LOWEST_RATING);

const pickForm = (market: MarketKey) =>
  z.strictObject({
    side: z.enum(SIDES_OF_MARKET[market]),
    valuation: ratingForm,
    trend: ratingForm,
    consensus: ratingForm,
    news: ratingForm,
    softness: ratingForm,
    driver: z.enum([...RATINGS, NO_DRIVER]),
    expects: wordsForm(EXPECTS_WORDS, EXPECTS_LENGTH),
    close: CLOSE_FORMS[market],
    wins: chanceForm,
    beatsClose: chanceForm,
    wouldPass: z.boolean(),
    reasons: wordsForm(REASONS_WORDS, REASONS_LENGTH),
  }).refine(driverFits, DRIVER_RULE);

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

/** The limits of a JSON schema that the models' provider refuses. */
const REFUSED_LIMITS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems'] as const;

/**
 * The same form as a JSON schema that the models' provider takes. It leaves out the limits of a number and of a list,
 * how many words a text may have and which characters, what an American price is and when a pick has no driver. The
 * check alone holds an answer to those, and to the length of a text, which the schema names.
 */
export function answerSchema(league: string, markets: readonly MarketKey[]) {
  const { $schema: _, ...schema } = z.toJSONSchema(answerForm(league, markets), {
    override: ({ jsonSchema }) => {
      for (const limit of REFUSED_LIMITS) delete jsonSchema[limit];
    },
  });
  return schema;
}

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

/** A fault as one line, whatever text of the answer it quotes. */
const faultOf = (path: string, message: string): string => plainLine(`${path === '' ? '' : `${path}: `}${message}`);

const fieldsWritten = (json: string): number => [...json.matchAll(STRINGS)].filter(([, colon]) => colon !== undefined).length;

function fieldsIn(json: unknown): number {
  let count = 0;
  const left = [json];
  while (left.length > 0) {
    const value = left.pop();
    if (!isObject(value)) continue;
    const children: unknown[] = Object.values(value);
    if (!Array.isArray(value)) count += children.length;
    for (const child of children) left.push(child);
  }
  return count;
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;
const wordsOf = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;
const isWithin = (count: number, most: number): boolean => count >= 1 && count <= most;
