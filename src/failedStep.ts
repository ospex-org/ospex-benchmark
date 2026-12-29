const PLAIN_NAME = /^[A-Za-z]{1,64}$/;

/** What stands in the place of a name that is no plain word of letters. */
const UNNAMED = 'unnamed';

/** What a step gives, or what `instead` gives for the name of what the step threw. */
export function orInstead<Given>(step: () => Given, instead: (name: string) => Given): Given {
  try {
    return step();
  } catch (error) {
    return instead(nameOf(error));
  }
}

/** The name of what was thrown, to be said and kept. Its message is not: it can hold a text that came from outside. */
export function nameOf(thrown: unknown): string {
  try {
    const { name } = thrown as { name?: unknown };
    return typeof name === 'string' && PLAIN_NAME.test(name) ? name : UNNAMED;
  } catch {
    return UNNAMED;
  }
}
