// Runtime router (W8): every agent session goes through here. It picks the runtime from config and hands
// the request to that runtime's runner. Phase 1 has one runtime (claude-code); per-role routing and
// failover come in later phases (docs/superpowers/specs/2026-12-09-w8-cross-runtime-design.md, section 5).

import type { AgentRequest, AgentResult, Runner } from '../agent.ts';
import { PROVIDER_ALIASES } from '../models.ts';
import type { RuntimeId } from './types.ts';

const RUNTIMES: RuntimeId[] = ['claude-code'];

export interface RuntimeRouter {
  primary: RuntimeId;
  run(req: AgentRequest): Promise<AgentResult>;
}

export interface RouterConfig {
  provider?: string; // legacy key: 'claude'
  runtimes?: { order?: string[] };
}

function toRuntime(name: string): RuntimeId {
  const id = Object.hasOwn(PROVIDER_ALIASES, name) ? PROVIDER_ALIASES[name] : name;
  if (!(RUNTIMES as string[]).includes(id)) throw new Error(`unknown model provider "${name}" (supported: claude, ${RUNTIMES.join(', ')})`);
  return id as RuntimeId;
}

// Primary runtime: `runtimes.order[0]` if set, else the legacy `provider` key, else claude-code.
export function primaryRuntime(cfg: RouterConfig): RuntimeId {
  const order = cfg.runtimes?.order;
  if (order !== undefined && !Array.isArray(order)) throw new Error('runtimes.order must be a list of runtime names, for example ["claude-code"]');
  const first = order?.[0];
  if (first !== undefined) return toRuntime(first);
  if (cfg.provider !== undefined) return toRuntime(cfg.provider);
  return 'claude-code';
}

export function createRouter(cfg: RouterConfig, runners: Partial<Record<RuntimeId, Runner>>): RuntimeRouter {
  const primary = primaryRuntime(cfg);
  const runner = runners[primary];
  if (!runner) throw new Error(`no runner for runtime "${primary}"`);
  return { primary, run: (req) => runner(req) };
}
