/** The kinds of error that a step after a call is known to throw, each with the word that is said and kept for it. */
const KINDS = [
  { Kind: TypeError, word: 'TypeError' },
  { Kind: RangeError, word: 'RangeError' },
] as const;

/** The word for anything else that is thrown. */
const OTHER = 'unknown';

/** What a step gives, or what `instead` gives for the kind of what the step threw. */
export function orInstead<Given>(step: () => Given, instead: (kind: string) => Given): Given {
  try {
    return step();
  } catch (error) {
    return instead(kindOf(error));
  }
}

/** The kind of what was thrown, in a word of this file. Nothing is read from it: its name and its message can hold a text that came from outside. */
export function kindOf(thrown: unknown): string {
  try {
    return KINDS.find(({ Kind }) => thrown instanceof Kind)?.word ?? OTHER;
  } catch {
    return OTHER;
  }
}
