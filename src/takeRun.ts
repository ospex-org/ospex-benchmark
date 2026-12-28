import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { redactSecrets } from './config.js';
import type { SideName } from './publicBoard.js';
import type { MarketKey } from './types.js';

/** The stake of every pick, in USDC. */
export const STAKE = '0.01';
/** How long one run may take: `take` gives itself 15 minutes, and the rest is a margin. */
export const RUN_LIMIT_MS = 20 * 60_000;

/** The settings that `take` gets as they are. */
export const HANDED_ON = ['POLYGON_RPC_URL', 'OSPEX_COURIER_URL'] as const;
const KEYSTORES_FOLDER = 'agents-keystores';
const PASSWORDS_FOLDER = 'secrets';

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

/** Where `take` is, where the accounts' folders are, and how long one run may last. */
export interface TakeSetup {
  main: string;
  home: string;
  limitMs: number;
}

/** One bet to ask for: whose, on what, and by what name. */
export interface TakeAsk {
  entrant: string;
  game: string;
  market: MarketKey;
  side: SideName;
  lineTicks: number;
  decision: string;
}

/** The label of an entrant's account: it names the keystore, the password file and the account's own folder. */
export const accountLabel = (entrant: string): string => `ospex-${entrant}`;

/** The folder in which `take` keeps what it knows of an entrant's bets. Only `take` writes there. */
export const takeStateFolder = (home: string, entrant: string): string => join(home, `take-${accountLabel(entrant)}`);

/**
 * Runs `take` once for one bet, and waits for its end or for the limit, at which it is stopped. Each line
 * that it writes to stderr goes to `say` as it comes.
 */
export async function runTake(setup: TakeSetup, ask: TakeAsk, say: (line: string) => void): Promise<TakeEnding> {
  const child = spawn(process.execPath, [setup.main, ...takeArguments(setup.home, ask)], {
    env: takeEnvironment(setup.home, ask.entrant),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: setup.limitMs,
    killSignal: 'SIGKILL',
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk;
  });
  createInterface({ input: child.stderr }).on('line', say);
  const exit = await new Promise<number | null | 'not started'>((resolve) => {
    child.on('error', () => resolve('not started'));
    child.on('close', resolve);
  });
  const line = redactSecrets(output.trim());
  if (exit === 'not started') return unusable('it could not be started', null, line);
  if (child.killed) return unusable('it was stopped at the time limit', exit, line);
  return readEnding(ask.decision, exit, line);
}

function takeArguments(home: string, ask: TakeAsk): string[] {
  return [
    'take',
    accountLabel(ask.entrant),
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
    '--keystores',
    join(home, KEYSTORES_FOLDER),
  ];
}

function takeEnvironment(home: string, entrant: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    OSPEX_TAKE_PASSWORD_FILE: join(home, PASSWORDS_FOLDER, `${accountLabel(entrant)}.password`),
    OSPEX_TAKE_STATE: takeStateFolder(home, entrant),
  };
  for (const name of HANDED_ON) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  return environment;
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

/** The value in a text of JSON, or null for a text that is not JSON. */
export function parsedJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
