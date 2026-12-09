// Model-agnostic roles: harness config may name a tier (strong, balanced, fast) instead of a model.
// A tier resolves to a concrete model id through the capability table for a provider.
// Any other string is treated as a literal model name and passed through unchanged.

import type { Role } from './types.ts';

export type Tier = 'strong' | 'balanced' | 'fast';
export const TIERS: Tier[] = ['strong', 'balanced', 'fast'];
export const DEFAULT_PROVIDER = 'anthropic';

export interface Capability {
  model: string;
  contextTokens: number;
  cacheMinTokens: number;
}

// Context and cache figures are approximate and must be re-checked against provider docs.
// Prices are deliberately absent. Add them only from the provider's published price list.
// Keyed by runtime id (W8). `known` lists literal model names that belong to the runtime.
export interface RuntimeModels {
  tiers: Record<Tier, Capability>;
  known: string[];
}

export const RUNTIME_MODELS: Record<string, RuntimeModels> = {
  'claude-code': {
    tiers: {
      strong: { model: 'opus', contextTokens: 200_000, cacheMinTokens: 1024 },
      balanced: { model: 'sonnet', contextTokens: 200_000, cacheMinTokens: 1024 },
      fast: { model: 'haiku', contextTokens: 200_000, cacheMinTokens: 2048 },
    },
    known: ['opus', 'sonnet', 'haiku'],
  },
};

// Legacy provider names (harness and project `provider` keys) and the runtime they mean.
export const PROVIDER_ALIASES: Record<string, string> = { anthropic: 'claude-code', claude: 'claude-code' };

// Tier tables by provider name, kept for existing callers: the legacy `anthropic` key and the runtime id.
export const CAPABILITIES: Record<string, Record<Tier, Capability>> = {
  anthropic: RUNTIME_MODELS['claude-code'].tiers,
  'claude-code': RUNTIME_MODELS['claude-code'].tiers,
};

// The runtime a literal model name belongs to, or undefined when no runtime claims it.
export function runtimeForModel(name: string, table: Record<string, RuntimeModels> = RUNTIME_MODELS): string | undefined {
  for (const [id, m] of Object.entries(table)) if (m.known.includes(name)) return id;
  if (name.startsWith('claude-') && Object.hasOwn(table, 'claude-code')) return 'claude-code';
  return undefined;
}

export function isTier(v: unknown): v is Tier {
  return typeof v === 'string' && (TIERS as string[]).includes(v);
}

export function resolveModel(value: string, provider = DEFAULT_PROVIDER, table = CAPABILITIES): string {
  if (!isTier(value)) return value;
  const key = Object.hasOwn(table, provider) ? provider : Object.hasOwn(PROVIDER_ALIASES, provider) ? PROVIDER_ALIASES[provider] : undefined;
  const caps = key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
  if (!caps) throw new Error(`Unknown provider "${provider}" for tier "${value}". Known providers: ${Object.keys(table).join(', ')}`);
  return caps[value].model;
}

export function resolveModels(models: Record<Role, string>, provider = DEFAULT_PROVIDER, table = CAPABILITIES): Record<Role, string> {
  const out = {} as Record<Role, string>;
  for (const role of Object.keys(models) as Role[]) out[role] = resolveModel(models[role], provider, table);
  return out;
}
