// Guard on every runtime (W8 phase 3, spec section 7). A runtime whose sessions call `orchestra guard` before
// each tool call (guard 'hook') runs as configured. Any other runtime runs only inside srt or docker, whose
// deny-read list covers the holdout and secrets: Orchestra turns one on by itself when the user picked none,
// and refuses when neither is installed. 'policy' counts as unguarded until a conformance test proves each
// deny rule fires on that runtime.

import type { RuntimeCapabilities } from './types.ts';

type Backend = 'srt' | 'claude' | 'docker' | null;

export function guardSandbox(
  runtime: string,
  guard: RuntimeCapabilities['guard'],
  chosen: Backend,
  probe: { srt: boolean; docker?: boolean; reason: string },
): { backend: Backend; log?: string } | { refuse: string } {
  if (guard === 'hook') return { backend: chosen };
  if (chosen === 'srt' || chosen === 'docker') return { backend: chosen };
  if (chosen === 'claude') return { refuse: `${runtime} has no verified guard, and Claude Code's sandbox only guards claude-code. Use --sandbox srt or --sandbox docker.` };
  const pick = probe.srt ? 'srt' : probe.docker ? 'docker' : null;
  if (!pick) return { refuse: `${runtime} has no verified guard, so Orchestra needs srt or docker to protect the holdout and secrets. Install srt (sandbox-runtime) or docker, or switch runtime.` };
  return { backend: pick, log: `orchestra: ${runtime} has no verified guard; running sessions inside ${pick}` };
}
