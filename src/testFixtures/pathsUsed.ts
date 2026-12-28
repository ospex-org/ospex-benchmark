import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { sep } from 'node:path';

/** The paths under a folder that this process hands to a synchronous call on files while something runs. */
export async function pathsUsed(folder: string, run: () => Promise<unknown>): Promise<string[]> {
  const used = new Set<string>();
  const real = Object.entries(fs).flatMap(([name, value]): [string, Function][] =>
    name.endsWith('Sync') && typeof value === 'function' ? [[name, value]] : [],
  );
  for (const [name, call] of real) {
    Object.assign(fs, {
      [name]: (...args: unknown[]): unknown => {
        if (String(args[0]).startsWith(folder)) used.add(String(args[0]).slice(folder.length + 1).split(sep).join('/'));
        return Reflect.apply(call, fs, args);
      },
    });
  }
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    Object.assign(fs, Object.fromEntries(real));
    syncBuiltinESMExports();
  }
  return [...used].filter((path) => path !== '').sort();
}
