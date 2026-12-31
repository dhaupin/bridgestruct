/**
 * `--dry-run` on the command line: the plan as JSON, the exit code its verdict
 * earns, and not one request to the service.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../src/srv/cli.ts';
import type { CliIO } from '../src/srv/cli.ts';
import { createMemoryCursorStore } from '../src/services/cursor-store.ts';
import { json, mockFetch } from './helpers.ts';
import type { Call } from './helpers.ts';

const KEY = 'oh-cli-dryrun-key-4c3b2a1d';
const CONV_ID = '880023951d16497a9b91d1dc39643d7b';

function home(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bridgestruct-dryrun-'));
}

function run(argv: string[], io: Partial<CliIO> & { fetch?: typeof fetch } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const homedir = home();
  const full: CliIO = {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    env: { BRIDGESTRUCT_OPENHANDS_KEY: KEY },
    homedir,
    platform: 'linux',
    warn: () => {},
    store: createMemoryCursorStore(),
    ...io,
  };
  return main(argv, full).then((code) => ({ code, out, err, homedir }));
}

/** The plan a `--dry-run` printed, parsed: the output must be one JSON object. */
function planOf(out: readonly string[]): Record<string, unknown> {
  return JSON.parse(out.join('\n')) as Record<string, unknown>;
}

function conversation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: CONV_ID,
    conversation_url: `https://app.all-hands.dev/api/v1/conversations/${CONV_ID}`,
    session_api_key: 'session-key-1a2b3c4d',
    execution_status: 'running',
    sandbox_status: 'running',
    title: 'Scale & Servers',
    ...overrides,
  };
}

const never = () => {
  throw new Error('a dry run made a request');
};

test('send --dry-run prints the plan as JSON, touches nothing, and exits 0', async () => {
  const { fetch, calls } = mockFetch(never);
  const { code, out } = await run(['openhands', 'send', CONV_ID, 'run the tests', '--dry-run'], { fetch });
  assert.equal(code, 0);
  assert.equal(calls.length, 0, 'a dry run made a request');
  const plan = planOf(out);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.action, 'send');
  assert.equal(plan.verdict, 'pass');
  assert.equal((plan.would as Record<string, unknown>).message, 'run the tests');
  assert.equal((plan.estimate as Record<string, unknown>).changes, true);
  assert.equal((plan.grant as Record<string, unknown>).source, 'env');
  assert.equal(typeof plan.idempotencyKey, 'string');
  const ids = (plan.checkpoints as { id: string; verdict: string }[]).map((checkpoint) => checkpoint.id);
  assert.deepEqual(ids, ['input', 'service', 'capability', 'grant', 'traveller', 'lease', 'lane', 'pool', 'budget']);
});

test('a plan with no key refuses in the library’s words and exits 3', async () => {
  const { fetch, calls } = mockFetch(never);
  const { code, out } = await run(['openhands', 'send', CONV_ID, 'hi', '--dry-run'], {
    fetch,
    env: {},
  });
  assert.equal(code, 3);
  assert.equal(calls.length, 0);
  const plan = planOf(out);
  assert.equal(plan.verdict, 'refuse');
  assert.equal((plan.refusal as Record<string, unknown>).code, 'E_KEY');
  assert.match(String((plan.refusal as Record<string, unknown>).reason), /BRIDGESTRUCT_OPENHANDS_KEY/);
});

test('a zero budget is refused as a broken budget, not a tight one', async () => {
  const { fetch } = mockFetch(never);
  const { code, out } = await run(['openhands', 'send', CONV_ID, 'hi', '--dry-run', '--budget=0'], { fetch });
  assert.equal(code, 3);
  assert.equal((planOf(out).refusal as Record<string, unknown>).code, 'E_BUDGET_INVALID');
});

test('a budget already spent refuses before the send', async () => {
  const { fetch } = mockFetch(never);
  const { code, out } = await run(
    ['openhands', 'send', CONV_ID, 'hi', '--dry-run', '--budget=1', '--spent=1'],
    { fetch },
  );
  assert.equal(code, 3);
  const plan = planOf(out);
  assert.equal((plan.refusal as Record<string, unknown>).code, 'E_BUDGET');
  assert.equal((plan.cost as Record<string, unknown>).verdict, 'exceeded');
});

test('a budget with room reports what the send would leave', async () => {
  const { fetch } = mockFetch(never);
  const { code, out } = await run(
    ['openhands', 'send', CONV_ID, 'hi', '--dry-run', '--budget=3', '--spent=1'],
    { fetch },
  );
  assert.equal(code, 0);
  const cost = planOf(out).cost as Record<string, unknown>;
  assert.deepEqual(cost, { unit: 'steps', estimated: 1, limit: 3, spent: 1, remaining: 2, verdict: 'within' });
});

test('a typo in a flag is a usage error, not a silent commit', async () => {
  const { fetch, calls } = mockFetch(() => json(conversation()));
  const { code, err } = await run(['openhands', 'send', CONV_ID, 'hi', '--dryrun'], { fetch });
  assert.equal(code, 2);
  assert.equal(calls.length, 0, 'a mistyped dry run still sent');
  assert.match(err.join('\n'), /--dryrun is not a flag send takes/);
  assert.match(err.join('\n'), /--dry-run/);
});

test('a value on --dry-run is a typo, not a setting', async () => {
  const { fetch, calls } = mockFetch(() => json(conversation()));
  const { code, err } = await run(['openhands', 'send', CONV_ID, 'hi', '--dry-run=yes'], { fetch });
  assert.equal(code, 2);
  assert.equal(calls.length, 0);
  assert.match(err.join('\n'), /--dry-run takes no value/);
});

test('a commit sends once, exits 0 and leaves a receipt', async () => {
  const { fetch, calls } = mockFetch(() => json(conversation()));
  const { code, out, homedir } = await run(['openhands', 'send', CONV_ID, 'run the tests'], { fetch });
  assert.equal(code, 0);
  const posts = calls.filter((call: Call) => call.method === 'POST');
  assert.equal(posts.length, 1);
  assert.match(out.join('\n'), /sent to/);
  const ledger = path.join(homedir, '.config', 'bridgestruct', 'receipts.jsonl');
  assert.equal(fs.existsSync(ledger), true, 'a commit must leave a receipt');
  const rows = fs
    .readFileSync(ledger, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.outcome, 'sent');
  assert.equal(rows[0]?.action, 'send');
  // The conversation is mid-turn in the mock, so the default `queue` policy
  // lands it as queued - and the receipt says which, not "sent". 
  assert.equal(rows[0]?.delivery, 'queued');
});

test('the same send twice is one POST when the first started a turn: the second says it was already sent', async () => {
  let reads = 0;
  const { fetch, calls } = mockFetch((call: Call) => {
    if (call.method === 'POST') return json({ ok: true });
    reads += 1;
    // Idle before the send, then running: the first send resumed the lane.
    if (reads === 1) {
      return json([conversation({ execution_status: 'finished', sandbox_status: 'running' })]);
    }
    return json([conversation({ execution_status: 'running', sandbox_status: 'running' })]);
  });
  const homedir = home();
  const clock = {
    now: () => 1_700_000_000_000,
    sleep: async () => {},
  };
  const first = await run(['openhands', 'send', CONV_ID, 'same words'], { fetch, homedir, clock });
  const second = await run(['openhands', 'send', CONV_ID, 'same words'], { fetch, homedir, clock });
  assert.equal(first.code, 0);
  assert.equal(second.code, 0);
  assert.equal(calls.filter((call: Call) => call.method === 'POST').length, 1);
  assert.match(second.out.join('\n'), /already sent/);
});

test('a commit whose plan refuses exits 3 and posts nothing', async () => {
  const { fetch, calls } = mockFetch(() => json(conversation()));
  const { code, err } = await run(['openhands', 'send', CONV_ID, 'hi', '--budget=1', '--spent=1'], { fetch });
  assert.equal(code, 3);
  assert.equal(calls.length, 0);
  assert.match(err.join('\n'), /refused \(E_BUDGET\) at budget/);
});

test('a provider failure on a commit exits 1, not 3', async () => {
  const { fetch } = mockFetch(() => json({ detail: 'the sandbox is gone' }, 500));
  const { code, err } = await run(['openhands', 'send', CONV_ID, 'hi'], { fetch });
  assert.equal(code, 1);
  assert.match(err.join('\n'), /error:/);
});

test('a when=error refusal at delivery exits 3 with the service’s words', async () => {
  const { fetch } = mockFetch(() => json(conversation()));
  const { code, out } = await run(['openhands', 'send', CONV_ID, 'hi', '--when=error'], { fetch });
  assert.equal(code, 3);
  assert.match(out.join('\n'), /refused by openhands/);
});

test('list --dry-run plans a read and makes no request', async () => {
  const { fetch, calls } = mockFetch(never);
  const { code, out } = await run(['openhands', 'list', '--dry-run'], { fetch });
  assert.equal(code, 0);
  assert.equal(calls.length, 0);
  const plan = planOf(out);
  assert.equal(plan.action, 'read');
  assert.equal((plan.estimate as Record<string, unknown>).changes, false);
  assert.equal((plan.estimate as Record<string, unknown>).steps, 0);
});

test('status --dry-run needs its id, and says so as a usage error', async () => {
  const { fetch } = mockFetch(never);
  const { code, err } = await run(['openhands', 'status', '--dry-run'], { fetch });
  assert.equal(code, 2);
  assert.match(err.join('\n'), /status needs a conversation id/);
});

test('start --dry-run plans a conversation without a repository', async () => {
  const { fetch, calls } = mockFetch(never);
  const { code, out } = await run(['openhands', 'start', '-', 'fix the build', '--dry-run'], { fetch });
  assert.equal(code, 0);
  assert.equal(calls.length, 0);
  const plan = planOf(out);
  assert.equal((plan.estimate as Record<string, unknown>).opensConversation, true);
  assert.equal((plan.would as Record<string, unknown>).repository, null);
});

test('a repository that is not owner/name refuses in plan mode', async () => {
  const { fetch } = mockFetch(never);
  const { code, out } = await run(['openhands', 'start', 'not-a-repo', 'fix', '--dry-run'], { fetch });
  assert.equal(code, 3);
  assert.equal((planOf(out).refusal as Record<string, unknown>).code, 'E_PLAN_INPUT');
});

test('route --dry-run checks both ends and forwards nothing', async () => {
  const { fetch, calls } = mockFetch(never);
  const { code, out } = await run(
    ['route', 'openhands', CONV_ID, 'openhands', '11112222333344445555666677778888', '--dry-run'],
    { fetch },
  );
  assert.equal(code, 0);
  assert.equal(calls.length, 0);
  const plan = planOf(out);
  assert.equal(plan.action, 'route');
  assert.equal(plan.verdict, 'pass');
  assert.equal((plan.from as Record<string, unknown>).action, 'read');
  assert.equal((plan.forward as Record<string, unknown>).count, 'unknown until polled');
});

test('a route to a service with no adapter refuses at the plan', async () => {
  const { fetch, calls } = mockFetch(never);
  const { code, out } = await run(
    ['route', 'openhands', CONV_ID, 'freebuff', 'conv-2', '--dry-run'],
    { fetch },
  );
  assert.equal(code, 3);
  assert.equal(calls.length, 0, 'a dry route made a request');
  const plan = planOf(out);
  assert.equal(plan.verdict, 'refuse');
  assert.equal((plan.to as Record<string, unknown>).verdict, 'refuse');
  assert.equal(((plan.to as Record<string, unknown>).refusal as Record<string, unknown>).code, 'E_SERVICE_UNIMPLEMENTED');
});

test('delegate --dry-run plans the child and starts nothing', async () => {
  const { fetch, calls } = mockFetch(never);
  const { code, out } = await run(
    ['openhands', 'delegate', 'Run the site check.', '--title=site-check', '--repo=dhaupin/bridgestruct', '--dry-run'],
    { fetch },
  );
  assert.equal(code, 0);
  assert.equal(calls.length, 0, 'a dry delegation made a request');
  const plan = planOf(out);
  assert.equal(plan.action, 'delegate');
  const child = (plan.would as Record<string, unknown>).child as Record<string, unknown>;
  assert.equal(child.title, 'site-check');
  assert.equal(child.repository, 'dhaupin/bridgestruct');
  // OpenHands declares a native child and the pool beneath it.
  assert.equal(child.path, 'native');
  assert.equal(child.mayFallBack, true);
  assert.equal((plan.estimate as Record<string, unknown>).opensConversation, true);
});

test('delegate refuses a policy and an isolation it does not know', async () => {
  const { fetch } = mockFetch(never);
  const badPolicy = await run(['openhands', 'delegate', 'go', '--policy=fast', '--dry-run'], { fetch });
  assert.equal(badPolicy.code, 2);
  assert.match(badPolicy.err.join('\n'), /--policy must be native, pool or auto/);
  const badIsolation = await run(['openhands', 'delegate', 'go', '--isolation=vm', '--dry-run'], { fetch });
  assert.equal(badIsolation.code, 2);
  assert.match(badIsolation.err.join('\n'), /--isolation must be worktree or shared/);
});

test('delegate needs a task and a repository in owner/name form', async () => {
  const { fetch } = mockFetch(never);
  const noTask = await run(['openhands', 'delegate', '--dry-run'], { fetch });
  assert.equal(noTask.code, 2);
  assert.match(noTask.err.join('\n'), /delegate needs a task/);
  const badRepo = await run(['openhands', 'delegate', 'go', '--repo=nope', '--dry-run'], { fetch });
  assert.equal(badRepo.code, 2);
  assert.match(badRepo.err.join('\n'), /--repo is owner\/name/);
});

test('a committed delegation starts a pooled child and leaves a receipt', async () => {
  const { fetch, calls } = mockFetch((call: Call) => {
    if (call.url.includes('/app-conversations/search')) return json({ items: [] });
    if (call.url.includes('/app-conversations') && call.method === 'POST') return json({ id: 'child-9' });
    return json({ detail: 'unexpected' }, 500);
  });
  const { code, out, homedir } = await run(
    ['openhands', 'delegate', 'Run the site check.', '--policy=pool', '--title=site-check'],
    { fetch },
  );
  assert.equal(code, 0);
  assert.match(out.join('\n'), /delegated to child-9 \(pool\)/);
  const posts = calls.filter((call: Call) => call.method === 'POST');
  assert.equal(posts.length, 1);
  const ledger = path.join(homedir, '.config', 'bridgestruct', 'receipts.jsonl');
  const rows = fs
    .readFileSync(ledger, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.outcome, 'delegated');
  assert.equal(rows[0]?.replayable, false);
  assert.equal(rows[0]?.conversationId, 'child-9');
});

test('services --dry-run says it writes nothing', async () => {
  const { fetch, calls } = mockFetch(never);
  const { code, out } = await run(['services', '--dry-run'], { fetch });
  assert.equal(code, 0);
  assert.equal(calls.length, 0);
  const plan = planOf(out);
  assert.equal(plan.changes, false);
  assert.ok(Array.isArray(plan.services));
});

test('an unknown flag on a read command is refused, not ignored', async () => {
  const { fetch } = mockFetch(never);
  const { code, err } = await run(['openhands', 'list', '--json'], { fetch });
  assert.equal(code, 2);
  assert.match(err.join('\n'), /--json is not a flag list takes/);
});

test('--spent without --budget is a usage error', async () => {
  const { fetch } = mockFetch(never);
  const { code, err } = await run(['openhands', 'send', CONV_ID, 'hi', '--dry-run', '--spent=2'], { fetch });
  assert.equal(code, 2);
  assert.match(err.join('\n'), /--spent needs --budget/);
});
