import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { agentsHome, HOME_NOT_THERE } from './agentsHome.js';
import { canonicalize } from './canonical.js';
import { describeErrorWithStack, redactSecretsInJson } from './config.js';
import { printError, printLine } from './console.js';
import { ENTRANTS_FILE, isPerson, readEntrants, rowsAt, type EntrantRow } from './entrants.js';
import { entryName, entryText, hasEntry, keepEntry, NotWritten, type ReadMarket } from './entry.js';
import { MOST_UNITS, PERSON_PICK, WORDS_LENGTH } from './entryForm.js';
import { choicesOf, entryWords, KEEP, listWords, movedWords, noNumberWords, type Choice, type Chosen } from './entryScreen.js';
import { hiddenIn } from './hiddenCharacters.js';
import { marketNumber } from './marketNumber.js';
import { GAME_ID } from './pickName.js';
import { plannedGame, readListed, type PlannedGame } from './plannedGame.js';
import { marketSchema, type BoardGame } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** What the command gets from outside: the screen, the lines that are typed, the time now, and the file of the list of entrants. */
export interface EntryWorld {
  say: (line: string) => void;
  /** Puts a question, and gives the line that is typed, or null at the end of what is typed. */
  ask: (question: string) => Promise<string | null>;
  clock: () => number;
  entrants: string;
}

const USAGE = 'usage: yarn -s write-entry --game <id>.';
const NOTHING_WRITTEN = 'Nothing was written.';
const DONE = 0;
const NOT_DONE = 1;

/** One read of the board for the game, and the person whose row counts at its block. */
interface Seen {
  game: BoardGame;
  planned: PlannedGame;
  person: EntrantRow;
}

/** One read of the market that was picked, and the entry's text by that read. */
interface Drafted {
  person: EntrantRow;
  read: ReadMarket;
  text: string;
}

/**
 * Asks a person for one pick, shows the exact text of its entry, and writes it when the person says so. The entry holds
 * a read of the board from after that word, and is written only while that read has the number of the last screen. Its
 * exit code is 0 when the entry was written.
 */
export async function runWriteEntry(argv: readonly string[], world: EntryWorld): Promise<number> {
  try {
    await writeOne(readArgument(argv), world);
    return DONE;
  } catch (error) {
    if (!(error instanceof NotWritten)) throw error;
    world.say(`${error.message} ${NOTHING_WRITTEN}`);
    return NOT_DONE;
  }
}

async function writeOne(gameId: string, world: EntryWorld): Promise<void> {
  const home = agentsHome();
  if (home === null) throw new NotWritten(HOME_NOT_THERE);
  const rows = readEntrants(world.entrants);
  if (typeof rows === 'string') throw new NotWritten(rows);

  const seen = await seeBoard(gameId, rows, world);
  const { market, side, number } = await choose(seen, world);
  const pick = { entrant: seen.person.entrant, game: gameId, market };
  const standing = `You have an entry for the ${market} of this game already, which stays.`;
  if (hasEntry(home, pick)) throw new NotWritten(standing);
  const chosen: Chosen = {
    side,
    units: await askNumber(world, `Units, 1 to ${MOST_UNITS}: `, MOST_UNITS),
    words: await askWords(world),
  };

  const draft = async (): Promise<Drafted> => {
    const now = await seeBoard(gameId, rows, world);
    if (now.person.entrant !== pick.entrant) throw new NotWritten(`The row of ${pick.entrant} in the list of entrants does not count any more.`);
    return draftOf(now, market, chosen);
  };
  let before: ReadMarket = { planned: seen.planned, market, number };
  let shown = await draft();
  for (;;) {
    for (const line of [...movedWords(before, shown.read), ...entryWords(shown.read, chosen, shown.text)]) world.say(line);
    if ((await askLine(world, `Type "${KEEP}" to keep it. Anything else leaves nothing behind: `)) !== KEEP) throw new NotWritten('You did not keep it.');
    const last = await draft();
    if (numberOf(last) === numberOf(shown)) {
      if (!keepEntry(home, pick, last.text, last.read.planned.startsAt, world.clock)) throw new NotWritten(standing);
      for (const line of ['', `Written, as ${entryName(pick)}:`, last.text, '', 'This command sends nothing. The pass that sends entries signs it and sends it when it runs.']) world.say(line);
      return;
    }
    before = shown.read;
    shown = last;
  }
}

function readArgument(argv: readonly string[]): string {
  let game: string | undefined;
  try {
    ({ game } = parseArgs({ args: [...argv], options: { game: { type: 'string' } }, strict: true }).values);
  } catch {
    throw new NotWritten(USAGE);
  }
  if (game === undefined || !GAME_ID.test(game)) throw new NotWritten(USAGE);
  return game;
}

async function seeBoard(gameId: string, rows: readonly EntrantRow[], { clock }: EntryWorld): Promise<Seen> {
  const read = await readListed(gameId);
  if (typeof read === 'string') throw new NotWritten(read);
  const planned = plannedGame(read.game, read.block, clock());
  if (typeof planned === 'string') throw new NotWritten(planned);
  const [person, ...others] = rowsAt(rows, planned.block).filter(isPerson);
  if (person === undefined) throw new NotWritten('You are not in the list of entrants.');
  if (others.length > 0) throw new NotWritten(`The list of entrants has more than one person: ${[person, ...others].map(({ entrant }) => entrant).join(', ')}.`);
  return { game: read.game, planned, person };
}

/** Shows each market that has a number to pick at, says why another is left out, and asks for one side. */
async function choose({ game, planned }: Seen, world: EntryWorld): Promise<Choice> {
  const choices = marketSchema.options.flatMap((market) => {
    const number = marketNumber(game, market, planned.now);
    if (!('why' in number)) return choicesOf(market, number);
    world.say(`The ${market} is left out: ${noNumberWords(number)}`);
    return [];
  });
  if (choices.length === 0) throw new NotWritten(`No market of game ${planned.gameId} is left to pick.`);
  for (const line of listWords(planned, choices)) world.say(line);
  for (;;) {
    const choice = choices[(await askNumber(world, `Your pick, 1 to ${choices.length}: `, choices.length)) - 1];
    if (choice !== undefined) return choice;
  }
}

/** The entry of a pick by one read of the board. */
function draftOf({ game, planned, person }: Seen, market: MarketKey, chosen: Chosen): Drafted {
  const number = marketNumber(game, market, planned.now);
  if ('why' in number) throw new NotWritten(`The ${market} gets no entry now: ${noNumberWords(number)}`);
  const read = { planned, market, number };
  return { person, read, text: entryText(person.address, read, { format: PERSON_PICK, ...chosen }) };
}

/** All that an entry says beside the pick and the times of its read: two reads with the same have one number. */
const numberOf = ({ person: { address }, read: { planned: { away, home, league }, number: { lineTicks, sides } } }: Drafted): string =>
  canonicalize({ address, away, home, league, lineTicks, sides });

async function askLine(world: EntryWorld, question: string): Promise<string> {
  const line = await world.ask(question);
  if (line === null) throw new NotWritten('Nothing more was typed.');
  return line;
}

async function askNumber(world: EntryWorld, question: string, most: number): Promise<number> {
  for (;;) {
    const line = (await askLine(world, question)).trim();
    if (/^[0-9]+$/.test(line) && Number(line) >= 1 && Number(line) <= most) return Number(line);
  }
}

async function askWords(world: EntryWorld): Promise<string | null> {
  for (;;) {
    const words = await askLine(world, 'Your words, one line, or Enter for none: ');
    if (redactSecretsInJson(words) !== words) throw new NotWritten('Your words hold a key of this program.');
    const hidden = hiddenIn(words);
    const { length } = Array.from(words);
    if (hidden !== null) world.say(`They hold a character that cannot be seen: ${hidden.name}, at place ${hidden.place}. Type them again without it.`);
    else if (length > WORDS_LENGTH) world.say(`They have ${length} characters, and at most ${WORDS_LENGTH} fit. Type them again.`);
    else return words.trim() === '' ? null : words;
  }
}

/** Puts questions on a screen, and gives the lines that are typed one by one: also those that came before they were asked. */
export function typedLines(input: Readable, output: Writable): { ask: EntryWorld['ask']; close: () => void } {
  const lines = createInterface({ input, output });
  const typed = lines[Symbol.asyncIterator]();
  let isOpen = true;
  lines.once('close', () => (isOpen = false));
  return {
    ask: async (question) => {
      lines.setPrompt(question);
      if (isOpen) lines.prompt();
      else output.write(question);
      const { done, value } = await typed.next();
      return done === true ? null : value;
    },
    close: () => lines.close(),
  };
}

const say = (line: string): void => printLine(redactSecretsInJson(line));

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const { ask, close } = typedLines(process.stdin, process.stdout);
  runWriteEntry(process.argv.slice(2), { say, ask, clock: Date.now, entrants: ENTRANTS_FILE })
    .then(
      (code) => {
        process.exitCode = code;
      },
      (error: unknown) => {
        printError(describeErrorWithStack(error));
        process.exitCode = NOT_DONE;
      },
    )
    .finally(close);
}
