import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAsk, type AskWorld } from '../askMain.js';
import { MODELS } from '../modelEntrants.js';
import { CAPTURED_AT_MS, type Bench } from './picksBench.js';

export const SEARCH = 'claude-opus-5-6-search';
export const PLAIN = 'claude-opus-5-6-plain';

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
