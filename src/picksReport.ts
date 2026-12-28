import { decisionOf, pickPath, type PickFile, type PickName, type PickStatus } from './pickFile.js';
import type { SideName } from './publicBoard.js';
import { accountLabel, parsedJson, shortfallOf, STAKE, takeStateFolder, type TakeEnding } from './takeRun.js';
import type { MarketKey } from './types.js';

/**
 * What a pass did with one pick. `before` is its status as the run found it, and `isNew` says that the reason is
 * another than the last one kept. `standing` is the entrant's pick on the game's other side market, which stops
 * this one. A `file` of null is one that cannot be read or, beside a pick that is standing, one that is not there.
 */
export type PickReport = { pick: PickName } & (
  | { done: 'ran take'; before: PickStatus; file: PickFile; ending: TakeEnding }
  | { done: 'no bet'; reason: string; isNew: boolean }
  | { done: 'final already'; file: PickFile }
  | { done: 'for a person'; file: PickFile | null; standing?: PickName }
);

const TICKS_PER_POINT = 10;
const LINE_DECIMALS = 1;
const FILE_UNREADABLE = 'its file cannot be read';

const SHORT_OF: ReadonlyMap<string, string> = new Map([
  ['balance', 'USDC for the stake'],
  ['allowance', "the approval of USDC to the positions contract"],
  ['relay', 'the registration of the relay'],
]);

/** The one line of JSON that stdout gets for a pick. */
export function jsonLine(report: PickReport): string {
  const { pick, done } = report;
  const file = 'file' in report ? report.file : null;
  const asked = file?.asked.at(-1);
  const ending = done === 'ran take' ? report.ending : null;
  return JSON.stringify({
    pick: decisionOf(pick),
    ...pick,
    done,
    reason: reasonOf(report),
    status: file?.status ?? null,
    asked: asked === undefined ? null : { side: asked.side, lineTicks: asked.lineTicks, stake: STAKE },
    exitCode: ending?.exitCode ?? null,
    result: ending === null ? null : parsedJson(ending.line),
  });
}

/** The plain lines that stderr gets for a pick: what happened and, where a person has to act, what to do. */
export function plainLines(report: PickReport, home: string, picks: string): string[] {
  const name = decisionOf(report.pick);
  if (report.done === 'no bet') return [`${name}: no bet: ${report.reason}.`];
  if (report.done === 'final already') return [`${name}: final already. Not run.`];
  if (report.done === 'for a person') {
    const { pick, file, standing } = report;
    return [`${name}: ${standing === undefined ? personWords(pick, file, home, picks) : standingWords(standing, picks)}`];
  }
  const lines = [`${name}: ${endingWords(report, home, picks)}`];
  const shortfall = shortfallOf(report.ending);
  if (shortfall !== null) {
    const what = shortfall.short.map((part) => SHORT_OF.get(part) ?? part).join(', and of ');
    lines.push(`${name}: the account ${accountLabel(report.pick.entrant)} (${shortfall.account ?? 'address not known'}) is short of ${what}.`);
  }
  return lines;
}

/** Whether the pass gave the pick another status, or another reason for no bet, than it had. */
export function hasChanged(report: PickReport): boolean {
  if (report.done === 'ran take') return report.file.status !== report.before;
  return report.done === 'no bet' && report.isNew;
}

/** Why the pass could not place the pick, or null. A market with no bet or no quote is no failure. */
export function failureOf(report: PickReport): string | null {
  if (report.done === 'ran take') return report.ending.problem ?? report.ending.refusal;
  return report.done === 'for a person' ? reasonOf(report) : null;
}

function reasonOf(report: PickReport): string | null {
  if (report.done === 'no bet') return report.reason;
  if (report.done === 'ran take') return report.ending.problem;
  if (report.done === 'final already') return null;
  if (report.standing !== undefined) return `${decisionOf(report.standing)} stands in the game's other side market`;
  return report.file === null ? FILE_UNREADABLE : lastRefusal(report.file);
}

const lastRefusal = (file: PickFile): string | null => file.asked.at(-1)?.endings.at(-1)?.refusal ?? null;

function endingWords({ pick, file, ending }: Extract<PickReport, { done: 'ran take' }>, home: string, picks: string): string {
  if (file.status === 'for a person') return personWords(pick, file, home, picks);
  if (file.status === 'final') {
    return ending.state === 'filled' ? 'filled. It is final.' : 'the game has started, and there is no bet. It is final.';
  }
  const refusal = ending.refusal === null ? '' : ` (${ending.refusal})`;
  const what = ending.problem === null ? `${ending.state}${refusal}` : `the answer of take cannot be used: ${ending.problem}`;
  if (file.status === 'free') return `${what}. The next pass decides it again.`;
  const asked = file.asked.at(-1);
  const bet = asked === undefined ? '' : ` at ${betWords(pick.market, asked.side, asked.lineTicks)}`;
  return `${what}. It stays${bet}, and the next pass asks the same.`;
}

function personWords(pick: PickName, file: PickFile | null, home: string, picks: string): string {
  const path = pickPath(picks, pick);
  if (file === null) return `for a person: ${path} cannot be read, and it may hold a bet. Restore it. Not run, and not decided.`;
  if (lastRefusal(file) === 'ARGUMENTS') {
    return 'for a person: take could not read what it was asked. Check that OSPEX_TAKE_MAIN is a build that this program knows. Not run again.';
  }
  const folder = takeStateFolder(home, pick.entrant);
  return `for a person: take holds this name with another account, side, line or stake. Compare ${folder} with ${path}. Not run again.`;
}

const standingWords = (standing: PickName, picks: string): string =>
  `for a person: ${pickPath(picks, standing)} stands, and an entrant has one side market in a game for good. Check which league the game is in. Not run, and not decided.`;

function betWords(market: MarketKey, side: SideName, lineTicks: number): string {
  if (market === 'moneyline') return side;
  if (market === 'total') return `${side} ${points(lineTicks)}`;
  const handicap = side === 'home' ? lineTicks : -lineTicks;
  return `${side} ${handicap > 0 ? '+' : ''}${points(handicap)}`;
}

const points = (ticks: number): string => (ticks / TICKS_PER_POINT).toFixed(LINE_DECIMALS);
