import { z } from 'zod/v4';
import { redactSecretsInJson } from './config.js';
import { hiddenIn } from './hiddenCharacters.js';
import { NO_RESULT, PLAIN_WORD, type Search } from './modelTurn.js';

/** The most characters of a search's words and of a page's title, and of a page's address. */
const MOST_OF_WORDS = 300;
const MOST_OF_AN_ADDRESS = 2048;

const WEB: readonly string[] = ['http:', 'https:'];

/** What stands for the provider's word for a search that failed when it is no plain word. */
const OTHER_REASON = 'another reason';

/** What a public record says of one search: its words, and the address and the title of each page that it found. Null stands for a text that no record holds. */
export const searchedForm = z.strictObject({
  query: z.string().nullable(),
  found: z.array(z.strictObject({ url: z.string().nullable(), title: z.string().nullable() })),
  failed: z.string().nullable(),
});

/**
 * One search as a public record holds it. Each text came from a model or from a page that it found, so each one is held
 * by itself: one that does not fit is null, and the record stands.
 */
export const searchedOf = ({ query, found, failed }: Search): z.infer<typeof searchedForm> => ({
  query: heldOrNull(query, MOST_OF_WORDS),
  found: found.map(({ url, title }) => ({
    url: isWebAddress(url) ? heldOrNull(url, MOST_OF_AN_ADDRESS) : null,
    title: title === null ? null : heldOrNull(title, MOST_OF_WORDS),
  })),
  failed: failed === null || failed === NO_RESULT || PLAIN_WORD.test(failed) ? failed : OTHER_REASON,
});

const heldOrNull = (text: string, most: number): string | null => (text.length <= most && hiddenIn(text) === null && hasNoSecret(JSON.stringify(text)) ? text : null);

/** Whether a text as a record writes it holds no key of this program, and no more layers of escapes than are read for one. */
const hasNoSecret = (written: string): boolean => redactSecretsInJson(written) === written;

const isWebAddress = (text: string): boolean => {
  try {
    return WEB.includes(new URL(text).protocol);
  } catch {
    return false;
  }
};
