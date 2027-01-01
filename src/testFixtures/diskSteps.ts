import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { WRITING } from './stoppedAt.js';

type Writing = (typeof WRITING)[number];

/** One file operation that writes: its name, the path that it is about, and the name that a link or a move gives. */
export interface DiskStep {
  name: Writing;
  path: string;
  to: string | null;
}

/**
 * Every file operation that writes while something runs, in order: the number of `stoppedAt` is a step's place, counted
 * from 1. `before` runs ahead of each one, and what it does itself is not told.
 */
export async function diskSteps(run: () => Promise<unknown>, before: (step: DiskStep) => void = () => undefined): Promise<DiskStep[]> {
  const real = WRITING.map((name): [Writing, Function] => [name, fs[name]]);
  const steps: DiskStep[] = [];
  const opened = new Map<unknown, string>();
  let isWithin = false;
  for (const [name, does] of real) {
    const told = (...args: unknown[]): unknown => {
      if (isWithin) return Reflect.apply(does, fs, args);
      const [target, to] = args;
      const step = { name, path: opened.get(target) ?? String(target), to: name === 'linkSync' || name === 'renameSync' ? String(to) : null };
      steps.push(step);
      isWithin = true;
      try {
        before(step);
        const result: unknown = Reflect.apply(does, fs, args);
        if (name === 'openSync') opened.set(result, String(target));
        return result;
      } finally {
        isWithin = false;
      }
    };
    Object.assign(fs, { [name]: told });
  }
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    Object.assign(fs, Object.fromEntries(real));
    syncBuiltinESMExports();
  }
  return steps;
}
