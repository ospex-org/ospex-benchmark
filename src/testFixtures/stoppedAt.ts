import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

/** The file operations that write, by the names that `node:fs` gives them. */
export const WRITING = ['mkdirSync', 'openSync', 'writeFileSync', 'fsyncSync', 'closeSync', 'linkSync', 'renameSync', 'rmSync', 'unlinkSync'] as const;

/**
 * Runs something that is stopped at the file operation of a number, counted from 1: that one and all after it fail,
 * and a write first writes half. What it left open is then closed, as the end of a process closes it.
 */
export async function stoppedAt(number: number, run: () => Promise<unknown>): Promise<boolean> {
  const real = Object.fromEntries(WRITING.map((name) => [name, fs[name]])) as Record<string, Function>;
  const leftOpen = new Set<unknown>();
  let count = 0;
  for (const [name, call] of Object.entries(real)) {
    Object.assign(fs, {
      [name]: (...args: unknown[]): unknown => {
        count += 1;
        if (count < number) {
          const result: unknown = Reflect.apply(call, fs, args);
          if (name === 'openSync') leftOpen.add(result);
          if (name === 'closeSync') leftOpen.delete(args[0]);
          return result;
        }
        if (count === number && name === 'writeFileSync') Reflect.apply(call, fs, [args[0], String(args[1]).slice(0, 50)]);
        throw new Error('stopped here');
      },
    });
  }
  syncBuiltinESMExports();
  try {
    await run().catch(() => undefined);
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
    for (const file of leftOpen) fs.closeSync(Number(file));
  }
  return count >= number;
}
