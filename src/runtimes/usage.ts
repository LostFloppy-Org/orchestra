// Token usage normalization (spec section 8). Orchestra stores Anthropic's split, where cache-read tokens
// are separate from input tokens. OpenAI-style APIs report cached tokens as a subset of input, so adapters
// for those runtimes convert with fromSubsetUsage before cacheReadShare or pricing sees the numbers.

import type { Usage } from '../agent.ts';

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

export function fromSubsetUsage(u: { input?: unknown; output?: unknown; cached?: unknown; cacheWrite?: unknown }): Usage {
  const input = num(u.input);
  const cached = Math.min(num(u.cached), input);
  return { inputTokens: input - cached, outputTokens: num(u.output), cacheReadTokens: cached, cacheWriteTokens: num(u.cacheWrite) };
}

export function addUsage(a: Usage | undefined, b: Usage): Usage {
  if (!a) return { ...b };
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}
