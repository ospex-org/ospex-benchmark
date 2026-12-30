import type { Said } from './entryCheck.js';
import type { Standing } from './entryNotes.js';

/** The reason of an entry that holds a secret. */
export const HOLDS_SECRET = 'ENTRY_HOLDS_SECRET';

/**
 * What a reason for which an entry was not signed is about. Every other entry that shares that thing would get the same
 * reason from a run of its own. What is about an entry's bytes stays so.
 */
const ABOUT = {
  SETTINGS: 'all',
  NO_RECORDER: 'all',
  WRONG_CHAIN: 'all',
  SIGN_NOT_STARTED: 'all',
  UNKNOWN_FORMAT: 'format',
  NO_WRITTEN_START: 'game',
  ARGUMENTS: 'account',
  PASSWORD_FILE: 'account',
  WRONG_PASSWORD: 'account',
  KEYSTORE: 'account',
  NOT_ITS_AUTHOR: 'address',
  ENTRY_SIZE: 'bytes',
  ENTRY_TEXT: 'bytes',
  ENTRY_FORM: 'bytes',
  [HOLDS_SECRET]: 'bytes',
} as const;
type About = (typeof ABOUT)[keyof typeof ABOUT];

/** What entries can share, in the order in which `sign-entry` comes to it. */
const SHARED = ['all', 'format', 'game', 'account', 'address'] as const satisfies readonly About[];
type Shared = (typeof SHARED)[number];

const aboutOf = (reason: string): About | null => (Object.hasOwn(ABOUT, reason) ? ABOUT[reason as keyof typeof ABOUT] : null);

/** Whether a reason is about the entry's own bytes: `sign-entry` is asked once for those. */
export const isOfItsBytes = (reason: string): boolean => aboutOf(reason) === 'bytes';

/** Whether a reason may be gone in the next pass, and may be one entry's alone: that the node was silent, or anything that is not known here. */
export const mayPass = (reason: string): boolean => aboutOf(reason) === null;

/** An entry as far as others can share a reason with it. */
export interface Signer {
  entrant: string;
  said: Said;
}

const keyOf = (about: Shared, { entrant, said }: Signer): string => {
  const names = { all: [], format: [said.format], game: [said.game.id], account: [entrant], address: [entrant, said.author] };
  return JSON.stringify([about, ...names[about]]);
};

/** What one pass learned of why entries are not signed, so that what several of them share is asked once. */
export class FoundReasons {
  readonly #shared = new Map<string, Standing>();
  /** The entrants of whom an entry was not signed for a reason that may pass. */
  readonly #failed = new Set<string>();

  /** Notes how an entry stands that a run of `sign-entry` did not get signed. */
  add(entry: Signer, standing: Standing): void {
    const about = standing.reason === null ? null : aboutOf(standing.reason);
    if (about === null) this.#failed.add(entry.entrant);
    else if (about !== 'bytes') this.#shared.set(keyOf(about, entry), standing);
  }

  /**
   * How an entry stands without a run of its own, or null where it needs one. `before` is how it stood after an earlier
   * pass that did not get it signed, or null: such an entry waits while its entrant's account fails for what may pass.
   */
  for(entry: Signer, before: Standing | null): Standing | null {
    const shared = SHARED.map((about) => this.#shared.get(keyOf(about, entry))).find((standing) => standing !== undefined);
    return shared ?? (this.#failed.has(entry.entrant) ? before : null);
  }
}
