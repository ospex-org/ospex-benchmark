import { deepFreeze } from './freeze.js';

/** What the model of an entrant is asked with. */
export interface ModelEntrant {
  /** The name that its picks, kept answers and account carry. */
  entrant: string;
  /** The model's id, as its provider names it. */
  model: string;
  /** The file of its prompt, in the folder `prompts/`. */
  prompt: string;
  /** Whether it may search the web, and at most how often in one try. */
  search: { on: boolean; most: number };
}

/** The entrants whose picks a model decides. The two of one model differ in their prompt and in search alone. */
export const MODELS: readonly ModelEntrant[] = deepFreeze([
  { entrant: 'claude-opus-5-6-search', model: 'claude-opus-5-6', prompt: 'full-draft-2.txt', search: { on: true, most: 5 } },
  { entrant: 'claude-opus-5-6-plain', model: 'claude-opus-5-6', prompt: 'plain-draft-2.txt', search: { on: false, most: 0 } },
]);

/** Their names. `picks` places for one of them only when it is named. */
export const MODEL_ENTRANTS: readonly string[] = MODELS.map(({ entrant }) => entrant);
