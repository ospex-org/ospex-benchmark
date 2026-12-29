import { z } from 'zod';
import { SHA256_HEX } from './canonical.js';
import { formOf, pointsForm, pricedForm, textForm, totalPointsForm } from './entryForm.js';
import {
  EXPECTS_LENGTH,
  EXPECTS_WORDS,
  fitsDecimals,
  HIGHEST_RATING,
  HOCKEY,
  LOWEST_RATING,
  MOST_PLAYERS,
  NAME_LENGTH,
  NO_DRIVER,
  NOTE_LENGTH,
  NOTE_WORDS,
  RATINGS,
  REASONS_LENGTH,
  REASONS_WORDS,
  driverFits,
  isWithin,
  wordsOf,
} from './modelAnswer.js';

/** The format of an entry whose pick a model made. */
export const MODEL_PICK = 'ospex.model-pick.v1';

const hashForm = z.string().regex(SHA256_HEX, 'it is not 64 hex digits in lower case');
const ratingForm = z.number().int().min(LOWEST_RATING).max(HIGHEST_RATING);
const chanceForm = z.number().min(0).max(1).refine(fitsDecimals, 'it has more than four decimal places');
const wordedForm = (most: number, length: number) => textForm(length).refine((text) => isWithin(wordsOf(text), most), `it is not 1 to ${most} words`);
const nameForm = textForm(NAME_LENGTH);
const teamForm = z.enum(['away', 'home']);

const SAID = {
  format: z.literal(MODEL_PICK),
  units: z.literal(1),
  asked: z.object({ prompt: hashForm, record: hashForm }).strict(),
  valuation: ratingForm,
  trend: ratingForm,
  consensus: ratingForm,
  news: ratingForm,
  softness: ratingForm,
  driver: z.enum([...RATINGS, NO_DRIVER]),
  expects: wordedForm(EXPECTS_WORDS, EXPECTS_LENGTH),
  wins: chanceForm,
  beatsClose: chanceForm,
  wouldPass: z.boolean(),
  reasons: wordedForm(REASONS_WORDS, REASONS_LENGTH),
  players: z
    .array(z.object({ team: teamForm, name: nameForm, plays: z.boolean(), note: wordedForm(NOTE_WORDS, NOTE_LENGTH) }).strict())
    .max(MOST_PLAYERS),
  goalies: z.object({ away: nameForm.nullable(), home: nameForm.nullable() }).strict().optional(),
};

/** The form of an entry whose pick a model made: every field of the formats' page, each within its bounds. */
export const MODEL_ENTRY_FORM = formOf(SAID, {
  moneyline: { closePrice: pricedForm },
  spread: { closeLine: pointsForm },
  total: { closeLine: totalPointsForm },
})
  .refine(driverFits, { path: ['driver'], message: `it is "${NO_DRIVER}" exactly when every rating is ${LOWEST_RATING}` })
  .refine(({ game, goalies }) => (game.league === HOCKEY) === (goalies !== undefined), { path: ['goalies'], message: `they are there exactly in the league ${HOCKEY}` });
