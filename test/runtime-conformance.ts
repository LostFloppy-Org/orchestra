// Conformance suite every runtime adapter must pass (W8, spec "Testing"). Fixtures replay through an
// injected spawn, so no real CLI runs. Each runtime's ok.jsonl describes the same session.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentRequest } from '../src/agent.ts';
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
}
