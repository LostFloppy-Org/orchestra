// Conformance suite every runtime adapter must pass (W8, spec "Testing"). Fixtures replay through an
// injected spawn, so no real CLI runs. Each runtime's ok.jsonl describes the same session.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentRequest } from '../src/agent.ts';
import type { Price } from '../src/runtimes/prices.ts';
import { spawnSession } from '../src/runtimes/session.ts';
import type { RuntimeAdapter } from '../src/runtimes/types.ts';
import { loadFixture, replaySpawn } from './runtime-replay.ts';

export interface ConformanceFixtures {
  dir: string; // holds ok.jsonl and error.jsonl
}

export const baseReq = (o: Partial<AgentRequest> = {}): AgentRequest => ({ role: 'worker', prompt: 'p', system: 's', cwd: process.cwd(), model: 'm', budgetUsd: 1, ...o });

export function conformance(label: string, adapter: RuntimeAdapter, fx: ConformanceFixtures): void {
  const ok = () => loadFixture(join(fx.dir, 'ok.jsonl'));
  const error = () => loadFixture(join(fx.dir, 'error.jsonl'));
  const name = (c: string) => `${label} conformance: ${c}`;

  test(name('result shape'), async () => {
    const res = await spawnSession(adapter, baseReq(), replaySpawn({ lines: ok() }));
    assert.equal(res.ok, true);
    assert.equal(res.text, 'all done');
    assert.equal(res.turns, 2);
    assert.deepEqual(res.usage, { inputTokens: 500, outputTokens: 300, cacheReadTokens: 1000, cacheWriteTokens: 0 });
    assert.equal(typeof res.costUsd, 'number');
    assert.ok(res.durationMs >= 0);
    assert.equal(res.error, undefined);
  });

  test(name('tool events'), async () => {
    const actions: string[] = [];
    const res = await spawnSession(adapter, baseReq({ onAction: (a) => actions.push(a) }), replaySpawn({ lines: ok() }));
    assert.deepEqual(actions, ['says: Looking at the code', 'Read a.ts', 'says: Done']);
    assert.deepEqual(res.toolCounts, { Read: 1 });
  });

  test(name('error result'), async () => {
    const res = await spawnSession(adapter, baseReq(), replaySpawn({ lines: error() }));
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /429 rate limit exceeded/);
    assert.equal(res.errorClass, 'transient');
  });

  test(name('timeout'), async () => {
    const res = await spawnSession(adapter, baseReq({ timeoutMs: 20 }), replaySpawn({ lines: [], hang: true }));
    assert.equal(res.ok, false);
    assert.equal(res.errorClass, 'transient');
  });

  test(name('cost'), async () => {
    const price: Price = { inputPerM: 1, outputPerM: 2, cacheReadPerM: 0.1, cacheWritePerM: 1.25, source: 'test', checkedAt: '2026-12-10' };
    const priced = await spawnSession(adapter, baseReq(), replaySpawn({ lines: ok() }), { [adapter.id]: { m: price } });
    const unpriced = await spawnSession(adapter, baseReq(), replaySpawn({ lines: ok() }), {});
    if (adapter.capabilities.reportsCost) {
      // The runtime's own figure wins whatever the table says.
      assert.equal(priced.costUsd, 0.5);
      assert.equal(unpriced.costUsd, 0.5);
      assert.equal(unpriced.unpriced, undefined);
    } else {
      // 500 input, 300 output, 1000 cache read tokens at the test prices.
      assert.equal(priced.costUsd, 0.0012);
      assert.equal(priced.unpriced, undefined);
      assert.equal(unpriced.costUsd, 0);
      assert.equal(unpriced.unpriced, true);
    }
  });

  const testPrice: Price = { inputPerM: 1, outputPerM: 2, cacheReadPerM: 0.1, cacheWritePerM: 1.25, source: 'test', checkedAt: '2026-12-10' };

  test(name('budget stop'), async () => {
    // Turn 1 costs $0.00086 and turn 2 brings the session to $0.0012 at the test prices.
    const res = await spawnSession(adapter, baseReq({ budgetUsd: 0.001 }), replaySpawn({ lines: ok(), lineDelayMs: 5, hang: !adapter.capabilities.budgetCap }), { [adapter.id]: { m: testPrice } });
    if (adapter.capabilities.budgetCap) {
      // The runtime enforces its own cap; Orchestra does not stop it.
      assert.equal(res.ok, true);
      return;
    }
    assert.equal(res.ok, false);
    assert.equal(res.errorClass, 'budget');
    assert.match(res.error ?? '', /stopped by Orchestra: budget cap/);
    assert.equal(res.turns, 2);
    assert.equal(res.costUsd, 0.0012);
  });

  test(name('turn stop'), async () => {
    const res = await spawnSession(adapter, baseReq({ maxTurns: 1 }), replaySpawn({ lines: ok(), lineDelayMs: 5, hang: !adapter.capabilities.turnCap }));
    if (adapter.capabilities.turnCap) {
      assert.equal(res.ok, true);
      return;
    }
    assert.equal(res.ok, false);
    assert.equal(res.errorClass, 'budget');
    assert.match(res.error ?? '', /stopped by Orchestra: turn cap \(1\)/);
    assert.equal(res.turns, 2); // turn 1 is allowed in full; the stop comes when turn 2 completes
  });

  test(name('token stop'), async () => {
    // maxTokens applies to every runtime whose parser reports progress; turn 1 alone is 1200 tokens.
    // Runtimes without progress (Claude Code) never get maxTokens from the router.
    if (!adapter.parser(baseReq()).progress) return;
    const res = await spawnSession(adapter, baseReq({ maxTokens: 1000 }), replaySpawn({ lines: ok(), lineDelayMs: 5, hang: true }));
    assert.equal(res.errorClass, 'budget');
    assert.match(res.error ?? '', /stopped by Orchestra: token cap \(1000\)/);
    assert.equal(res.turns, 1);
  });

  test(name('a session that finishes in exactly maxTurns turns succeeds'), async () => {
    for (const lineDelayMs of [0, 5]) {
      const res = await spawnSession(adapter, baseReq({ maxTurns: 2 }), replaySpawn({ lines: ok(), lineDelayMs }));
      assert.equal(res.ok, true, `lineDelayMs ${lineDelayMs}: ${res.error}`);
      assert.equal(res.text, 'all done');
    }
  });

  test(name('a cap stop is budget even when stderr looks transient'), async () => {
    if (!adapter.parser(baseReq()).progress) return;
    const res = await spawnSession(adapter, baseReq({ maxTokens: 1000 }), replaySpawn({ lines: ok(), lineDelayMs: 5, hang: true, stderr: 'warn: 429 rate limit, retrying\n' }));
    assert.equal(res.errorClass, 'budget');
  });
}
