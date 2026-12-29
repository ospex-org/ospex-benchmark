import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from './canonical.js';
import { NotAsked } from './gameInput.js';
import { utf8Text } from './utf8Text.js';

/** The name of a prompt file ends in its version: `v1`, or `draft-1` for a draft. */
const NAME = /^[a-z]+-(v[1-9][0-9]*|draft-[1-9][0-9]*)\.txt$/;
const SCORED = /^v/;

/** A prompt as it is sent. `sha256` is of the file's bytes, and `text` is those bytes and nothing else. */
export interface PromptFile {
  file: string;
  version: string;
  isDraft: boolean;
  sha256: string;
  text: string;
}

/** @throws {NotAsked} for a name with no version, and for a file that is not UTF-8. */
export function readPrompt(folder: string, file: string): PromptFile {
  const version = NAME.exec(file)?.[1];
  if (version === undefined) throw new NotAsked(`The name of the prompt ${file} does not end in a version.`);
  const bytes = readFileSync(join(folder, file));
  const text = utf8Text(bytes);
  if (text === null) throw new NotAsked(`The prompt ${file} is not UTF-8.`);
  return { file, version, isDraft: !SCORED.test(version), sha256: sha256Hex(text), text };
}
