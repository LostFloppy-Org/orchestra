// Price table per (runtime, model), used when a runtime does not report its own cost (spec section 8).
// Every entry carries its source and the date it was checked. No entries ship yet: Claude Code reports
// its own cost, and the first priced runtime (Codex) arrives in phase 4 with sourced numbers.

import type { Usage } from '../agent.ts';
import type { RuntimeId } from './types.ts';

export interface Price {
  inputPerM: number; // USD per million tokens
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
  source: string; // URL the numbers came from
  checkedAt: string; // ISO date
}

export type PriceTable = Partial<Record<RuntimeId, Record<string, Price>>>;

export const PRICES: PriceTable = {};

export function priceFor(runtime: RuntimeId, model: string, table: PriceTable = PRICES): Price | undefined {
  const models = table[runtime];
  return models && Object.hasOwn(models, model) ? models[model] : undefined;
}

export function costOf(usage: Usage, price: Price): number {
  const usd =
    (usage.inputTokens * price.inputPerM +
      usage.outputTokens * price.outputPerM +
      usage.cacheReadTokens * price.cacheReadPerM +
      usage.cacheWriteTokens * price.cacheWritePerM) /
    1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}
