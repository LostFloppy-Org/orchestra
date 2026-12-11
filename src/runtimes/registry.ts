// Runtime registry (W8 phase 3): the adapters Orchestra ships, in default preference order (spec section 2).
// "auto" in runtimes.order means this order, filtered to the adapters that exist. claude-code first keeps
// Claude-only and Claude-first hosts unchanged.

import { claudeCode } from './claude-code.ts';
import type { RuntimeAdapter, RuntimeId } from './types.ts';

export const DEFAULT_ORDER = ['claude-code', 'codex', 'gemini', 'opencode'];

// Codex arrives in phase 4, Gemini and OpenCode in phase 6.
export function productionAdapters(): RuntimeAdapter[] {
  return [claudeCode];
}

export function adapterMap(list: RuntimeAdapter[]): Partial<Record<RuntimeId, RuntimeAdapter>> {
  return Object.fromEntries(list.map((a) => [a.id, a]));
}
