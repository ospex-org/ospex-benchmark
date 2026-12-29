import { z } from 'zod';
import { addressForm, nameForm } from './entrants.js';
import { hiddenIn } from './hiddenCharacters.js';
import { lineForm, priceForm, totalForm } from './marketNumber.js';
import { SIDES_OF_MARKET } from './publicBoard.js';

/** The format of an entry whose pick a fixed rule made. */
export const RULE_PICK = 'ospex.rule-pick.v1';
/** The format of an entry whose pick a person made. */
export const PERSON_PICK = 'ospex.person-pick.v1';

/** The most units that a person can give a pick. A rule's is always 1. */
export const MOST_UNITS = 5;
/** The most characters that a person's words can have. */
export const WORDS_LENGTH = 800;

const POINTS_BOUND = 1000;
const HIGHEST_PRICE = 100_000;
const TEAM_LENGTH = 64;
const FIRST_TIME = 1_000_000_000;
const LAST_TIME = 9_999_999_999;

const isInBounds = (line: number): boolean => Math.abs(line) < POINTS_BOUND;
const NOT_IN_BOUNDS = `it is not below ${POINTS_BOUND} either way`;

const countForm = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const timeForm = z.number().int().min(FIRST_TIME).max(LAST_TIME);
const teamForm = z
  .string()
  .regex(/^[ -~]*$/, 'it is not printable ASCII')
  .max(TEAM_LENGTH, `it has more than ${TEAM_LENGTH} characters`)
  .refine((name) => name.trim() !== '', 'it has no word');
const leagueForm = z.string().regex(/^[a-z0-9]{1,16}$/, 'it is not 1 to 16 lower-case letters and digits');
const pricedForm = priceForm.refine((price) => Math.abs(price) <= HIGHEST_PRICE, `it is not within ${HIGHEST_PRICE}`);
const pointsForm = lineForm.refine(isInBounds, NOT_IN_BOUNDS);

/** What a person says of a pick. */
export const wordsForm = z
  .string()
  .refine((words) => Array.from(words).length <= WORDS_LENGTH, `it has more than ${WORDS_LENGTH} characters`)
  .refine((words) => hiddenIn(words) === null, 'it holds a character that cannot be seen')
  .refine((words) => words.trim() !== '', 'it has no word');

const SHARED = {
  author: addressForm,
  game: z.object({ away: teamForm, home: teamForm, id: countForm, league: leagueForm }).strict(),
  read: z.object({ block: countForm, taken: timeForm, time: timeForm }).strict(),
};

const bothTeams = <Each extends z.ZodTypeAny>(each: Each) => z.object({ away: each, home: each }).strict();

const MONEYLINE = {
  market: z.literal('moneyline'),
  side: z.enum(SIDES_OF_MARKET.moneyline),
  price: bothTeams(pricedForm),
};
const SPREAD = {
  market: z.literal('spread'),
  side: z.enum(SIDES_OF_MARKET.spread),
  line: bothTeams(pointsForm).refine(({ away, home }) => away + home === 0, 'its two sides do not mirror each other'),
  price: bothTeams(pricedForm),
};
const TOTAL = {
  market: z.literal('total'),
  side: z.enum(SIDES_OF_MARKET.total),
  line: totalForm.refine(isInBounds, NOT_IN_BOUNDS),
  price: z.object({ over: pricedForm, under: pricedForm }).strict(),
};

const formOf = <Own extends z.ZodRawShape>(own: Own) =>
  z.discriminatedUnion('market', [
    z.object({ ...SHARED, ...own, ...MONEYLINE }).strict(),
    z.object({ ...SHARED, ...own, ...SPREAD }).strict(),
    z.object({ ...SHARED, ...own, ...TOTAL }).strict(),
  ]);

/** The form of an entry in each format that this program writes: every field of the formats' page, each within its bounds. */
export const ENTRY_FORMS = {
  [RULE_PICK]: formOf({ format: z.literal(RULE_PICK), rule: nameForm, rules: nameForm, units: z.literal(1) }),
  [PERSON_PICK]: formOf({
    format: z.literal(PERSON_PICK),
    units: z.number().int().min(1).max(MOST_UNITS),
    words: wordsForm.nullable(),
  }),
};
