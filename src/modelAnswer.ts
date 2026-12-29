import { z } from 'zod/v4';
import { plainLine } from './console.js';
import { hiddenIn } from './hiddenCharacters.js';
import { isAmericanPrice } from './odds.js';
import { SIDES_OF_MARKET } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The form of what a model answers. */
export const ANSWER_VERSION = 'answer-v1';

/** The league whose games have a goalie to name. */
export const HOCKEY = 'nhl';
/** The most players of an answer, and the most words and characters of each of its texts. */
export const MOST_PLAYERS = 6;
export const NAME_LENGTH = 60;
export const NOTE_WORDS = 15;
export const NOTE_LENGTH = 160;
export const EXPECTS_WORDS = 40;
export const EXPECTS_LENGTH = 400;
export const REASONS_WORDS = 80;
export const REASONS_LENGTH = 800;
/** A rating says how likely a thing is to move the number: the lowest that it is no factor, the highest that it is dominant. */
export const LOWEST_RATING = 1;
export const HIGHEST_RATING = 5;
const HALF_POINT = 0.5;
const CHANCE_PARTS = 10_000;

const UNKNOWN_FIELD = 'a field that the form does not have';

/** Every string of a JSON text, whole, with its colon when it is the name of a field. */
const STRINGS = /"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?/g;

/** The five things that a pick rates. */
export const RATINGS = ['valuation', 'trend', 'consensus', 'news', 'softness'] as const;
/** The driver of a pick whose number has nothing that moves it. */
export const NO_DRIVER = 'none';
const TEAMS = SIDES_OF_MARKET.spread;

/** A text of an answer: its length is bounded and it stays on its line. It can hold markup, so a page shows it as plain text. */
const textForm = (most: number) =>
  z.string().max(most, `at most ${most} characters`).refine((text) => hiddenIn(text) === null, 'it holds a character that cannot be seen');
/** A name that a model says, or is shown: not empty, of a bounded length, and with no character that cannot be seen. */
export const nameForm = textForm(NAME_LENGTH).refine((name) => name.trim() !== '', 'a name is not empty');
/** Whether a chance has at most four decimal places. */
export const fitsDecimals = (chance: number): boolean => Math.round(chance * CHANCE_PARTS) / CHANCE_PARTS === chance;
const chanceForm = z.number().min(0).max(1).refine(fitsDecimals, 'at most four decimal places');
const ratingForm = z.literal([LOWEST_RATING, 2, 3, 4, HIGHEST_RATING]);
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
/** Whether a pick names a driver exactly when a rating of it is above the lowest. */
export const driverFits = (pick: Record<(typeof RATINGS)[number] | 'driver', unknown>): boolean =>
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
export const answerForm = (league: string, markets: readonly MarketKey[]) =>
  z.strictObject({
    facts: factsForm(league),
    picks: z.strictObject(Object.fromEntries(markets.map((market) => [market, pickForm(market)]))),
  });

/** What a model says of one market. */
export type ModelPick = z.infer<ReturnType<typeof pickForm>>;

/** What an answer with no fault says: its facts, and its picks by their markets. */
export type Said = z.infer<ReturnType<typeof answerForm>>;

/** A fault as anyone may read it: its place in the answer, and a message of ours that holds nothing of the answer. */
export interface PublicFault {
  place: string;
  message: string;
}

/** An answer that has no fault; or every fault that it has, once for the model and once as anyone may read it. */
export type Checked = { faults: []; publicFaults: []; said: Said } | { faults: string[]; publicFaults: PublicFault[]; said: null };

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
    return refused([{ place: '', message: 'it is not JSON' }]);
  }
  const read = answerForm(league, markets).safeParse(parsed);
  const faults = read.success ? [] : read.error.issues.map(({ code, path, message }) => ({ place: path.join('.'), message, quotes: code === 'unrecognized_keys' }));
  if (fieldsWritten(body) !== fieldsIn(parsed)) faults.push({ place: '', message: 'a field is there twice', quotes: false });
  return read.success && faults.length === 0 ? { faults: [], publicFaults: [], said: read.data } : refused(faults);
}

/** An answer that is not used for these faults. The message of one that quotes the answer is for the model alone. */
export const refused = (faults: readonly (PublicFault & { quotes?: boolean })[]): Checked => ({
  faults: faults.map(({ place, message }) => faultOf(place, message)),
  publicFaults: faults.map(({ place, message, quotes }) => ({ place, message: quotes === true ? UNKNOWN_FIELD : message })),
  said: null,
});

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
export const wordsOf = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;
export const isWithin = (count: number, most: number): boolean => count >= 1 && count <= most;
