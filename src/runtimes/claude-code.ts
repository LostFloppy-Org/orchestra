// Claude Code runtime: one call = one fresh `claude -p` session, streamed as JSON.
// Fresh context per unit of work is deliberate (Ralph loop / Anthropic harness pattern):
// all state lives in git and .orchestra, never in a long conversation.

import { join } from 'node:path';
import type { AgentRequest, AgentResult, AgentSandbox, Usage } from '../agent.ts';
import { countToolUse } from '../exploration.ts';
import { PACKAGE_ROOT } from '../harness.ts';
import { claudeSandboxSettings } from '../sandbox.ts';
import { classifyCommon } from './errors.ts';
import type { RuntimeAdapter, StreamParser } from './types.ts';

// Pulls token counts from a stream-json `result` message. Missing or non-numeric fields count as 0;
// undefined when the message carries no usage object at all.
export function parseUsage(msg: any): Usage | undefined {
  const u = msg?.usage;
  if (!u || typeof u !== 'object') return undefined;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    inputTokens: n(u.input_tokens),
    outputTokens: n(u.output_tokens),
    cacheReadTokens: n(u.cache_read_input_tokens),
    cacheWriteTokens: n(u.cache_creation_input_tokens),
  };
}

export function summarizeTool(name: string, input: Record<string, unknown> | undefined): string {
  const i = input ?? {};
  const pick = (i.file_path ?? i.path ?? i.pattern ?? i.command ?? i.description ?? '') as string;
  const short = String(pick).replace(/\s+/g, ' ').trim();
  return short ? `${name} ${short}` : name;
}

// Guard hook injected into every agent session. Blocks holdout access, network, pushes.
// For the claude backend the sandbox block rides in the same inline --settings JSON, built fresh from
// the policy on every call (nothing is read back from the worktree).
function guardSettings(sandbox?: AgentSandbox): string {
  const cmd = `node "${join(PACKAGE_ROOT, 'bin', 'orchestra.ts')}" guard`;
  return JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: cmd, timeout: 10 }] }],
    },
    ...(sandbox?.backend === 'claude' ? claudeSandboxSettings(sandbox.policy) : {}),
  });
}

function argv(req: AgentRequest): string[] {
  const args = [
    'claude',
    '-p',
    req.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    req.model,
    '--append-system-prompt',
    req.system,
    '--max-budget-usd',
    String(req.budgetUsd),
    '--no-session-persistence',
    // Isolation: skip the user's personal plugins and hooks; only the repo's project settings apply.
    '--setting-sources',
    'project,local',
    '--settings',
    guardSettings(req.sandbox),
    // Nobody is watching a worker; anything that would prompt is denied instead of hanging.
    '--permission-prompts',
    'none',
    '--permission-mode',
    req.permissionMode ?? 'acceptEdits',
  ];
  if (req.maxTurns !== undefined) args.push('--max-turns', String(req.maxTurns));
  if (req.tools) args.push('--tools', req.tools.join(','));
  if (req.allowedTools?.length) args.push('--allowedTools', req.allowedTools.join(','));
  if (req.disallowedTools?.length) args.push('--disallowedTools', req.disallowedTools.join(','));
  if (req.schema) args.push('--json-schema', JSON.stringify(req.schema));
  return args;
}

function parser(req: AgentRequest): StreamParser {
  let lastText = '';
  // durationMs is wall clock and only known at close, so the accumulated result carries none until then.
  let result: Omit<AgentResult, 'durationMs'> | null = null;
  const toolCounts: Record<string, number> = {};
  return {
    result: () => result,
    lastText: () => lastText,
    line(line: string) {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      countToolUse(msg, toolCounts);
      if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
        for (const block of msg.message.content) {
          if (block.type === 'tool_use') req.onAction?.(summarizeTool(block.name, block.input));
          if (block.type === 'text' && block.text) {
            lastText = block.text;
            req.onAction?.(`says: ${block.text.split('\n')[0]}`);
          }
        }
      } else if (msg.type === 'result') {
        // A worker that starts a background Bash task resumes on the task notification, so one session
        // emits several result messages. num_turns and usage are per segment (sum them); total_cost_usd is
        // cumulative (take the last, summing would double count). Duration is wall clock, set at close.
        // Evidence, not inference: a real two-segment worker session on Claude Code 2.1.310 reported
        //   result 1: num_turns 11, duration_ms 176517, total_cost_usd 0.2656, output_tokens 6690, cache_read 438038
        //   result 2: num_turns 2,  duration_ms 6439,   total_cost_usd 0.2992, output_tokens 674,  cache_read 111157
        // Cost rose while turns, duration and both token counts shown dropped. A cumulative counter cannot
        // decrease, so those are per segment and cost is cumulative. Recheck if a Claude Code upgrade
        // changes the stream-json result shape.
        const isError = Boolean(msg.is_error) || msg.subtype !== 'success';
        const seg = parseUsage(msg);
        const usage = result?.usage && seg
          ? {
              inputTokens: result.usage.inputTokens + seg.inputTokens,
              outputTokens: result.usage.outputTokens + seg.outputTokens,
              cacheReadTokens: result.usage.cacheReadTokens + seg.cacheReadTokens,
              cacheWriteTokens: result.usage.cacheWriteTokens + seg.cacheWriteTokens,
            }
          : (seg ?? result?.usage);
        const turns = (result?.turns ?? 0) + Number(msg.num_turns ?? 0);
        result = {
          ok: !isError,
          text: typeof msg.result === 'string' ? msg.result : lastText,
          // A resumed segment often ends without structured output; the earlier segment's (for example a
          // flag_for_human verdict) is still the session's answer, so it is not dropped.
          structured: msg.structured_output ?? result?.structured,
          // A segment without total_cost_usd keeps the earlier cumulative figure rather than resetting spend to 0.
          costUsd: Number(msg.total_cost_usd ?? result?.costUsd ?? 0),
          turns,
          usage,
          toolCounts,
          error: isError ? (msg.errors?.join('; ') || msg.result || msg.subtype) : undefined,
        };
      }
    },
  };
}

export const claudeCode: RuntimeAdapter = {
  id: 'claude-code',
  binary: 'claude',
  vendorFamily: 'anthropic',
  capabilities: {
    guard: 'hook',
    structuredOutput: 'native',
    budgetCap: true,
    turnCap: true,
    reportsCost: true,
    reportsTokens: true,
    toolRestriction: true,
    writeTools: true,
    sandboxes: ['srt', 'docker', 'native'],
    egressHosts: ['api.anthropic.com'],
    envNames: /^(ANTHROPIC_|CLAUDE_)/,
  },
  argv,
  parser,
  classifyError: classifyCommon,
};
