import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeCode } from '../src/runtimes/claude-code.ts';
import { compareVersions, parseVersion } from '../src/runtimes/detect.ts';
import { makeFakeAdapter } from '../src/runtimes/fake.ts';
import type { DetectDeps, DetectResult } from '../src/runtimes/types.ts';

type Out = { status: number | null; stdout: string; stderr: string };
const ok = (stdout: string): Out => ({ status: 0, stdout, stderr: '' });
const fail = (stderr = 'boom'): Out => ({ status: 1, stdout: '', stderr });

function stub(o: { which?: Record<string, string>; exec?: Record<string, Out>; env?: Record<string, string> }): DetectDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    which: (cmd) => o.which?.[cmd],
    exec: (cmd, args) => {
      const key = `${cmd} ${args.join(' ')}`;
      calls.push(key);
      const r = o.exec?.[key];
      if (!r) throw new Error(`unexpected exec: ${key}`);
      return r;
    },
    env: o.env ?? {},
    now: () => new Date('2026-12-11T00:00:00Z'),
  };
}

const VERSION = 'claude --version';
const AUTH = 'claude auth status --json';
const claudeHost = (auth: Out, version = ok('2.1.345 (Claude Code)'), env: Record<string, string> = {}) =>
  stub({ which: { claude: '/bin/claude' }, exec: { [VERSION]: version, [AUTH]: auth }, env });

test('claude detect: logged in and recent is available with path and version', () => {
  const d = claudeCode.detect(claudeHost(ok('{"loggedIn":true,"email":"x@y","orgName":"secret org"}')));
  assert.deepEqual({ s: d.status, v: d.version, p: d.path, r: d.runtime, at: d.checkedAt }, { s: 'available', v: '2.1.345', p: '/bin/claude', r: 'claude-code', at: '2026-12-11T00:00:00.000Z' });
  const json = JSON.stringify(d);
  assert.ok(!json.includes('x@y') && !json.includes('secret org'), 'personal fields are never kept');
});

test('claude detect: not on PATH is absent and never execs', () => {
  const deps = stub({});
  const d = claudeCode.detect(deps);
  assert.equal(d.status, 'absent');
  assert.deepEqual(deps.calls, []);
});

test('claude detect: below 2.1.310 is too-old', () => {
  const d = claudeCode.detect(claudeHost(ok('{"loggedIn":true}'), ok('2.1.300 (Claude Code)')));
  assert.equal(d.status, 'too-old');
  assert.equal(d.version, '2.1.300');
});

// Real 2.1.345 behaviour: logged out (or API key only) exits 1 and still prints JSON with loggedIn false.
const loggedOut = (): Out => ({ status: 1, stdout: '{"loggedIn":false}', stderr: '' });

test('claude detect: loggedIn false and no credential env is logged-out', () => {
  assert.equal(claudeCode.detect(claudeHost(ok('{"loggedIn":false}'))).status, 'logged-out');
  assert.equal(claudeCode.detect(claudeHost(loggedOut())).status, 'logged-out', 'exit 1 with JSON, as the real CLI does');
});

test('claude detect: exit 1 with loggedIn false and ANTHROPIC_API_KEY set is unknown-auth', () => {
  assert.equal(claudeCode.detect(claudeHost(loggedOut(), undefined, { ANTHROPIC_API_KEY: 'k' })).status, 'unknown-auth');
});

test('claude detect: loggedIn false with a credential variable is unknown-auth', () => {
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']) {
    const d = claudeCode.detect(claudeHost(ok('{"loggedIn":false}'), undefined, { [name]: 'sk-secret-value' }));
    assert.equal(d.status, 'unknown-auth', name);
    assert.ok(!JSON.stringify(d).includes('sk-secret-value'), 'env values are never kept');
  }
  // Variables that only share the prefix do not count as credentials.
  assert.equal(claudeCode.detect(claudeHost(ok('{"loggedIn":false}'), undefined, { CLAUDE_CONFIG_DIR: '/x' })).status, 'logged-out');
});

test('claude detect: auth status fails, times out or prints non-JSON is unknown-auth', () => {
  for (const auth of [fail(), { status: null, stdout: '', stderr: '' }, ok('not json'), ok('[]'), ok('{"loggedIn":"yes"}')]) {
    assert.equal(claudeCode.detect(claudeHost(auth)).status, 'unknown-auth', JSON.stringify(auth));
  }
});

test('claude detect: unparseable or failing version keeps auth status and leaves version unset', () => {
  for (const v of [ok('Claude Code dev build'), fail()]) {
    const d = claudeCode.detect(claudeHost(ok('{"loggedIn":true}'), v));
    assert.equal(d.status, 'available');
    assert.equal(d.version, undefined);
  }
});

test('claude fixHint names the command for each status', () => {
  const d = (status: DetectResult['status']): DetectResult => ({ runtime: 'claude-code', status, checkedAt: '' });
  assert.equal(claudeCode.fixHint(d('absent')), 'install Claude Code: npm install -g @anthropic-ai/claude-code');
  assert.equal(claudeCode.fixHint(d('logged-out')), 'run: claude auth login');
  assert.equal(claudeCode.fixHint(d('too-old')), 'update Claude Code to 2.1.310 or later');
  assert.equal(claudeCode.fixHint(d('available')), undefined);
  assert.equal(claudeCode.fixHint(d('unknown-auth')), undefined);
});

test('claude probe runs the preflight call through deps and reports ok', () => {
  const deps = stub({ which: { claude: '/bin/claude' }, exec: { [VERSION]: ok('2.1.345 (Claude Code)') } });
  deps.exec = (cmd, args) => {
    deps.calls.push(`${cmd} ${args.join(' ')}`);
    if (args[0] === '--version') return ok('2.1.345 (Claude Code)');
    assert.deepEqual(args, ['-p', 'Reply with OK', '--output-format', 'json', '--model', 'haiku', '--tools', '', '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence', '--max-budget-usd', '0.05']);
    return ok('{"is_error":false,"result":"OK"}');
  };
  const p = claudeCode.probe(deps);
  assert.deepEqual({ ok: p.ok, detail: p.detail, at: p.at }, { ok: true, detail: 'claude 2.1.345 (Claude Code), headless auth OK', at: '2026-12-11T00:00:00.000Z' });
});

test('claude probe reports an error result and unexpected output as not ok', () => {
  const mk = (out: Out) => {
    const deps = stub({});
    deps.exec = (_c, args) => (args[0] === '--version' ? ok('2.1.345 (Claude Code)') : out);
    return claudeCode.probe(deps);
  };
  assert.deepEqual([mk(ok('{"is_error":true,"result":"Invalid API key"}')).ok, mk(ok('{"is_error":true,"result":"Invalid API key"}')).detail], [false, 'claude 2.1.345 (Claude Code): Invalid API key']);
  assert.equal(mk(ok('garbage')).ok, false);
  // Budget and turn-limit errors carry `errors` and no `result` (seen on 2.1.346).
  const capped = mk({ status: 1, stdout: '{"is_error":true,"subtype":"error_max_budget_usd","errors":["Reached maximum budget ($0.05)"]}', stderr: '' });
  assert.deepEqual([capped.ok, capped.detail], [false, 'claude 2.1.345 (Claude Code): Reached maximum budget ($0.05)']);
  assert.equal(mk(ok('{"is_error":true,"subtype":"error_during_execution"}')).detail, 'claude 2.1.345 (Claude Code): error_during_execution');
});

test('compareVersions orders dotted versions numerically', () => {
  assert.ok(compareVersions('2.1.310', '2.1.31') > 0);
  assert.ok(compareVersions('2.1.300', '2.1.310') < 0);
  assert.equal(compareVersions('2.1', '2.1.0'), 0);
  assert.equal(parseVersion('codex-cli 0.166.0'), '0.166.0');
  assert.equal(parseVersion('no digits'), undefined);
});

test('fake adapter detect reports its configured status', () => {
  const deps = stub({});
  assert.equal(makeFakeAdapter().detect(deps).status, 'available');
  assert.equal(makeFakeAdapter({}, { detect: 'logged-out' }).detect(deps).status, 'logged-out');
  assert.equal(makeFakeAdapter({}, { probeOk: false }).probe(deps).ok, false);
  assert.deepEqual(deps.calls, []);
});
