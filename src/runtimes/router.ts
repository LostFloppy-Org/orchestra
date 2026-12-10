// Runtime router (W8): every agent session goes through here. It picks the runtime from config, applies
// the controls Orchestra owns for runtimes that lack them, and hands the request to that runtime's runner.
// Per-role routing and failover come in phase 5 (docs/superpowers/specs/2026-12-09-w8-cross-runtime-design.md,
// section 5).

import type { AgentRequest, AgentResult, Runner } from '../agent.ts';
import { PROVIDER_ALIASES } from '../models.ts';
import { claudeCode } from './claude-code.ts';
import { PRICES, priceFor, type PriceTable } from './prices.ts';
import type { RuntimeAdapter, RuntimeId } from './types.ts';

export interface RuntimeRouter {
  primary: RuntimeId;
  run(req: AgentRequest): Promise<AgentResult>;
}

export interface RouterConfig {
  provider?: string; // legacy key: 'claude'
  runtimes?: { order?: string[] };
  budgets?: { unpriced?: Partial<UnpricedCaps> };
}

export interface UnpricedCaps {
  maxTurns: number;
  maxTokens: number;
}

// Per-session caps for sessions whose cost is unknown (spec Q3): they cannot be held to a dollar cap.
export const UNPRICED_DEFAULTS: UnpricedCaps = { maxTurns: 40, maxTokens: 2_000_000 };

export interface RouterOptions {
  prices?: PriceTable;
}

type Adapters = Partial<Record<RuntimeId, RuntimeAdapter>>;
const DEFAULT_ADAPTERS = (): Adapters => ({ 'claude-code': claudeCode });

function toRuntime(name: string, known: string[]): RuntimeId {
  const id = Object.hasOwn(PROVIDER_ALIASES, name) ? PROVIDER_ALIASES[name] : name;
  if (!known.includes(id)) throw new Error(`unknown model provider "${name}" (supported: claude, ${known.join(', ')})`);
  return id as RuntimeId;
}

// Primary runtime: `runtimes.order[0]` if set, else the legacy `provider` key, else claude-code.
export function primaryRuntime(cfg: RouterConfig, known: string[] = ['claude-code']): RuntimeId {
  const order = cfg.runtimes?.order;
  if (order !== undefined && !Array.isArray(order)) throw new Error('runtimes.order must be a list of runtime names, for example ["claude-code"]');
  const first = order?.[0];
  if (first !== undefined) return toRuntime(first, known);
  if (cfg.provider !== undefined) return toRuntime(cfg.provider, known);
  return 'claude-code';
}

export function createRouter(cfg: RouterConfig, runners: Partial<Record<RuntimeId, Runner>>, adapters: Adapters = DEFAULT_ADAPTERS(), opts: RouterOptions = {}): RuntimeRouter {
  const primary = primaryRuntime(cfg, Object.keys(adapters));
  const runner = runners[primary];
  if (!runner) throw new Error(`no runner for runtime "${primary}"`);
  const adapter = adapters[primary]!;
  const prices = opts.prices ?? PRICES;
  const unpriced = { ...UNPRICED_DEFAULTS, ...(cfg.budgets?.unpriced ?? {}) };

  // A session the runtime does not price and the table cannot price gets turn and token caps instead.
  const capped = (req: AgentRequest): AgentRequest => {
    if (adapter.capabilities.reportsCost || priceFor(primary, req.model, prices)) return req;
    return { ...req, maxTurns: Math.min(req.maxTurns ?? Infinity, unpriced.maxTurns), maxTokens: unpriced.maxTokens };
  };

  return { primary, run: (req) => runner(capped(req)) };
}
