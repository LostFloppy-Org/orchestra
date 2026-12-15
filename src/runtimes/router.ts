// Runtime router (W8): every agent session goes through here. It picks the runtime from config, applies
// the controls Orchestra owns for runtimes that lack them, and hands the request to that runtime's runner.
// Per-role routing and failover come in phase 5 (docs/superpowers/specs/2026-12-09-w8-cross-runtime-design.md,
// section 5).

import { extractJson, type AgentRequest, type AgentResult, type Runner } from '../agent.ts';
import { PROVIDER_ALIASES } from '../models.ts';
import { PRICES, priceFor, type PriceTable } from './prices.ts';
import { adapterMap, DEFAULT_ORDER, productionAdapters } from './registry.ts';
import { validate } from './schema.ts';
import type { Selection } from './select.ts';
import type { RuntimeAdapter, RuntimeId } from './types.ts';
import { addUsage } from './usage.ts';

export interface RuntimeRouter {
  primary: RuntimeId;
  version?: string; // detected version of the primary, when known
  fallback?: { from: RuntimeId; reason: string }; // the configured first runtime was not usable at run start
  run(req: AgentRequest): Promise<AgentResult>;
}

// A router's run function, mapped back to how it was built, so a caller handed a routed runner (the conductor)
// does not wrap it in a second router, which would apply retries and the schema prompt twice.
const ROUTERS = new WeakMap<Runner, { router: RuntimeRouter; rebuild(cfg: RouterConfig): RuntimeRouter }>();
export function routerOf(run: Runner): RuntimeRouter | undefined {
  return ROUTERS.get(run)?.router;
}

// The same runners, adapters and run-start selection under another config: the conductor rebuilds with its
// own store's config (a bench arm writes its own), so per-store keys such as runtimes.retries and
// budgets.unpriced apply. Undefined for a plain runner.
export function rerouteFor(run: Runner, cfg: RouterConfig): RuntimeRouter | undefined {
  return ROUTERS.get(run)?.rebuild(cfg);
}

export interface RouterConfig {
  provider?: string; // legacy key: 'claude'
  runtimes?: { order?: string[] | 'auto'; disabled?: string[]; retries?: boolean | Partial<Record<string, boolean>> };
  budgets?: { unpriced?: Partial<UnpricedCaps> };
  inheritMcp?: boolean; // let sessions load the user's and the repo's MCP servers
}

export interface UnpricedCaps {
  maxTurns: number;
  maxTokens: number;
}

// Per-session caps for sessions whose cost is unknown (spec Q3): they cannot be held to a dollar cap.
export const UNPRICED_DEFAULTS: UnpricedCaps = { maxTurns: 40, maxTokens: 2_000_000 };

export interface RouterOptions {
  prices?: PriceTable;
  sleep?: (ms: number) => Promise<void>; // injectable for tests
  backoffMs?: number[]; // wait before retry 1, 2
  selection?: Selection; // run-start runtime selection (detection); without it the primary comes from config alone
}

const MAX_RETRIES = 2;
const MIN_RETRY_USD = 0.01;

type Adapters = Partial<Record<RuntimeId, RuntimeAdapter>>;
const DEFAULT_ADAPTERS = (): Adapters => adapterMap(productionAdapters());

function toRuntime(name: string, known: string[]): RuntimeId {
  const id = Object.hasOwn(PROVIDER_ALIASES, name) ? PROVIDER_ALIASES[name] : name;
  if (!known.includes(id)) throw new Error(`unknown model provider "${name}" (supported: claude, ${known.join(', ')})`);
  return id as RuntimeId;
}

// Configured runtime order: `runtimes.order` (a list, or "auto" for the default preference order), else the
// legacy `provider` key, else "auto". Unknown names throw the long-standing provider error.
export function configuredOrder(cfg: RouterConfig, known: string[] = ['claude-code'], auto: string[] = DEFAULT_ORDER): RuntimeId[] {
  const order = cfg.runtimes?.order;
  if (order !== undefined && order !== 'auto' && !Array.isArray(order)) throw new Error('runtimes.order must be a list of runtime names, for example ["claude-code"], or "auto"');
  if (Array.isArray(order) && order.length) return order.map((n) => toRuntime(n, known));
  if (order !== 'auto' && cfg.provider !== undefined) return [toRuntime(cfg.provider, known)];
  const ids = auto.filter((id) => known.includes(id)) as RuntimeId[];
  return ids.length ? ids : ['claude-code'];
}

// Primary runtime from config alone (no detection): the first configured runtime.
export function primaryRuntime(cfg: RouterConfig, known: string[] = ['claude-code']): RuntimeId {
  return configuredOrder(cfg, known)[0];
}

// The new retries (transient, schema repair) are off by default on claude-code so a Claude-only host keeps
// today's behaviour and cost, and on by default for other runtimes. runtimes.retries overrides either way.
export function retriesOn(cfg: RouterConfig, id: RuntimeId): boolean {
  const r = cfg.runtimes?.retries;
  if (typeof r === 'boolean') return r;
  if (r && typeof r === 'object' && Object.hasOwn(r, id) && typeof r[id] === 'boolean') return r[id] as boolean;
  return id !== 'claude-code';
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const MIN_RETRY_MS = 1000;

// A follow-up session (transient retry or schema repair) gets only what the earlier sessions left of the
// request's dollars, turns, tokens and time, so one conductor call stays inside its original caps.
// Undefined when too little is left to be worth a session.
function remaining(req: AgentRequest, spent: AgentResult): AgentRequest | undefined {
  const next = { ...req, budgetUsd: round6(req.budgetUsd - spent.costUsd) };
  if (next.budgetUsd < MIN_RETRY_USD) return undefined;
  if (req.maxTurns !== undefined) {
    next.maxTurns = req.maxTurns - spent.turns;
    if (next.maxTurns < 1) return undefined;
  }
  if (req.maxTokens !== undefined) {
    const u = spent.usage;
    next.maxTokens = req.maxTokens - (u ? u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens : 0);
    if (next.maxTokens <= 0) return undefined;
  }
  if (req.timeoutMs !== undefined) {
    next.timeoutMs = req.timeoutMs - spent.durationMs;
    if (next.timeoutMs < MIN_RETRY_MS) return undefined;
  }
  return next;
}

// Two sessions that answer one request: the later one's answer, both sessions' spend.
export function combine(a: AgentResult, b: AgentResult): AgentResult {
  const toolCounts = a.toolCounts || b.toolCounts ? { ...(a.toolCounts ?? {}) } : undefined;
  for (const [k, n] of Object.entries(b.toolCounts ?? {})) toolCounts![k] = (toolCounts![k] ?? 0) + n;
  const usage = a.usage ? (b.usage ? addUsage(a.usage, b.usage) : a.usage) : b.usage;
  return {
    ...b,
    costUsd: round6(a.costUsd + b.costUsd),
    turns: a.turns + b.turns,
    durationMs: a.durationMs + b.durationMs,
    ...(usage ? { usage } : {}),
    ...(toolCounts ? { toolCounts } : {}),
    ...(a.unpriced || b.unpriced ? { unpriced: true as const } : {}),
  };
}

const schemaPrompt = (schema: object) => `\n\nReply with one JSON object that matches this JSON schema, and put nothing after it:\n${JSON.stringify(schema)}`;
const repairPrompt = (errors: string[]) => `\n\nYour JSON failed: ${errors.slice(0, 5).join('; ')}. Reply again with only the corrected JSON object.`;

function schemaErrors(res: AgentResult, schema: object): string[] {
  return res.structured === undefined ? ['$: no JSON object found'] : validate(res.structured, schema);
}

export function createRouter(cfg: RouterConfig, runners: Partial<Record<RuntimeId, Runner>>, adapters: Adapters = DEFAULT_ADAPTERS(), opts: RouterOptions = {}): RuntimeRouter {
  const primary = opts.selection?.primary ?? primaryRuntime(cfg, Object.keys(adapters));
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

  const retries = retriesOn(cfg, primary);
  const prompted = adapter.capabilities.structuredOutput === 'prompted';

  // Runtimes without native schema output answer in text; the JSON is taken from it.
  const structure = (res: AgentResult): AgentResult => {
    if (!prompted || !res.ok || res.structured !== undefined) return res;
    const json = extractJson(res);
    return json === undefined ? res : { ...res, structured: json };
  };

  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const backoff = opts.backoffMs ?? [1000, 4000];

  // Transient failures (429, overloaded, timeout) are retried on the same runtime, at most twice, each
  // retry inside what is left of the session's budget so the conductor's reservation still holds.
  const once = async (req: AgentRequest): Promise<AgentResult> => {
    const first = await runner(req);
    let last = first;
    let total = first;
    let n = 0;
    while (retries && !last.ok && last.errorClass === 'transient' && n < MAX_RETRIES) {
      const next = remaining(req, total);
      if (!next) break;
      await sleep(backoff[Math.min(n, backoff.length - 1)] ?? 0);
      n += 1;
      last = await runner(next);
      total = combine(total, last);
    }
    return n ? { ...total, retries: n } : first;
  };

  const run = async (original: AgentRequest): Promise<AgentResult> => {
    let req = capped(cfg.inheritMcp ? { ...original, inheritMcp: true } : original);
    if (!req.schema) return once(req);
    if (prompted) req = { ...req, prompt: req.prompt + schemaPrompt(req.schema) };
    const first = structure(await once(req));
    if (!retries || !first.ok) return first;
    const errors = schemaErrors(first, req.schema);
    if (!errors.length) return first;
    // One repair session, inside what is left of this session's dollars, turns, tokens and time.
    const next = remaining(req, first);
    if (!next) return { ...first, schemaErrors: errors, errorClass: 'bad_output' };
    const second = structure(await once({ ...next, prompt: req.prompt + repairPrompt(errors) }));
    const both = combine(first, second);
    if (!second.ok) return both;
    const still = schemaErrors(second, req.schema);
    return still.length ? { ...both, schemaErrors: still, errorClass: 'bad_output' } : both;
  };

  const router: RuntimeRouter = {
    primary,
    ...(opts.selection?.version ? { version: opts.selection.version } : {}),
    ...(opts.selection?.fallback ? { fallback: opts.selection.fallback } : {}),
    run,
  };
  ROUTERS.set(run, { router, rebuild: (next) => createRouter(next, runners, adapters, opts) });
  return router;
}
