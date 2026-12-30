import { join } from 'node:path';
import { z } from 'zod';
import { accountLabel, runByHand, type ByHandSetup } from './byHandRun.js';
import { parsedJson } from './parsedJson.js';
import type { SideName } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The stake of every pick, in USDC. */
export const STAKE = '0.01';
/** How long one run may take: `take` gives itself 15 minutes, and the rest is a margin. */
export const RUN_LIMIT_MS = 20 * 60_000;

/** The settings that `take` gets as they are. */
export const HANDED_ON = ['POLYGON_RPC_URL', 'OSPEX_COURIER_URL'] as const;

const EXIT_CODE_OF_STATE = {
  filled: 0,
  refused: 1,
  'not filled': 1,
  'no quote': 1,
  started: 1,
  'not known': 2,
} as const;
type TakeState = keyof typeof EXIT_CODE_OF_STATE;
const TAKE_STATES = Object.keys(EXIT_CODE_OF_STATE) as [TakeState, ...TakeState[]];
const stateSchema = z.enum(TAKE_STATES);

const resultSchema = z.object({
  state: stateSchema,
  refusal: z.string().nullable(),
  short: z.array(z.string()),
  decision: z.string().nullable(),
  account: z.string().nullable(),
  order: z.object({ hash: z.string() }).nullable(),
});

/** How one run of `take` ended. `problem` says why its answer cannot be used, and is null for one that can. */
export const takeEndingSchema = z.object({
  problem: z.string().nullable(),
  state: stateSchema.nullable(),
  refusal: z.string().nullable(),
  orderHash: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  line: z.string(),
});
export type TakeEnding = z.infer<typeof takeEndingSchema>;

/** One bet to ask for: whose, on what, and by what name. */
export interface TakeAsk {
  entrant: string;
  game: string;
  market: MarketKey;
  side: SideName;
  lineTicks: number;
  decision: string;
}

/** The folder in which `take` keeps what it knows of an entrant's bets. Only `take` writes there. */
export const takeStateFolder = (home: string, entrant: string): string => join(home, `take-${accountLabel(entrant)}`);

/**
 * Runs `take` once for one bet, and waits for its end or for the limit, at which it is stopped. Each line
 * that it writes to stderr goes to `say` as it comes.
 */
export async function runTake(setup: ByHandSetup, ask: TakeAsk, say: (line: string) => void): Promise<TakeEnding> {
  const { problem, exitCode, line } = await runByHand(
    setup,
    {
      command: 'take',
      label: accountLabel(ask.entrant),
      args: takeArguments(ask),
      passwordSetting: 'OSPEX_TAKE_PASSWORD_FILE',
      settings: { OSPEX_TAKE_STATE: takeStateFolder(setup.home, ask.entrant) },
      handedOn: HANDED_ON,
    },
    say,
  );
  return problem === null ? readEnding(ask.decision, exitCode, line) : unusable(problem, exitCode, line);
}

function takeArguments(ask: TakeAsk): string[] {
  return [
    '--game',
    ask.game,
    '--market',
    ask.market,
    '--side',
    ask.side,
    ...(ask.market === 'moneyline' ? [] : ['--line-ticks', String(ask.lineTicks)]),
    '--stake',
    STAKE,
    '--decision',
    ask.decision,
  ];
}

function unusable(problem: string, exitCode: number | null, line: string): TakeEnding {
  return { problem, state: null, refusal: null, orderHash: null, exitCode, line };
}

function readEnding(decision: string, exitCode: number | null, line: string): TakeEnding {
  const read = resultSchema.safeParse(parsedJson(line));
  if (!read.success) return unusable('its line cannot be read', exitCode, line);
  const { state, refusal, order, decision: named } = read.data;
  const problem =
    named !== null && named !== decision
      ? 'its line names another decision'
      : exitCode !== EXIT_CODE_OF_STATE[state]
        ? 'its exit code does not fit its state'
        : null;
  return { problem, state, refusal, orderHash: order?.hash ?? null, exitCode, line };
}

/** What the account lacks, by the names that `take` gives, or null when it lacks nothing that is known. */
export function shortfallOf(ending: TakeEnding): { account: string | null; short: string[] } | null {
  const read = resultSchema.safeParse(parsedJson(ending.line));
  return ending.problem === null && read.success && read.data.short.length > 0 ? read.data : null;
}
