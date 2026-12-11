import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costOf, PRICES, priceFor, type Price } from '../src/runtimes/prices.ts';
import { fromSubsetUsage } from '../src/runtimes/usage.ts';

const P: Price = { inputPerM: 1, outputPerM: 2, cacheReadPerM: 0.1, cacheWritePerM: 1.25, source: 'test', checkedAt: '2026-12-10' };

test('costOf: per-million prices over all four token kinds', () => {
  assert.equal(costOf({ inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 }, P), 4.35);
});

test('costOf: rounds to 6 decimals', () => {
  assert.equal(costOf({ inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, { ...P, inputPerM: 0.3 }), 0);
  assert.equal(costOf({ inputTokens: 7, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, { ...P, inputPerM: 1 }), 0.000007);
});

test('priceFor: looks up runtime and model, undefined when missing', () => {
  const table = { fake: { m: P } };
  assert.equal(priceFor('fake', 'm', table), P);
  assert.equal(priceFor('fake', 'other', table), undefined);
  assert.equal(priceFor('claude-code', 'm', table), undefined);
  assert.equal(priceFor('fake', 'toString', table), undefined);
});

test('PRICES ships no claude-code entries (Claude reports its own cost)', () => {
  assert.equal(PRICES['claude-code'], undefined);
});

test('fromSubsetUsage: cached is a subset of input', () => {
  assert.deepEqual(fromSubsetUsage({ input: 100, output: 20, cached: 60 }), { inputTokens: 40, outputTokens: 20, cacheReadTokens: 60, cacheWriteTokens: 0 });
});

test('fromSubsetUsage: cached above input is clamped, no negatives', () => {
  assert.deepEqual(fromSubsetUsage({ input: 10, cached: 50 }), { inputTokens: 0, outputTokens: 0, cacheReadTokens: 10, cacheWriteTokens: 0 });
});

test('fromSubsetUsage: non-numbers count as zero, never NaN', () => {
  const u = fromSubsetUsage({ input: 'x', output: NaN, cached: -5, cacheWrite: null });
  assert.deepEqual(u, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
});
