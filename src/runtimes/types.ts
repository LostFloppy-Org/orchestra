// Runtime adapter contract (W8). A runtime is an agent CLI that runs one session (tool loop plus model):
// Claude Code today, others later. Not to be confused with a harness, which is Orchestra's own versioned
// prompts and config (harness/vN). An adapter owns one CLI's argv and output parsing; process lifecycle
// (spawn, timeout, log file, exit handling) is shared in session.ts.

import type { AgentRequest, AgentResult } from '../agent.ts';

export type RuntimeId = 'claude-code';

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
}

export interface RuntimeAdapter {
  id: RuntimeId;
  binary: string; // also the name used in error text
  vendorFamily: string;
  capabilities: RuntimeCapabilities;
  argv(req: AgentRequest): string[]; // inner argv, binary first
  parser(req: AgentRequest): StreamParser;
}
