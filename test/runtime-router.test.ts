import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentRequest, AgentResult } from '../src/agent.ts';
import { makeFakeAdapter } from '../src/runtimes/fake.ts';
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

const fakeReq = (o: Partial<AgentRequest> = {}): AgentRequest => ({ role: 'worker', prompt: 'p', system: 's', cwd: '.', model: 'm', budgetUsd: 1, ...o });
const okResult: AgentResult = { ok: true, text: 'ok', costUsd: 0, turns: 1, durationMs: 1 };

test('router: an unpriced session gets turn and token caps', async () => {
  const seen: AgentRequest[] = [];
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async (q) => (seen.push(q), okResult) }, { fake: makeFakeAdapter() }, { prices: {} });
  await r.run(fakeReq({ maxTurns: 100 }));
  assert.equal(seen[0].maxTurns, 40);
  assert.equal(seen[0].maxTokens, 2_000_000);
});

test('router: unpriced caps come from budgets.unpriced and keep a lower maxTurns', async () => {
  const seen: AgentRequest[] = [];
  const cfg = { runtimes: { order: ['fake'] }, budgets: { unpriced: { maxTurns: 10, maxTokens: 5000 } } };
  const r = createRouter(cfg, { fake: async (q) => (seen.push(q), okResult) }, { fake: makeFakeAdapter() }, { prices: {} });
  await r.run(fakeReq({ maxTurns: 3 }));
  assert.equal(seen[0].maxTurns, 3);
  assert.equal(seen[0].maxTokens, 5000);
});

test('router: a priced session gets no extra caps', async () => {
  const seen: AgentRequest[] = [];
  const price = { inputPerM: 1, outputPerM: 1, cacheReadPerM: 1, cacheWritePerM: 1, source: 't', checkedAt: '2026-12-10' };
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async (q) => (seen.push(q), okResult) }, { fake: makeFakeAdapter() }, { prices: { fake: { m: price } } });
  const req = fakeReq();
  await r.run(req);
  assert.equal(seen[0], req);
});

test('router: fake is unknown unless its adapter is passed', () => {
  assert.throws(() => createRouter({ runtimes: { order: ['fake'] } }, {}), /unknown model provider "fake" \(supported: claude, claude-code\)/);
});
