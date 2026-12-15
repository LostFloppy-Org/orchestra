// Golden argv for the claude runtime (W8 phase 1). The fixture was generated from the pre-refactor
// buildCommand; every later change must reproduce it exactly, so a Claude-only host sees no change.
// Regenerate only on a deliberate argv change: UPDATE_GOLDEN=1 node --test test/runtime-golden.test.ts

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildCommand, type AgentRequest } from '../src/agent.ts';
import { hostUser } from '../src/container.ts';
import { PACKAGE_ROOT } from '../src/harness.ts';
import { buildSandboxPolicy } from '../src/sandbox.ts';
import { DEFAULT_PROJECT_CONFIG } from '../src/store.ts';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'runtimes', 'claude-code', 'argv-golden.json');
const CWD = '/work/repo-wt';
const SETTINGS_DIR = mkdtempSync(join(tmpdir(), 'orch-golden-'));

const policy = buildSandboxPolicy({ worktree: CWD, tmpDir: '/tmp', home: '/home/u', hiddenScenarioDir: '/work/repo/.orchestra/scenarios', gitCommonDir: '/work/repo/.git' });
const base: AgentRequest = { role: 'worker', prompt: 'do "it" $now', system: 'sys prompt', cwd: CWD, model: 'sonnet', budgetUsd: 1.25, env: {} };

export const GOLDEN_CASES: Array<{ name: string; req: AgentRequest }> = [
  { name: 'minimal', req: base },
  { name: 'maxTurns-schema', req: { ...base, maxTurns: 4, schema: { type: 'object' } } },
  {
    name: 'read-only-judge',
    req: {
      ...base,
      role: 'judge',
      model: 'opus',
      tools: ['Read', 'Grep', 'Glob', 'Bash'],
      allowedTools: ['Read', 'Grep', 'Glob', 'Bash'],
      disallowedTools: ['Edit', 'Write', 'Bash(git commit:*)', 'Bash(git reset:*)', 'Bash(rm:*)'],
    },
  },
  {
    name: 'config-patterns',
    req: { ...base, allowedTools: [...DEFAULT_PROJECT_CONFIG.allowedTools], disallowedTools: ['WebFetch', 'WebSearch', 'Bash(git push:*)', 'mcp__x__y'], permissionMode: 'plan' },
  },
  { name: 'sandbox-claude', req: { ...base, sandbox: { policy, backend: 'claude' } } },
  { name: 'sandbox-srt', req: { ...base, sandbox: { policy, backend: 'srt', settingsDir: SETTINGS_DIR } } },
  { name: 'inherit-mcp', req: { ...base, inheritMcp: true } },
  { name: 'sandbox-docker', req: { ...base, sandbox: { policy, backend: 'docker', docker: { image: 'orchestra-worker:test', network: 'none' } } } },
];

// Machine-specific parts become placeholders so the fixture is stable across hosts.
function normalize(cmd: { command: string; args: string[] }): { command: string; args: string[] } {
  const user = hostUser();
  const sub = (s: string) => s.split(SETTINGS_DIR).join('<SETTINGS_DIR>').split(PACKAGE_ROOT).join('<PKG>').split(user ?? '\0').join('<USER>');
  return { command: sub(cmd.command), args: cmd.args.map(sub) };
}

test('golden: claude argv is unchanged', () => {
  const actual = Object.fromEntries(GOLDEN_CASES.map((c) => [c.name, normalize(buildCommand(c.req))]));
  if (process.env.UPDATE_GOLDEN === '1') {
    writeFileSync(FIXTURE, JSON.stringify(actual, null, 2) + '\n');
    return;
  }
  const expected = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(Object.keys(expected).sort(), GOLDEN_CASES.map((c) => c.name).sort());
  for (const c of GOLDEN_CASES) assert.deepEqual(actual[c.name], expected[c.name], c.name);
});
