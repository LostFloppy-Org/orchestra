// Agent sessions: the request and result contract every runtime shares, plus the Claude Code entry points
// kept for existing callers. Runtime adapters live in src/runtimes/ (W8); Claude Code is runtimes/claude-code.ts.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { containerEnvNames, dockerArgs, hostUser, DEFAULT_IMAGE } from './container.ts';
import { claudeCode } from './runtimes/claude-code.ts';
import { spawnSession } from './runtimes/session.ts';
import type { ErrorClass } from './runtimes/types.ts';
import { srtArgs, srtSandboxSettings, type SandboxPolicy } from './sandbox.ts';
import type { Role, WorkerOutcome } from './types.ts';

// Opt-in OS sandbox for one agent call. 'srt' wraps the claude command and reads a settings file we
// write outside the worker-writable tree (settingsDir); 'claude' passes the sandbox block inline in
// --settings. Nothing is written into the worktree, so the worker cannot persist settings across
// calls and a judge session in the same worktree does not auto-load the worker sandbox.
export interface AgentSandbox {
  policy: SandboxPolicy;
  backend: 'srt' | 'claude' | 'docker';
  docker?: { image?: string; gvisor?: boolean; network?: string }; // docker backend only
  settingsDir?: string; // srt only: a directory the worker cannot write to; defaults to a fresh temp dir
}

export interface AgentRequest {
  role: Role;
  prompt: string;
  system: string;
  cwd: string;
  model: string;
  budgetUsd: number;
  maxTurns?: number; // hard turn cap for the session (W6.5); absent: no --max-turns flag
  maxTokens?: number; // W8: Orchestra stops the session once input, output and cache tokens reach this; absent: no cap
  schema?: object;
  tools?: string[]; // restrict the built-in tool set (read-only roles)
  allowedTools?: string[];
  disallowedTools?: string[];
  permissionMode?: string;
  inheritMcp?: boolean; // absent: claude sessions load no MCP servers (--strict-mcp-config)
  logFile?: string;
  timeoutMs?: number;
  meta?: { task?: string; attempt?: number; run?: string; variant?: 'a' | 'b' | `s${number}` }; // a/b: contrastive pair, sN: best-of-n sample
  onAction?: (action: string) => void;
  sandbox?: AgentSandbox; // absent: spawn exactly as before
  env?: Record<string, string | undefined>; // absent: process.env
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export { parseUsage, summarizeTool } from './runtimes/claude-code.ts';

export interface AgentResult {
  ok: boolean;
  text: string;
  structured?: unknown;
  costUsd: number;
  turns: number;
  durationMs: number;
  error?: string;
  usage?: Usage;
  toolCounts?: Record<string, number>; // tool_use blocks by tool name
  errorClass?: ErrorClass; // set on every failed session by the session loop (W8)
  retries?: number; // transient retries the router made; costUsd, turns and usage include them (W8)
  schemaErrors?: string[]; // structured output still failed its schema after the repair retry (W8)
  unpriced?: true; // the runtime reports no cost and the price table has no entry: costUsd is 0 and means n/a (W8)
}

export type Runner = (req: AgentRequest) => Promise<AgentResult>;

// The `claude` argv for a request, without the binary.
export function buildArgs(req: AgentRequest): string[] {
  return claudeCode.argv(req).slice(1);
}

// Fresh srt settings file from the policy, outside the worktree. Never merged with existing content.
export function writeSrtSettings(cwd: string, policy: SandboxPolicy, settingsDir?: string): string {
  const dir = settingsDir ?? mkdtempSync(join(tmpdir(), 'orchestra-srt-'));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `srt-${createHash('sha1').update(cwd).digest('hex').slice(0, 12)}.json`);
  writeFileSync(file, JSON.stringify(srtSandboxSettings(policy), null, 2) + '\n');
  return file;
}

export type SpawnFn = typeof spawn;

// The command and args to spawn for a request. Without a sandbox this is plain `claude`.
export function buildCommand(req: AgentRequest): { command: string; args: string[] } {
  return wrapCommand(req.sandbox, req.cwd, req.env, claudeCode.argv(req));
}

// Wraps an inner argv the way a worker's `claude` argv is wrapped for its sandbox backend. Shared with
// the sandbox pre-flight probe, so the probe exercises the same docker and srt assembly workers get.
// The claude backend has no outer wrapper: its sandbox block rides inside the inner argv's --settings.
export function wrapCommand(sandbox: AgentSandbox | undefined, cwd: string, env: AgentRequest['env'], inner: string[]): { command: string; args: string[] } {
  const [program, ...innerArgs] = inner;
  if (sandbox?.backend === 'docker') {
    const { policy, docker } = sandbox;
    const [command, ...rest] = dockerArgs({
      worktree: cwd,
      tmpDir: policy.write.allow[1],
      image: docker?.image ?? DEFAULT_IMAGE,
      envNames: containerEnvNames(env ?? {}),
      gitCommonDir: policy.gitCommonDir,
      gvisor: docker?.gvisor,
      network: docker?.network,
      user: hostUser(),
    });
    return { command, args: [...rest, ...inner] };
  }
  if (sandbox?.backend === 'srt') {
    const settings = writeSrtSettings(cwd, sandbox.policy, sandbox.settingsDir);
    const [command, ...rest] = srtArgs(sandbox.policy, settings, program, innerArgs);
    return { command, args: rest };
  }
  return { command: program, args: innerArgs };
}

// The runtime bindings are read per call, not at load: agent.ts and src/runtimes/* import each other, and
// `claudeRunner` below is built at load, so touching them here would crash when a runtime module loads first.
export const makeClaudeRunner = (spawnFn: SpawnFn = spawn): Runner => (req) => spawnSession(claudeCode, req, spawnFn);

export const claudeRunner: Runner = makeClaudeRunner();

// Structured output fallback: if the schema path did not populate, try the last JSON object in text.
export function extractJson(res: AgentResult): unknown {
  if (res.structured !== undefined) return res.structured;
  const m = res.text.match(/\{[\s\S]*\}/);
  if (!m) return undefined;
  try {
    return JSON.parse(m[0]);
  } catch {
    return undefined;
  }
}

// Worker outcome: structured {outcome:'flag_for_human', reason} or a text line `FLAG_FOR_HUMAN: <reason>`.
export function parseWorkerOutcome(res: AgentResult): WorkerOutcome {
  const s = res.structured as { outcome?: unknown; reason?: unknown } | undefined;
  if (s && typeof s === 'object' && s.outcome === 'flag_for_human') {
    return { outcome: 'flag_for_human', reason: typeof s.reason === 'string' && s.reason.trim() ? s.reason.trim() : 'no reason given' };
  }
  const m = res.text.match(/^\s*FLAG_FOR_HUMAN:[ \t]*(.*)$/m);
  if (m) return { outcome: 'flag_for_human', reason: m[1].trim() || 'no reason given' };
  return { outcome: 'done' };
}

// Quick preflight used by `orchestra doctor`: is the CLI present and authenticated?
export function preflight(): { ok: boolean; detail: string } {
  const v = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  if (v.status !== 0) return { ok: false, detail: 'claude CLI not found on PATH' };
  const p = spawnSync(
    'claude',
    ['-p', 'Reply with OK', '--output-format', 'json', '--model', 'haiku', '--tools', '', '--setting-sources', 'project', '--no-session-persistence', '--max-budget-usd', '0.05'],
    { encoding: 'utf8', timeout: 90_000 },
  );
  try {
    const r = JSON.parse(p.stdout);
    if (r.is_error) return { ok: false, detail: `claude ${v.stdout.trim()}: ${r.result}` };
    return { ok: true, detail: `claude ${v.stdout.trim()}, headless auth OK` };
  } catch {
    return { ok: false, detail: `claude ${v.stdout.trim()}: unexpected output ${(p.stdout || p.stderr).slice(0, 200)}` };
  }
}
