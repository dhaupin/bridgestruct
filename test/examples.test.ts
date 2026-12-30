import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDemo } from '../examples/two-bridges/demo.ts';

test('the two-bridge demo runs and the router applies the busy rule', async () => {
  const { transcript, received } = await runDemo();

  // A task waits for the turn, a short amendment goes into it, and the same
  // bridge delivers outright once the turn has ended.
  assert.deepEqual(
    received.map((item) => item.outcome),
    ['queued', 'injected', 'delivered'],
  );
  assert.deepEqual(
    received.map((item) => item.text),
    ['run the failing test suite', 'use --filter=api instead', 'and post the summary here'],
  );

  assert.equal(transcript.length, 6);
  assert.match(transcript[0] ?? '', /task, runner mid-turn.*queued for the end of the turn/);
  assert.match(transcript[1] ?? '', /amendment, runner mid-turn.*injected into the running turn/);
  assert.equal(transcript[2], 'runner finished its turn');
  assert.match(transcript[3] ?? '', /task, runner idle.*delivered/);
  // The empty slot refuses where the mistake is, and names the capability.
  assert.match(transcript[4] ?? '', /refused before any call.*"send" capability/);
  assert.match(transcript[5] ?? '', /runner received 3/);
});
