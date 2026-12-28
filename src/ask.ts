import type { AskedMarket } from './gameInput.js';
import { answerSchema } from './modelAnswer.js';
import type { ModelEntrant } from './modelEntrants.js';
import type { PromptFile } from './promptFile.js';
import type { BoardBlock } from './publicBoard.js';

/** One ask: a game, the markets of it that one entrant's model is asked, and what it is sent. */
export interface Ask {
  entrant: ModelEntrant;
  game: string;
  league: string;
  block: BoardBlock;
  asked: readonly AskedMarket[];
  prompt: PromptFile;
  input: string;
  /** The time of the ask, in milliseconds. */
  at: number;
  /** Whether its answer is a trial, which can make no bet. */
  trial: boolean;
}

/** What a model is sent: the prompt, then the input, and the form of the answer as a JSON schema. */
export interface ModelRequest {
  model: string;
  search: ModelEntrant['search'];
  prompt: string;
  input: string;
  schema: ReturnType<typeof answerSchema>;
}

/** Sends a request to a model, and gives the body of its answer as it came. */
export type Send = (request: ModelRequest) => Promise<string>;

export const requestOf = ({ entrant, league, asked, prompt, input }: Ask): ModelRequest => ({
  model: entrant.model,
  search: entrant.search,
  prompt: prompt.text,
  input,
  schema: answerSchema(league, asked.map(({ market }) => market)),
});
