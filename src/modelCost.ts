import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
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

/** What a turn cost at the published price of the model that gave it, in whole millionths of a dollar rounded up, or null when that is not known. */
export function costOf(turn: Turn, prices: Prices): number | null {
  const price = priceOf(turn.model, prices);
  const count = countForm.safeParse(turn.usage).data;
  const searched = searchesOf(turn);
  if (price === null || count === undefined || searched === null) return null;
  const tokens = count.input_tokens * price.inputPerMillion + count.output_tokens * price.outputPerMillion;
  return Math.ceil(tokens + (searched * price.perThousandSearches * MILLIONTHS) / SEARCHES_PRICED);
}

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
