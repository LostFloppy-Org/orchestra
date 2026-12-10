import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentRequest, AgentResult } from '../src/agent.ts';
import { createRouter, primaryRuntime } from '../src/runtimes/router.ts';

test('primaryRuntime: default, legacy provider, order', () => {
  assert.equal(primaryRuntime({}), 'claude-code');
  assert.equal(primaryRuntime({ provider: 'claude' }), 'claude-code');
  assert.equal(primaryRuntime({ runtimes: { order: ['claude-code'] } }), 'claude-code');
});

test('primaryRuntime: unknown is rejected', () => {
  assert.throws(() => primaryRuntime({ provider: 'gpt' }), /unknown model provider "gpt"/);
  assert.throws(() => primaryRuntime({ runtimes: { order: ['toString'] } }), /unknown model provider "toString"/);
});

test('router: passes the identical request to the primary runner', async () => {
  const seen: AgentRequest[] = [];
  const result = { ok: true } as unknown as AgentResult;
  const r = createRouter({}, { 'claude-code': async (q) => { seen.push(q); return result; } });
  const req = { prompt: 'hi' } as unknown as AgentRequest;
  assert.equal(await r.run(req), result);
  assert.equal(seen[0], req);
  assert.equal(r.primary, 'claude-code');
});

test('router: missing runner', () => {
  assert.throws(() => createRouter({}, {}), /no runner for runtime "claude-code"/);
});

test('primaryRuntime: runtimes.order must be a list', () => {
  assert.throws(() => primaryRuntime({ runtimes: { order: 'claude-code' as unknown as string[] } }), /runtimes\.order must be a list of runtime names/);
});
