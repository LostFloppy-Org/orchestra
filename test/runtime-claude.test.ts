import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { PACKAGE_ROOT } from '../src/harness.ts';
import { buildArgs, type AgentRequest, type SpawnFn } from '../src/agent.ts';
import { claudeCode } from '../src/runtimes/claude-code.ts';
import { makeRuntimeRunner } from '../src/runtimes/session.ts';
import { GOLDEN_CASES } from './runtime-golden.test.ts';

const req: AgentRequest = { role: 'worker', prompt: 'p', system: 's', cwd: process.cwd(), model: 'm', budgetUsd: 1 };

// Fake child: optional stdout lines, optional stderr, then close with the given exit (or hang until killed).
function fakeChild(o: { lines?: object[]; stderr?: string; exit?: { code: number | null; signal: string | null }; error?: string; hang?: boolean }): SpawnFn {
  return ((_c: string, _a: string[], _o: any) => {
    const child: any = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = (sig: string) => (setImmediate(() => child.emit('close', null, sig)), true);
    setImmediate(() => {
      if (o.error) return child.emit('error', new Error(o.error));
      for (const l of o.lines ?? []) child.stdout.write(JSON.stringify(l) + '\n');
      if (o.stderr) child.stderr.write(o.stderr);
      if (!o.hang) setTimeout(() => child.emit('close', o.exit?.code ?? 0, o.exit?.signal ?? null), 1);
    });
    return child;
  }) as unknown as SpawnFn;
}

test('claude adapter: argv equals buildArgs with the binary first', () => {
  for (const c of GOLDEN_CASES) assert.deepEqual(claudeCode.argv(c.req), ['claude', ...buildArgs(c.req)], c.name);
});

test('session: spawn error names the binary', async () => {
  const res = await makeRuntimeRunner(claudeCode, fakeChild({ error: 'ENOENT' }))(req);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'spawn claude failed: ENOENT');
});

test('session: no result event', async () => {
  const res = await makeRuntimeRunner(claudeCode, fakeChild({ stderr: 'boom', exit: { code: 1, signal: null } }))(req);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'claude exited 1 without a result. boom');
});

test('session: timeout after a result', async () => {
  const ok = { type: 'result', subtype: 'success', result: 'first', num_turns: 1, total_cost_usd: 0.1 };
  const res = await makeRuntimeRunner(claudeCode, fakeChild({ lines: [ok], hang: true }))({ ...req, timeoutMs: 5 });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'claude killed by SIGTERM after the 5ms timeout after a result');
});

test('parser: tool_use calls onAction with summarizeTool text and counts tools', async () => {
  const actions: string[] = [];
  const lines = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }] } },
    { type: 'result', subtype: 'success', result: 'done', num_turns: 1, total_cost_usd: 0.01 },
  ];
  const res = await makeRuntimeRunner(claudeCode, fakeChild({ lines }))({ ...req, onAction: (a) => actions.push(a) });
  assert.equal(res.ok, true);
  assert.deepEqual(actions, ['Read a.ts']);
  assert.deepEqual(res.toolCounts, { Read: 1 });
});

// A runtime module loaded before agent.ts must not crash on the agent.ts <-> runtimes import cycle.
test('import: runtime modules load as the entry module', () => {
  for (const mod of ['src/runtimes/claude-code.ts', 'src/runtimes/session.ts']) {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(join(PACKAGE_ROOT, mod))})`], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${mod}: ${r.stderr}`);
  }
});

test('claude argv: no MCP servers unless the request inherits them', () => {
  const req = { role: 'worker', prompt: 'p', system: 's', cwd: '.', model: 'sonnet', budgetUsd: 1 } as const;
  assert.ok(claudeCode.argv(req).includes('--strict-mcp-config'));
  assert.ok(!claudeCode.argv({ ...req, inheritMcp: true }).includes('--strict-mcp-config'));
});
