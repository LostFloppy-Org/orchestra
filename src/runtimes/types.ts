// Runtime adapter contract (W8). A runtime is an agent CLI that runs one session (tool loop plus model):
// Claude Code today, others later. Not to be confused with a harness, which is Orchestra's own versioned
// prompts and config (harness/vN). An adapter owns one CLI's argv and output parsing; process lifecycle
// (spawn, timeout, log file, exit handling) is shared in session.ts.

import type { AgentRequest, AgentResult, Usage } from '../agent.ts';

export type RuntimeId = 'claude-code' | 'fake';

// Why a session failed (spec section 6). Decides retries now and failover from phase 5.
export type ErrorClass = 'unavailable' | 'transient' | 'auth' | 'budget' | 'context_overflow' | 'refusal' | 'bad_output' | 'crash';

// What the session loop knows about a failed session, handed to the adapter's classifyError.
export interface RawExit {
  error: string; // the AgentResult error text
  code: number | null;
  signal: string | null;
  stderr: string;
  spawnFailed: boolean; // the child emitted 'error' (binary missing, not executable)
  timedOut: boolean;
  sawResult: boolean; // the parser produced a result event
}

export interface RuntimeCapabilities {
  guard: 'hook' | 'policy' | 'none'; // how guard.decide() is enforced for this runtime
  structuredOutput: 'native' | 'prompted';
  budgetCap: boolean; // the runtime stops itself at a dollar cap
  turnCap: boolean;
  reportsCost: boolean; // else Orchestra prices tokens
  reportsTokens: boolean;
  toolRestriction: boolean; // can limit a session to read-only tools
  writeTools: boolean; // can act as a worker
  sandboxes: Array<'srt' | 'docker' | 'native'>;
  egressHosts: string[]; // model API hosts, for sandbox allow-lists
  envNames: RegExp; // credential env vars the runtime needs
}

// Incremental parser for one session's stdout. The session loop splits lines and feeds them in order.
export interface StreamParser {
  line(line: string): void;
  result(): Omit<AgentResult, 'durationMs'> | null; // null: no result event seen
  lastText(): string;
  // Running totals so far, for runtimes whose caps Orchestra enforces (no native budget or turn cap).
  progress?(): { turns: number; usage?: Usage };
}

// Detection (spec section 2): PATH lookup, --version and a local auth check. Never a model call.
export type DetectStatus = 'available' | 'logged-out' | 'unknown-auth' | 'too-old' | 'absent';

export interface ProbeResult {
  ok: boolean;
  detail: string;
  at: string; // ISO time
}

export interface DetectResult {
  runtime: RuntimeId;
  status: DetectStatus;
  path?: string;
  version?: string;
  checkedAt: string; // ISO time
  detail?: string;
  probe?: ProbeResult; // last `orchestra doctor` probe, kept while runtime and version match
}

// Injected so tests never run real CLIs. exec returns status null on timeout or spawn failure.
export interface DetectDeps {
  which(cmd: string): string | undefined;
  exec(cmd: string, args: string[], timeoutMs: number): { status: number | null; stdout: string; stderr: string };
  env: Record<string, string | undefined>;
  now(): Date;
}

export interface RuntimeAdapter {
  id: RuntimeId;
  binary: string; // also the name used in error text
  vendorFamily: string;
  minVersion: string; // oldest version the adapter was verified against; older is 'too-old'
  capabilities: RuntimeCapabilities;
  detect(deps: DetectDeps): DetectResult; // sync, no network, no spend
  probe(deps: DetectDeps): ProbeResult; // doctor only: one tiny real call
  fixHint(d: DetectResult): string | undefined; // the command that fixes a non-available status
  argv(req: AgentRequest): string[]; // inner argv, binary first
  parser(req: AgentRequest): StreamParser;
  classifyError(raw: RawExit): ErrorClass;
}
