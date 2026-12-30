import type { AskedMarket } from './gameInput.js';
import { answerSchema } from './modelAnswer.js';
import type { ModelEntrant } from './modelEntrants.js';
import type { PromptFile } from './promptFile.js';
import type { BoardBlock } from './publicBoard.js';

/** One ask: a game, the market of it that one entrant's model is asked, and what it is sent. */
export interface Ask {
  entrant: ModelEntrant;
  /** The address that its entries stand under, or null for an ask that makes none. */
  author: string | null;
  game: string;
  league: string;
  /** The two teams, as the board names them. */
  away: string;
  home: string;
  /** The start of the game, in milliseconds. */
  start: number;
  block: BoardBlock;
  /** The one market that is asked. */
  asked: readonly [AskedMarket];
  prompt: PromptFile;
  input: string;
  /** The time of the ask, in milliseconds. */
  at: number;
  /** Whether its answer is a trial, which can make no bet. */
  trial: boolean;
}

/** The provider's search tool, in the form that gives every query and every result in the answer's body. */
const SEARCH_TOOL = { type: 'web_search_20250305', name: 'web_search' } as const;

const textOf = (text: string) => ({ type: 'text', text }) as const;

/** The body of the first request: the prompt, then the input, and the form of the answer as a JSON schema. */
export const requestOf = ({ entrant, league, asked, prompt, input }: Ask) => ({
  model: entrant.model,
  max_tokens: entrant.mostOutput,
  stream: true,
  ...(entrant.search.on ? { tools: [{ ...SEARCH_TOOL, max_uses: entrant.search.most }] } : {}),
  output_config: {
    effort: entrant.effort,
    format: { type: 'json_schema', schema: answerSchema(league, asked.map(({ market }) => market)) },
  },
  messages: [{ role: 'user', content: [textOf(prompt.text), textOf(input)] }],
});

/** The body of a request, as it goes out in JSON. */
export type ModelRequest = ReturnType<typeof requestOf>;

/** The body of the request that follows an answer with faults: the first one, that answer and each fault, and no search. */
export function correctionOf({ tools: _, ...first }: ModelRequest, answer: string, faults: readonly string[]): ModelRequest {
  const words = [
    'Your answer was not used. What is wrong with it:',
    ...faults.map((fault) => `- ${fault}`),
    'Send the whole answer again as one JSON object, with this put right and the rest as it was. You cannot search now.',
  ].join('\n');
  return { ...first, messages: [...first.messages, { role: 'assistant', content: [textOf(answer)] }, { role: 'user', content: [textOf(words)] }] };
}
