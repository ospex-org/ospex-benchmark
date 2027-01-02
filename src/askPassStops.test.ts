import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PISTONS, SEARCH } from './testFixtures/askBench.js';
import { LAB, PassScene } from './testFixtures/askPassScene.js';
import { stoppedAt } from './testFixtures/stoppedAt.js';

test('a stop at any step of a pass leaves a market that gets its entry from the passes after it, with two calls at most', async () => {
  let isStopped = true;
  for (let step = 1; isStopped; step += 1) {
    await PassScene.use(async (pass) => {
      pass.entrants = { [LAB]: [SEARCH] };
      pass.lists(PISTONS);
      pass.scene.only(PISTONS, 'total');
      isStopped = await stoppedAt(step, () => pass.minutes(1));
      pass.stops();
      await pass.minutes(2);
      assert.deepEqual(pass.entries(), [`${SEARCH}.${PISTONS}.total`], `stopped at step ${step}`);
    });
  }
});
