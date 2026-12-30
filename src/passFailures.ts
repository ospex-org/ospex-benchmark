import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { replaceFile } from './durableFile.js';
import { parsedJson } from './parsedJson.js';

const FAILURES_FILE = 'pass.failures';
const INDENT = 2;

/**
 * What fails in a pass over every game, one line for each thing, beside what failed in the pass before it. So
 * a failure that lasts is new once, and one that comes back is new again.
 */
export class PassFailures {
  readonly #path: string;
  readonly #before: ReadonlySet<string>;
  readonly #now = new Set<string>();

  constructor(folder: string) {
    this.#path = join(folder, FAILURES_FILE);
    this.#before = new Set(keptIn(this.#path));
  }

  /** Notes a failure, and says whether it is new. */
  note(line: string): boolean {
    const isNew = !this.#before.has(line) && !this.#now.has(line);
    this.#now.add(line);
    return isNew;
  }

  /** Keeps what failed for the next pass. It writes nothing when that is what the pass before kept. */
  keep(): void {
    if (this.#now.size === this.#before.size && [...this.#now].every((line) => this.#before.has(line))) return;
    replaceFile(this.#path, `${JSON.stringify([...this.#now], null, INDENT)}\n`);
  }
}

/** The lines in the file. One that is not there or cannot be read holds none: every failure is then new. */
function keptIn(path: string): string[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  const read = z.array(z.string()).safeParse(parsedJson(text));
  return read.success ? read.data : [];
}
