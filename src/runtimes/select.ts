// Runtime selection at run start (W8 phase 3, spec sections 2 and 5): config intent plus the latest
// detection give the run's primary runtime. Pure, so it is tested without real CLIs.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_ORDER } from './registry.ts';
import { configuredOrder, type RouterConfig } from './router.ts';
import type { DetectResult, DetectStatus, RuntimeAdapter, RuntimeId } from './types.ts';

export interface Selection {
  primary: RuntimeId;
  version?: string;
  order: RuntimeId[]; // usable runtimes, primary first
  skipped: { runtime: string; status: DetectStatus; hint?: string }[];
  fallback?: { from: RuntimeId; reason: DetectStatus }; // the configured first runtime was not used
}

const confirmed = (s: DetectStatus) => s === 'available';
const usableAuth = (s: DetectStatus) => s === 'available' || s === 'unknown-auth';

export function selectRuntimes(cfg: RouterConfig, detected: DetectResult[], adapters: RuntimeAdapter[]): Selection {
  const known = adapters.map((a) => a.id as string);
  const disabled = new Set(cfg.runtimes?.disabled ?? []);
  const wanted = configuredOrder(cfg, known, DEFAULT_ORDER).filter((id) => !disabled.has(id));
  const byId = new Map(adapters.map((a) => [a.id, a]));
  // A configured runtime that was not detected at all counts as absent.
  const result = (id: RuntimeId): DetectResult => detected.find((d) => d.runtime === id) ?? { runtime: id, status: 'absent', checkedAt: '' };

  const skipped: Selection['skipped'] = [];
  const usable: DetectResult[] = [];
  for (const id of wanted) {
    const d = result(id);
    const a = byId.get(id)!;
    if (!usableAuth(d.status)) skipped.push({ runtime: id, status: d.status, ...(a.fixHint(d) ? { hint: a.fixHint(d) } : {}) });
    else if (!a.capabilities.writeTools) skipped.push({ runtime: id, status: d.status, hint: `${id} cannot act as a worker (no write tools)` });
    else usable.push(d);
  }
  // Confirmed auth first, then unknown-auth (spec section 5), each in configured order.
  const order = [...usable.filter((d) => confirmed(d.status)), ...usable.filter((d) => !confirmed(d.status))];
  if (!order.length) {
    const hints = skipped.map((s) => `${s.runtime} ${s.status}${s.hint ? `: ${s.hint}` : ''}`);
    throw new Error(`no usable runtime. ${hints.length ? hints.join('; ') : 'every runtime is disabled in runtimes.disabled'}`);
  }
  const first = order[0];
  const from = wanted[0] as RuntimeId;
  return {
    primary: first.runtime,
    ...(first.version ? { version: first.version } : {}),
    order: order.map((d) => d.runtime),
    skipped,
    ...(from !== first.runtime ? { fallback: { from, reason: result(from).status } } : {}),
  };
}

const SNAPSHOT = 'runtimes.detected.json';
const STATUSES = new Set(['available', 'logged-out', 'unknown-auth', 'too-old', 'absent']);

// Machine-written; a corrupt or hand-edited file reads as undefined so callers detect again.
export function readSnapshot(dir: string): DetectResult[] | undefined {
  const p = join(dir, SNAPSHOT);
  if (!existsSync(p)) return undefined;
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    if (j?.version !== 1 || !Array.isArray(j.results)) return undefined;
    const ok = j.results.every((r: any) => r && typeof r.runtime === 'string' && STATUSES.has(r.status) && typeof r.checkedAt === 'string');
    return ok ? j.results : undefined;
  } catch {
    return undefined;
  }
}

export function writeSnapshot(dir: string, results: DetectResult[]): void {
  writeFileSync(join(dir, SNAPSHOT), JSON.stringify({ version: 1, results }, null, 2) + '\n');
}
