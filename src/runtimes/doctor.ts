// `orchestra doctor` and `orchestra init` from runtime detection (W8 phase 3, spec sections 2, 8 and 12).
// Pure: callers run detection and probes and pass the results in.

import type { PriceTable } from './prices.ts';
import { DEFAULT_ORDER } from './registry.ts';
import type { RouterConfig } from './router.ts';
import { selectRuntimes } from './select.ts';
import type { DetectResult, DetectStatus, RuntimeAdapter } from './types.ts';

const STALE_DAYS = 90;
const DAY_MS = 86_400_000;
const usable = (s: DetectStatus) => s === 'available' || s === 'unknown-auth';
const mark = (s: DetectStatus) => (s === 'available' ? '✓' : s === 'unknown-auth' ? '·' : '✗');

function costLabel(a: RuntimeAdapter, prices: PriceTable): 'reports cost' | 'priced' | 'unpriced' {
  if (a.capabilities.reportsCost) return 'reports cost';
  const entries = prices[a.id];
  return entries && Object.keys(entries).length ? 'priced' : 'unpriced';
}

export function doctorReport(input: { adapters: RuntimeAdapter[]; detected: DetectResult[]; cfg: RouterConfig; prices: PriceTable; now: Date; initialised: string | null }): { lines: string[]; ok: boolean } {
  const { adapters, detected, cfg, prices, now } = input;
  const lines: string[] = [];
  const byId = new Map(detected.map((d) => [d.runtime, d]));
  const pad = Math.max(...adapters.map((a) => a.id.length));
  for (const a of adapters) {
    const d = byId.get(a.id) ?? { runtime: a.id, status: 'absent' as const, checkedAt: '' };
    lines.push(`${mark(d.status)} ${a.id.padEnd(pad)}  ${d.status.padEnd(12)}  ${(d.version ?? '-').padEnd(9)}  guard ${a.capabilities.guard}  ${costLabel(a, prices)}`);
    const hint = a.fixHint(d);
    if (hint) lines.push(`  Fix: ${hint}`);
    if (usable(d.status) && d.probe) lines.push(`  probe ${d.probe.ok ? '✓' : '✗'} ${d.probe.detail}`);
  }

  let ok = false;
  try {
    const sel = selectRuntimes(cfg, detected, adapters);
    const probe = byId.get(sel.primary)?.probe;
    ok = probe?.ok === true;
    lines.push(`primary: ${sel.primary}${sel.fallback ? ` (configured ${sel.fallback.from} is ${sel.fallback.reason})` : ''}`);
    const primary = adapters.find((a) => a.id === sel.primary)!;
    if (costLabel(primary, prices) === 'unpriced') lines.push(`${sel.primary} sessions are unpriced: runBudgetUsd covers priced sessions only`);
  } catch (err) {
    lines.push(`✗ ${(err as Error).message}`);
  }

  for (const [runtime, models] of Object.entries(prices)) {
    for (const [model, p] of Object.entries(models ?? {})) {
      const checked = Date.parse(p.checkedAt);
      if (!Number.isFinite(checked) || now.getTime() - checked > STALE_DAYS * DAY_MS) lines.push(`price entry ${runtime}:${model} checked ${p.checkedAt} is older than ${STALE_DAYS} days; recheck ${p.source}`);
    }
  }

  lines.push(input.initialised ? `✓ initialised at ${input.initialised}` : '· not initialised in this repo (orchestra init)');
  return { lines, ok };
}

// What `orchestra init` writes to config.runtimes: the usable runtimes in default preference order, or
// "auto" when none is usable yet (Orchestra can be set up before a CLI is installed or logged in).
export function initRuntimes(detected: DetectResult[], adapters: RuntimeAdapter[]): { runtimes: { order: string[] | 'auto' }; lines: string[] } {
  const ok = DEFAULT_ORDER
    .map((id) => ({ a: adapters.find((x) => x.id === id), d: detected.find((x) => x.runtime === id) }))
    .filter((x) => x.a && x.d && usable(x.d.status) && x.a.capabilities.writeTools);
  // Confirmed auth first, as at run start.
  ok.sort((x, y) => Number(y.d!.status === 'available') - Number(x.d!.status === 'available'));
  if (ok.length) {
    const why = ok.map((x) => `${x.a!.id} ${x.d!.status === 'available' ? 'detected and logged in' : 'detected, auth unknown'}`).join('; ');
    return { runtimes: { order: ok.map((x) => x.a!.id) }, lines: [`runtimes     ${ok.map((x) => x.a!.id).join(', ')} (${why})`] };
  }
  const lines = ['runtimes     auto (no usable runtime detected yet)'];
  for (const a of adapters) {
    const hint = a.fixHint(detected.find((x) => x.runtime === a.id) ?? { runtime: a.id, status: 'absent', checkedAt: '' });
    if (hint) lines.push(`  Fix: ${hint}`);
  }
  return { runtimes: { order: 'auto' }, lines };
}
