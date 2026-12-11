// Runtime detection helpers (W8 phase 3, spec section 2). Adapters own their own detect(); this module
// holds the shared pieces: version parsing and comparison, and the real (spawning) dependencies.

import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { DetectDeps, DetectResult, RuntimeAdapter } from './types.ts';

// First dotted number in a --version line: '2.1.345 (Claude Code)' -> '2.1.345'.
export function parseVersion(out: string): string | undefined {
  return /\d+(?:\.\d+)+/.exec(out)?.[0];
}

// Numeric, part by part; missing parts count as 0, so '2.1' equals '2.1.0'.
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

function which(cmd: string, env: Record<string, string | undefined>): string | undefined {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, cmd);
    try {
      if (existsSync(p) && statSync(p).isFile()) return p;
    } catch {
      // Unreadable PATH entry: skip it, as a shell would.
    }
  }
  return undefined;
}

export function realDetectDeps(env: Record<string, string | undefined> = process.env): DetectDeps {
  return {
    which: (cmd) => which(cmd, env),
    exec: (cmd, args, timeoutMs) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs, env: env as NodeJS.ProcessEnv });
      return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    env,
    now: () => new Date(),
  };
}

export function detectAll(adapters: RuntimeAdapter[], deps: DetectDeps): DetectResult[] {
  return adapters.map((a) => a.detect(deps));
}
