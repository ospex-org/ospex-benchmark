import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAsk, type AskWorld } from '../askMain.js';
import { PROVIDER_KEY_VARS } from '../config.js';
import { MODELS } from '../modelEntrants.js';
import { CAPTURED_AT_MS, type Bench } from './picksBench.js';

export const SEARCH = 'claude-opus-5-6-search';
export const PLAIN = 'claude-opus-5-6-plain';

const KEY_MARK = 'a-made-up-key';

/** A made-up value for each variable that holds a provider's key. */
export const KEYS = Object.fromEntries(PROVIDER_KEY_VARS.map((name) => [name, `${KEY_MARK}-${name}`]));

/** What stands in the place of a secret, and of a whole text that holds one under escapes. */
export const STRUCK_OUT = '[REDACTED]';

/** A text that says each of those values, and the same text when each is struck out. */
export const EVERY_KEY = Object.values(KEYS).join(' ');
export const EACH_STRUCK_OUT = PROVIDER_KEY_VARS.map(() => STRUCK_OUT).join(' ');

/** Each character of a text as a JSON escape. */
export const escaped = (text: string): string => [...text].map((letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');

/** What a text that holds a part of one of those values matches. */
export const PART_OF_A_KEY = new RegExp([KEY_MARK, ...PROVIDER_KEY_VARS].join('|'));

/** The folder of the prompts of this repo. */
export const PROMPTS = fileURLToPath(new URL('../../prompts/', import.meta.url));

/** How one ask ended, and what it wrote. */
export interface AskEnd {
  code: number;
  out: string[];
  err: string[];
}

/** One ask in this process, on a bench's board. It calls no model unless `over` gives a stand-in for one. */
export function ask(bench: Bench, argv: string[], over: Partial<AskWorld> = {}): Promise<AskEnd> {
  const out: string[] = [];
  const err: string[] = [];
  const world: AskWorld = {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    clock: () => CAPTURED_AT_MS,
    models: MODELS,
    prompts: PROMPTS,
    send: null,
    ...over,
  };
  return bench.within(async () => ({ code: await runAsk(argv, world), out, err }));
}

/** The models' entrants as they would be with a prompt that is no draft, and a folder that holds it. */
export function scored(bench: Bench): Pick<AskWorld, 'models' | 'prompts'> {
  const prompts = join(bench.root, 'prompts');
  mkdirSync(prompts, { recursive: true });
  writeFileSync(join(prompts, 'full-v1.txt'), '  A made-up prompt.\r\n\n');
  return { prompts, models: MODELS.map((model) => ({ ...model, prompt: 'full-v1.txt' })) };
}
