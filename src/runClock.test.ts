import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { test } from 'node:test';
import { runClock, timeUp } from './runClock.js';
import { CAPTURED_AT_MS, HOUR, MINUTE, SECOND } from './testFixtures/picksBench.js';

const linuxOnly = { skip: process.platform === 'linux' ? false : 'this system has no /proc/uptime' };

test('never a while that the machine was asleep left out of the time in a run, also where its clock is set back meanwhile', (t) => {
  let up = HOUR;
  let now = CAPTURED_AT_MS;
  t.mock.method(os, 'uptime', () => up / SECOND);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const { clock } = runClock({ clock: () => now, count: timeUp });
  const asleep = 4 * MINUTE;
  up += asleep;
  now -= HOUR;
  assert.equal(clock() - CAPTURED_AT_MS, asleep);
});

test("the count of a run is the system's own time since its start, in whole milliseconds", linuxOnly, () => {
  const systemHas = (): number => Math.round(Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0]) * SECOND);
  const before = systemHas();
  const counted = timeUp();
  const after = systemHas();
  assert.ok(Number.isInteger(counted) && before <= counted && counted <= after, `${before} ${counted} ${after}`);
});
