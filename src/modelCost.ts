import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import type { ModelRequest } from './ask.js';
import type { ModelEntrant } from './modelEntrants.js';
import type { Turn } from './modelTurn.js';

const PRICES_FILE = fileURLToPath(new URL('../prices/models.json', import.meta.url));
const MILLIONTHS = 1_000_000;
const SEARCHES_PRICED = 1_000;

/** A model's published price. */
export const priceForm = z.strictObject({
  inputPerMillion: z.number().positive(),
  outputPerMillion: z.number().positive(),
  perThousandSearches: z.number().positive(),
  page: z.url(),
  read: z.iso.date(),
});
const pricesForm = z.record(z.string(), priceForm);

/** The published price of a model in dollars: a million tokens in and out, a thousand searches, the page that says so and the day it was read. */
export type Price = z.infer<typeof priceForm>;

/** The published prices by the id of their model. */
export type Prices = Readonly<Record<string, Price>>;

/** The file's prices. Throws for a file of another form. */
export const readPrices = (): Prices => pricesForm.parse(JSON.parse(readFileSync(PRICES_FILE, 'utf8')));

/** A count that the cost is not reckoned with here, whether or not it has a price: with any of it the cost is not known. */
const NONE = z.literal(0).nullish();

/**
 * A provider's count of a turn whose cost is reckoned here. One with a cache, a fetched page, another region, tier or
 * speed in it, or with a count missing, does not fit. A field that is not named here is passed over.
 */
const countForm = z.object({
  input_tokens: z.int().positive(),
  output_tokens: z.int().positive(),
  cache_creation_input_tokens: NONE,
  cache_read_input_tokens: NONE,
  server_tool_use: z.object({ web_search_requests: z.int().min(0), web_fetch_requests: NONE }).nullish(),
  service_tier: z.literal('standard'),
  inference_geo: z.literal('global'),
  speed: z.literal('standard').nullish(),
});

/** The tokens in and out of a call, and its searches. */
interface Amounts {
  input: number;
  output: number;
  searches: number;
}

/** What amounts come to at a price, in whole millionths of a dollar rounded up. */
const atPrice = ({ input, output, searches }: Amounts, price: Price): number =>
  Math.ceil(input * price.inputPerMillion + output * price.outputPerMillion + (searches * price.perThousandSearches * MILLIONTHS) / SEARCHES_PRICED);

/** What a turn cost at the published price of the model that gave it, in whole millionths of a dollar rounded up, or null when that is not known. */
export function costOf(turn: Turn, prices: Prices): number | null {
  const price = priceOf(turn.model, prices);
  const count = countForm.safeParse(turn.usage).data;
  const searches = searchesOf(turn);
  if (price === null || count === undefined || searches === null) return null;
  return atPrice({ input: count.input_tokens, output: count.output_tokens, searches }, price);
}

/** The tokens that the results of one search are taken to put into a call. No setting bounds them. */
const SEARCH_ROOM = 25_000;

/** The tokens that a request whose text is not known is taken to have. */
const REQUEST_ROOM = 100_000;

/** The same amounts with the room of each search beside the tokens in. */
const withRoom = ({ input, output, searches }: Amounts): Amounts => ({ input: input + searches * SEARCH_ROOM, output, searches });

/**
 * What stands for the cost of a request until that is known, in whole millionths of a dollar: every token out, every
 * search with its room, and a token for each byte of its text, which is more than it has.
 */
export const reserveOf = ({ max_tokens: output, tools }: ModelRequest, text: string, price: Price): number =>
  atPrice(withRoom({ input: Buffer.byteLength(text), output, searches: tools?.[0]?.max_uses ?? 0 }), price);

/** The most that a call of any of these entrants is taken to have cost where nothing of it can be read. */
export const mostOfAny = (models: readonly ModelEntrant[], prices: Prices): number =>
  Math.max(
    0,
    ...models.flatMap(({ model, mostOutput: output, search: { most: searches } }) => {
      const price = priceOf(model, prices);
      return price === null ? [] : [atPrice(withRoom({ input: REQUEST_ROOM, output, searches }), price)];
    }),
  );

const searchedForm = z.object({ server_tool_use: z.object({ web_search_requests: z.int().min(0) }) });

/** How many searches the provider counted in a turn: none where it names none and none came, and null when that is not known. */
export function searchesOf({ usage, searches }: Turn): number | null {
  if ((usage?.['server_tool_use'] ?? null) !== null) return searchedForm.safeParse(usage).data?.server_tool_use.web_search_requests ?? null;
  return usage !== null && searches.length === 0 ? 0 : null;
}

/** The published price of a model, or null when the file has none. */
export const priceOf = (model: string | null, prices: Prices): Price | null => (model !== null && Object.hasOwn(prices, model) ? (prices[model] ?? null) : null);

/** The costs of an ask's tries as one, or null when one of them is not known. */
export const sumOf = (costs: readonly (number | null)[]): number | null =>
  costs.reduce((sum, cost) => (sum === null || cost === null ? null : sum + cost), 0);

/** Millionths of a dollar as dollars. */
export const dollarsOf = (millionths: number): number => millionths / MILLIONTHS;

/** Dollars as whole millionths of a dollar. */
export const millionthsOf = (dollars: number): number => Math.round(dollars * MILLIONTHS);
