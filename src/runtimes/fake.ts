// Fake runtime (W8): a configurable adapter for the conformance suite and router tests. Its capabilities
// default to the hardest case for Orchestra (no dollar cap, no cost report, no native schema output, no
// guard), so passing the suite proves the orchestrator-owned controls work. Never spawned for real: tests
// replay its JSONL stream through an injected spawn. Not the conductor simulator (src/fake.ts).
//
// Stream format, one JSON object per line:
//   {"t":"text","text":"..."}                              assistant text
//   {"t":"tool","name":"Read","input":{...}}               one tool call
//   {"t":"turn","usage":{"input":N,"output":N,"cached":N}} end of a turn; cached is a subset of input
//   {"t":"done","text":"...","structured":{...},"costUsd":N}  success; structured and costUsd optional
//   {"t":"error","message":"..."}                          failure

import type { AgentRequest, AgentResult, Usage } from '../agent.ts';
import { summarizeTool } from './claude-code.ts';
import { classifyCommon } from './errors.ts';
import type { RuntimeAdapter, RuntimeCapabilities, StreamParser } from './types.ts';
import { addUsage, fromSubsetUsage } from './usage.ts';

export const FAKE_CAPABILITIES: RuntimeCapabilities = {
  guard: 'none',
  structuredOutput: 'prompted',
  budgetCap: false,
  turnCap: false,
  reportsCost: false,
  reportsTokens: true,
  toolRestriction: true,
  writeTools: true,
  sandboxes: ['srt', 'docker'],
  egressHosts: [],
  envNames: /^FAKE_/,
};

function parser(caps: RuntimeCapabilities, req: AgentRequest): StreamParser {
  let lastText = '';
  let turns = 0;
  let usage: Usage | undefined;
  const toolCounts: Record<string, number> = {};
  let result: Omit<AgentResult, 'durationMs'> | null = null;
  return {
    lastText: () => lastText,
    result: () => result,
    progress: () => ({ turns, usage }),
    line(line) {
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.t === 'text' && typeof ev.text === 'string') {
        lastText = ev.text;
        req.onAction?.(`says: ${ev.text.split('\n')[0]}`);
      } else if (ev.t === 'tool' && typeof ev.name === 'string') {
        toolCounts[ev.name] = (toolCounts[ev.name] ?? 0) + 1;
        req.onAction?.(summarizeTool(ev.name, ev.input));
      } else if (ev.t === 'turn') {
        turns += 1;
        usage = addUsage(usage, fromSubsetUsage(ev.usage ?? {}));
      } else if (ev.t === 'done' || ev.t === 'error') {
        const ok = ev.t === 'done';
        result = {
          ok,
          text: ok ? String(ev.text ?? lastText) : lastText,
          ...(ok && ev.structured !== undefined ? { structured: ev.structured } : {}),
          costUsd: ok && caps.reportsCost ? Number(ev.costUsd ?? 0) : 0,
          turns,
          usage,
          toolCounts: { ...toolCounts },
          ...(ok ? {} : { error: String(ev.message ?? 'error') }),
        };
      }
    },
  };
}

export function makeFakeAdapter(capabilities: Partial<RuntimeCapabilities> = {}): RuntimeAdapter {
  const caps = { ...FAKE_CAPABILITIES, ...capabilities };
  return {
    id: 'fake',
    binary: 'fake-cli',
    vendorFamily: 'fake',
    capabilities: caps,
    argv: (req) => ['fake-cli', '--model', req.model],
    parser: (req) => parser(caps, req),
    classifyError: classifyCommon,
  };
}
