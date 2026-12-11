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
import type { DetectStatus, RuntimeAdapter, RuntimeCapabilities, StreamParser } from './types.ts';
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

// opts.detect and opts.probeOk script what detection and doctor's probe report; nothing is spawned.
export function makeFakeAdapter(capabilities: Partial<RuntimeCapabilities> = {}, opts: { detect?: DetectStatus; probeOk?: boolean } = {}): RuntimeAdapter {
  const caps = { ...FAKE_CAPABILITIES, ...capabilities };
  const status = opts.detect ?? 'available';
  return {
    id: 'fake',
    binary: 'fake-cli',
    vendorFamily: 'fake',
    minVersion: '0',
    detect: (deps) => ({ runtime: 'fake', status, ...(status === 'absent' ? {} : { path: '/fake/fake-cli', version: '1.0.0' }), checkedAt: deps.now().toISOString() }),
    probe: (deps) => (opts.probeOk === false ? { ok: false, detail: 'fake-cli: probe failed', at: deps.now().toISOString() } : { ok: true, detail: 'fake-cli 1.0.0, headless auth OK', at: deps.now().toISOString() }),
    fixHint: (d) => (d.status === 'available' || d.status === 'unknown-auth' ? undefined : `fix fake-cli (${d.status})`),
    capabilities: caps,
    argv: (req) => ['fake-cli', '--model', req.model],
    parser: (req) => parser(caps, req),
    classifyError: classifyCommon,
  };
}
