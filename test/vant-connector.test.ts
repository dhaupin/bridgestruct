/**
 * The in-process connector: Vant's sandbox decides before the call, and Vant's
 * own refusal code is what the caller sees.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  VantMissingError,
  VantSandboxError,
  applyVantEnvFile,
  createInProcessVant,
  loadVantModules,
} from '../src/connectors/vant.ts';
import type { VantPort } from '../src/connectors/vant.ts';
import { REDACTED } from '../src/redact.ts';
import { BridgeError } from '../src/types.ts';

interface FakeOptions {
  readonly canRead?: boolean;
  readonly canWrite?: boolean;
  readonly canSpawn?: boolean;
  readonly sendRefusal?: { error: string; code: string };
  readonly spawnRefusal?: { error: string; code: string };
  readonly roles?: boolean;
}

function fakeVant(options: FakeOptions = {}): VantPort & { sent: string[]; spawned: string[] } {
  const sent: string[] = [];
  const spawned: string[] = [];
  return {
    sent,
    spawned,
    sandbox: {
      canRead: () => options.canRead ?? true,
      canWrite: () => options.canWrite ?? true,
      canSpawn: () => options.canSpawn ?? true,
    },
    teams: {
      listOrgs: () => [{ id: 'org_1', name: 'Acme Corp' }],
      listDepts: (org) => (org === 'org_1' ? [{ id: 'dept_1', name: 'Engineering', org: 'org_1' }] : []),
      listTeams: (dept) => (dept === 'dept_1' ? [{ id: 'team_1', name: 'Frontend', dept: 'dept_1' }] : []),
      listRoles: options.roles === false
        ? undefined
        : (team) =>
            team === 'team_1'
              ? [{ id: 'role_1', name: 'Engineer', team: 'team_1', chain: [], permissions: ['lane:send'] }]
              : [],
      getTeamMembers: (team) => (team === 'team_1' ? [{ id: 'agent_1', name: 'Ada' }] : []),
    },
    agents: {
      list: () => [{ id: 'agent_1', name: 'Ada', state: 'idle' }],
      get: (id) => (id === 'agent_1' ? { id: 'agent_1', name: 'Ada', state: 'idle' } : undefined),
      spawn: (input) => {
        if (options.spawnRefusal) return options.spawnRefusal;
        spawned.push(input.name);
        return { id: 'agent_2', name: input.name };
      },
    },
    brain: {
      read: (name) => (name === 'notes' ? 'hello' : null),
      listBrains: () => [{ name: 'vant' }],
    },
    msg: {
      send: (channel, message) => {
        if (options.sendRefusal) return options.sendRefusal;
        sent.push(`${channel}:${message.content}`);
        return { ok: true };
      },
      messages: () => [{ id: 'm1', from: 'agent', content: 'hi' }],
    },
  };
}

test('the lane tree is built from Vant’s own parent fields', async () => {
  const vant = createInProcessVant({ port: fakeVant() });
  const tree = await vant.laneTree();
  const byId = new Map(tree.lanes.map((lane) => [lane.id, lane]));
  assert.equal(byId.get('dept_1')?.parent, 'org_1');
  assert.equal(byId.get('team_1')?.parent, 'dept_1');
  assert.equal(byId.get('role_1')?.parent, 'team_1');
  assert.deepEqual(byId.get('role_1')?.permissions, ['lane:send']);
  assert.equal(byId.get('agent_1')?.parent, 'team_1');
  assert.equal(byId.get('agent_1')?.name, 'Ada');
});

test('a build with no listRoles still builds the tree, without roles', async () => {
  const vant = createInProcessVant({ port: fakeVant({ roles: false }) });
  const tree = await vant.laneTree();
  assert.equal(tree.lanes.some((lane) => lane.kind === 'role'), false);
  assert.equal(tree.lanes.some((lane) => lane.kind === 'agent'), true);
});

test('listLanes narrows to the deepest named lane', async () => {
  const vant = createInProcessVant({ port: fakeVant() });
  assert.deepEqual((await vant.listLanes({ org: 'org_1', team: 'team_1' })).map((lane) => lane.id), ['agent_1']);
  assert.deepEqual((await vant.listLanes({ org: 'org_1' })).map((lane) => lane.id), ['agent_1']);
});

test('a withheld read refuses before the call, naming the capability and the fix', async () => {
  const vant = createInProcessVant({ port: fakeVant({ canRead: false }) });
  await assert.rejects(vant.laneTree(), (error: unknown) => {
    assert.ok(error instanceof VantSandboxError);
    assert.equal(error.code, 'E_SANDBOX');
    assert.equal(error.scope, 'canRead');
    assert.match(error.message, /withholds canRead/);
    assert.match(error.message, /SAME process/);
    return true;
  });
});

test('a withheld write refuses a send and leaves the bus untouched', async () => {
  const port = fakeVant({ canWrite: false });
  const vant = createInProcessVant({ port });
  await assert.rejects(vant.send('general', 'hello'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'E_SANDBOX');
    return true;
  });
  assert.deepEqual(port.sent, []);
});

test('a spawn needs both canWrite and canSpawn', async () => {
  const vant = createInProcessVant({ port: fakeVant({ canSpawn: false }) });
  await assert.rejects(vant.spawn({ name: 'child', team: 'team_1' }), (error: unknown) => {
    assert.ok(error instanceof VantSandboxError);
    assert.equal(error.scope, 'canSpawn');
    return true;
  });
});

test('Vant’s own refusal code survives, whichever module refused', async () => {
  const bus = createInProcessVant({
    port: fakeVant({ sendRefusal: { error: 'Sandbox: capability not allowed - canWrite is false', code: 'CAPABILITY_NOT_ALLOWED' } }),
  });
  await assert.rejects(bus.send('general', 'hello'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'CAPABILITY_NOT_ALLOWED');
    assert.match(error.message, /capability not allowed/);
    return true;
  });

  const orgchart = createInProcessVant({
    port: fakeVant({ spawnRefusal: { error: 'Capability denied: canWrite required', code: 'E_SANDBOX' } }),
  });
  await assert.rejects(orgchart.spawn({ name: 'child', team: 'team_1' }), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'E_SANDBOX');
    return true;
  });
});

test('a send and a spawn that Vant accepts report what happened', async () => {
  const port = fakeVant();
  const vant = createInProcessVant({ port });
  assert.deepEqual(await vant.send('general', 'hello'), { channel: 'general', content: 'hello' });
  assert.deepEqual(port.sent, ['general:hello']);
  assert.deepEqual(await vant.spawn({ name: 'child', team: 'team_1', roleId: 'role_1' }), {
    id: 'agent_2',
    name: 'child',
    team: 'team_1',
  });
  assert.deepEqual(port.spawned, ['child']);
});

test('a memory read returns the note, and a miss refuses by name', async () => {
  const vant = createInProcessVant({ port: fakeVant() });
  assert.deepEqual(await vant.readMemory('notes'), { name: 'notes', content: 'hello' });
  await assert.rejects(vant.readMemory('absent'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'E_VANT_NOT_FOUND');
    assert.match(error.message, /absent/);
    return true;
  });
});

test('status falls back to the agent list when Vant has no get', async () => {
  const port = fakeVant();
  const withoutGet = { ...port, agents: { list: port.agents.list } };
  const vant = createInProcessVant({ port: withoutGet });
  assert.equal((await vant.status('agent_1')).id, 'agent_1');
  await assert.rejects(vant.status('agent_9'), (error: unknown) => {
    assert.ok(error instanceof BridgeError);
    assert.equal(error.code, 'E_VANT_NOT_FOUND');
    return true;
  });
});

test('a transcript read returns the bus records it was given', async () => {
  const vant = createInProcessVant({ port: fakeVant() });
  assert.deepEqual(await vant.transcript('general'), [{ id: 'm1', from: 'agent', content: 'hi' }]);
});

function withVantEnv<T>(run: () => T): T {
  const previousKey = process.env.VANT_STORAGE_KEY;
  const previousFile = process.env.BRIDGESTRUCT_VANT_ENV_FILE;
  delete process.env.VANT_STORAGE_KEY;
  delete process.env.BRIDGESTRUCT_VANT_ENV_FILE;
  try {
    return run();
  } finally {
    if (previousKey === undefined) delete process.env.VANT_STORAGE_KEY;
    else process.env.VANT_STORAGE_KEY = previousKey;
    if (previousFile === undefined) delete process.env.BRIDGESTRUCT_VANT_ENV_FILE;
    else process.env.BRIDGESTRUCT_VANT_ENV_FILE = previousFile;
  }
}

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'bridgestruct-vant-'));
}

test('the install’s .env supplies VANT_STORAGE_KEY when the environment has none', () => {
  const dir = tempDir();
  try {
    withVantEnv(() => {
      writeFileSync(path.join(dir, '.env'), '# Vant install\nexport VANT_STORAGE_KEY="from-env-file"\n');
      applyVantEnvFile({ cwd: dir });
      assert.equal(process.env.VANT_STORAGE_KEY, 'from-env-file');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('BRIDGESTRUCT_VANT_ENV_FILE picks the configured .env path', () => {
  const dir = tempDir();
  try {
    withVantEnv(() => {
      const file = path.join(dir, 'vant.env');
      writeFileSync(file, 'VANT_STORAGE_KEY=from-configured-path\n');
      process.env.BRIDGESTRUCT_VANT_ENV_FILE = file;
      applyVantEnvFile({ cwd: tmpdir() });
      assert.equal(process.env.VANT_STORAGE_KEY, 'from-configured-path');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing VANT_STORAGE_KEY wins over the .env file', () => {
  const dir = tempDir();
  try {
    withVantEnv(() => {
      writeFileSync(path.join(dir, '.env'), 'VANT_STORAGE_KEY=from-env-file\n');
      process.env.VANT_STORAGE_KEY = 'from-environment';
      applyVantEnvFile({ cwd: dir });
      assert.equal(process.env.VANT_STORAGE_KEY, 'from-environment');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing Vant key refusal names the real fix', () => {
  const dir = tempDir();
  try {
    withVantEnv(() => {
      writeFileSync(path.join(dir, '.env'), 'SOMETHING_ELSE=1\n');
      assert.throws(
        () => loadVantModules({ cwd: dir }),
        (error: unknown) => {
          assert.ok(error instanceof VantMissingError);
          assert.match(error.message, /Load the Vant install's \.env/);
          assert.match(error.message, /VANT_STORAGE_KEY/);
          return true;
        },
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a default-deny sandbox refusal names the sandbox fix', async () => {
  const port = {
    ...fakeVant(),
    sandbox: {
      canRead: () => {
        throw new Error(
          'Read permission denied by sandbox: default deny requires an explicitly configured sandbox for canRead (set VANT_GATE_STRICT=0 for the legacy allow-with-advisory posture)',
        );
      },
      canWrite: () => true,
      canSpawn: () => true,
    },
  };
  const vant = createInProcessVant({ port });
  await assert.rejects(vant.laneTree(), (error: unknown) => {
    assert.ok(error instanceof VantSandboxError);
    assert.equal(error.code, 'E_SANDBOX');
    assert.match(error.message, /withholds canRead/);
    assert.match(error.message, /capability scopes/);
    assert.match(error.message, /VANT_GATE_STRICT=0/);
    assert.match(error.message, /default deny/);
    return true;
  });
});

test('the Vant storage key never appears in an error message', async () => {
  const secret = 'vant-storage-key-super-secret';
  const dir = tempDir();
  try {
    withVantEnv(() => {
      writeFileSync(path.join(dir, '.env'), `VANT_STORAGE_KEY=${secret}\n`);
      applyVantEnvFile({ cwd: dir });
      assert.equal(process.env.VANT_STORAGE_KEY, secret);
      const missing = new VantMissingError(`store has no key (${secret}) for VANT_STORAGE_KEY`);
      assert.equal(missing.message.includes(secret), false);
      assert.ok(missing.message.includes(REDACTED));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  await withVantEnv(async () => {
    process.env.VANT_STORAGE_KEY = secret;
    const port = {
      ...fakeVant(),
      sandbox: {
        canRead: () => {
          throw new Error(`Read permission denied by sandbox with key ${secret}`);
        },
        canWrite: () => true,
        canSpawn: () => true,
      },
    };
    const vant = createInProcessVant({ port });
    assert.equal(vant.can('canRead'), false);
    await assert.rejects(vant.laneTree(), (error: unknown) => {
      assert.ok(error instanceof VantSandboxError);
      assert.equal(error.message.includes(secret), false);
      assert.match(error.message, /VANT_GATE_STRICT=0/);
      return true;
    });
  });
});

test('Vant absent: nothing is granted, and loading says what it tried', () => {
  const vant = createInProcessVant({ load: () => { throw new VantMissingError('tried vant-os/lib/teams.js'); } });
  assert.equal(vant.can('canRead'), false);
  assert.throws(
    () => loadVantModules(),
    (error: unknown) => {
      assert.ok(error instanceof VantMissingError);
      assert.equal(error.code, 'E_VANT_MISSING');
      assert.match(error.message, /vant-os\/lib\/sandbox\.js/);
      assert.match(error.message, /vant\/lib\/sandbox\.js/);
      return true;
    },
  );
});
