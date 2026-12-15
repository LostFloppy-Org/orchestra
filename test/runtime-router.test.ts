import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentRequest, AgentResult } from '../src/agent.ts';
import { makeFakeAdapter } from '../src/runtimes/fake.ts';
import { createRouter, primaryRuntime, retriesOn } from '../src/runtimes/router.ts';
import { claudeCode } from '../src/runtimes/claude-code.ts';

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

const SCHEMA = { type: 'object', required: ['a'], properties: { a: { type: 'number' } } };
const price0 = { fake: { m: { inputPerM: 0, outputPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0, source: 't', checkedAt: '2026-12-10' } } };
const res = (o: Partial<AgentResult>): AgentResult => ({ ok: true, text: '', costUsd: 0.1, turns: 1, durationMs: 5, ...o });

test('retriesOn: off for claude-code, on for others, explicit config wins', () => {
  assert.equal(retriesOn({}, 'claude-code'), false);
  assert.equal(retriesOn({}, 'fake'), true);
  assert.equal(retriesOn({ runtimes: { retries: true } }, 'claude-code'), true);
  assert.equal(retriesOn({ runtimes: { retries: false } }, 'fake'), false);
  assert.equal(retriesOn({ runtimes: { retries: { 'claude-code': true } } }, 'claude-code'), true);
  assert.equal(retriesOn({ runtimes: { retries: { 'claude-code': true } } }, 'fake'), true);
});

test('router: prompted schema is appended to the prompt and parsed from the text', async () => {
  const seen: AgentRequest[] = [];
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async (q) => (seen.push(q), res({ text: 'here: {"a":1}' })) }, { fake: makeFakeAdapter() }, { prices: price0 });
  const out = await r.run(fakeReq({ schema: SCHEMA }));
  assert.match(seen[0].prompt, /^p\n\nReply with one JSON object that matches this JSON schema, and put nothing after it:\n\{"type":"object"/);
  assert.deepEqual(out.structured, { a: 1 });
  assert.equal(seen.length, 1);
});

test('router: native schema runtimes get the prompt unchanged', async () => {
  const seen: AgentRequest[] = [];
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async (q) => (seen.push(q), res({ structured: { a: 1 } })) }, { fake: makeFakeAdapter({ structuredOutput: 'native' }) }, { prices: price0 });
  await r.run(fakeReq({ schema: SCHEMA }));
  assert.equal(seen[0].prompt, 'p');
});

test('router: repair retry fixes invalid JSON and sums both sessions', async () => {
  const seen: AgentRequest[] = [];
  const outs = [res({ text: '{"a":"x"}', usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 } }), res({ text: '{"a":1}', costUsd: 0.2, turns: 2, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 1 } })];
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async (q) => (seen.push(q), outs.shift()!) }, { fake: makeFakeAdapter() }, { prices: price0 });
  const out = await r.run(fakeReq({ schema: SCHEMA, budgetUsd: 1 }));
  assert.equal(seen.length, 2);
  assert.match(seen[1].prompt, /Your JSON failed: \$\.a: expected number, got string\. Reply again with only the corrected JSON object\.$/);
  assert.equal(seen[1].budgetUsd, 0.9);
  assert.deepEqual(out.structured, { a: 1 });
  assert.equal(out.costUsd, 0.3);
  assert.equal(out.turns, 3);
  assert.equal(out.durationMs, 10);
  assert.deepEqual(out.usage, { inputTokens: 2, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 5 });
  assert.equal(out.schemaErrors, undefined);
});

test('router: a repair that still fails keeps the result and marks bad_output', async () => {
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async () => res({ text: 'no json here' }) }, { fake: makeFakeAdapter() }, { prices: price0 });
  const out = await r.run(fakeReq({ schema: SCHEMA }));
  assert.equal(out.ok, true);
  assert.equal(out.text, 'no json here');
  assert.equal(out.errorClass, 'bad_output');
  assert.deepEqual(out.schemaErrors, ['$: no JSON object found']);
});

test('router: claude gets no repair by default and the result is untouched', async () => {
  let calls = 0;
  const bad = res({ structured: { a: 'x' } });
  const r = createRouter({}, { 'claude-code': async () => (calls++, bad) });
  assert.equal(await r.run(fakeReq({ schema: SCHEMA })), bad);
  assert.equal(calls, 1);
});

test('router: runtimes.retries turns repair on for claude', async () => {
  let calls = 0;
  const outs = [res({ structured: { a: 'x' } }), res({ structured: { a: 1 } })];
  const r = createRouter({ runtimes: { retries: { 'claude-code': true } } }, { 'claude-code': async () => (calls++, outs.shift()!) }, { 'claude-code': claudeCode });
  const out = await r.run(fakeReq({ schema: SCHEMA }));
  assert.equal(calls, 2);
  assert.deepEqual(out.structured, { a: 1 });
});

const fail = (cls: AgentResult['errorClass'], cost = 0.1): AgentResult => ({ ok: false, text: '', costUsd: cost, turns: 1, durationMs: 1, error: String(cls), errorClass: cls });

test('router: transient errors are retried with backoff, spend summed', async () => {
  const sleeps: number[] = [];
  const outs = [fail('transient'), fail('transient'), res({ text: 'done' })];
  let calls = 0;
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async () => (calls++, outs.shift()!) }, { fake: makeFakeAdapter() }, { prices: price0, sleep: async (ms) => void sleeps.push(ms) });
  const out = await r.run(fakeReq());
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1000, 4000]);
  assert.equal(out.ok, true);
  assert.equal(out.text, 'done');
  assert.equal(out.costUsd, 0.3);
  assert.equal(out.retries, 2);
});

test('router: at most 2 retries, then the last failure is returned', async () => {
  let calls = 0;
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async () => (calls++, fail('transient')) }, { fake: makeFakeAdapter() }, { prices: price0, sleep: async () => {} });
  const out = await r.run(fakeReq());
  assert.equal(calls, 3);
  assert.equal(out.ok, false);
  assert.equal(out.errorClass, 'transient');
  assert.equal(out.retries, 2);
});

test('router: each retry gets only what is left of the session budget', async () => {
  const budgets: number[] = [];
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async (q) => (budgets.push(q.budgetUsd), fail('transient', Math.min(0.1, q.budgetUsd))) }, { fake: makeFakeAdapter() }, { prices: price0, sleep: async () => {} });
  const out = await r.run(fakeReq({ budgetUsd: 0.25 }));
  assert.deepEqual(budgets, [0.25, 0.15, 0.05]);
  assert.ok(out.costUsd <= 0.25, `spent ${out.costUsd}`);
});

test('router: no retry when under one cent is left', async () => {
  let calls = 0;
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async () => (calls++, fail('transient', 0.095)) }, { fake: makeFakeAdapter() }, { prices: price0, sleep: async () => {} });
  await r.run(fakeReq({ budgetUsd: 0.1 }));
  assert.equal(calls, 1);
});

for (const cls of ['auth', 'budget', 'refusal', 'crash', 'unavailable', 'context_overflow'] as const) {
  test(`router: no retry for ${cls}`, async () => {
    let calls = 0;
    const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async () => (calls++, fail(cls)) }, { fake: makeFakeAdapter() }, { prices: price0, sleep: async () => {} });
    const out = await r.run(fakeReq());
    assert.equal(calls, 1);
    assert.equal(out.retries, undefined);
  });
}

test('router: claude gets no transient retry by default', async () => {
  let calls = 0;
  const f = fail('transient');
  const r = createRouter({}, { 'claude-code': async () => (calls++, f) }, undefined, { sleep: async () => {} });
  assert.equal(await r.run(fakeReq()), f);
  assert.equal(calls, 1);
});

test('router: the repair gets only the turns and tokens the first session left', async () => {
  const seen: AgentRequest[] = [];
  const outs = [res({ text: '{"a":"x"}', turns: 30, usage: { inputTokens: 1_000_000, outputTokens: 200_000, cacheReadTokens: 300_000, cacheWriteTokens: 0 } }), res({ text: '{"a":1}' })];
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async (q) => (seen.push(q), outs.shift()!) }, { fake: makeFakeAdapter() }, { prices: {} });
  await r.run(fakeReq({ schema: SCHEMA }));
  assert.equal(seen[1].maxTurns, 10);
  assert.equal(seen[1].maxTokens, 500_000);
});

test('router: no repair when the first session used all its turns', async () => {
  let calls = 0;
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async () => (calls++, res({ text: 'nope', turns: 40 })) }, { fake: makeFakeAdapter() }, { prices: {} });
  const out = await r.run(fakeReq({ schema: SCHEMA }));
  assert.equal(calls, 1);
  assert.equal(out.errorClass, 'bad_output');
});

test('router: a transient retry gets the remaining turns, tokens and time', async () => {
  const seen: AgentRequest[] = [];
  const outs = [{ ...fail('transient', 0), turns: 15, durationMs: 4000, usage: { inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }, res({})];
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async (q) => (seen.push(q), outs.shift()!) }, { fake: makeFakeAdapter() }, { prices: {}, sleep: async () => {} });
  await r.run(fakeReq({ timeoutMs: 10_000 }));
  assert.equal(seen[1].maxTurns, 25);
  assert.equal(seen[1].maxTokens, 2_000_000 - 100);
  assert.equal(seen[1].timeoutMs, 6000);
});

test('router: no transient retry when under a second of the timeout is left', async () => {
  let calls = 0;
  const r = createRouter({ runtimes: { order: ['fake'] } }, { fake: async () => (calls++, { ...fail('transient', 0), durationMs: 9500 }) }, { fake: makeFakeAdapter() }, { prices: {}, sleep: async () => {} });
  await r.run(fakeReq({ timeoutMs: 10_000 }));
  assert.equal(calls, 1);
});

test('selection sets primary, version and fallback on the router', async () => {
  const { makeFakeAdapter } = await import('../src/runtimes/fake.ts');
  const { adapterMap } = await import('../src/runtimes/registry.ts');
  const seen: string[] = [];
  const r = createRouter({}, { fake: async (q) => (seen.push(q.model), { ok: true, text: 'x', costUsd: 0, turns: 1, durationMs: 1 }) }, adapterMap([makeFakeAdapter()]), {
    selection: { primary: 'fake', version: '9.9.9', order: ['fake'], skipped: [], fallback: { from: 'claude-code', reason: 'logged-out' } },
  });
  assert.equal(r.primary, 'fake');
  assert.equal(r.version, '9.9.9');
  assert.deepEqual(r.fallback, { from: 'claude-code', reason: 'logged-out' });
  await r.run({ role: 'worker', prompt: 'p', system: 's', cwd: '.', model: 'm', budgetUsd: 1 });
  assert.deepEqual(seen, ['m']);
});

test('routerOf returns the router for its run function and undefined for a plain runner', async () => {
  const { routerOf } = await import('../src/runtimes/router.ts');
  const plain = async () => ({ ok: true, text: '', costUsd: 0, turns: 0, durationMs: 0 });
  const r = createRouter({}, { 'claude-code': plain });
  assert.equal(routerOf(r.run), r);
  assert.equal(routerOf(plain), undefined);
});

test('router: inheritMcp in config reaches every session; absent leaves the request alone', async () => {
  const seen: AgentRequest[] = [];
  const runner = async (q: AgentRequest) => { seen.push(q); return okResult; };
  await createRouter({ inheritMcp: true }, { 'claude-code': runner }).run(fakeReq());
  await createRouter({}, { 'claude-code': runner }).run(fakeReq());
  assert.equal(seen[0].inheritMcp, true);
  assert.equal(seen[1].inheritMcp, undefined);
});
