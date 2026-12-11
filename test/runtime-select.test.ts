import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeCode } from '../src/runtimes/claude-code.ts';
import { makeFakeAdapter } from '../src/runtimes/fake.ts';
import { DEFAULT_ORDER, productionAdapters } from '../src/runtimes/registry.ts';
import { primaryRuntime } from '../src/runtimes/router.ts';
import { readSnapshot, selectRuntimes, writeSnapshot } from '../src/runtimes/select.ts';
import type { DetectResult, DetectStatus, RuntimeId } from '../src/runtimes/types.ts';

const det = (runtime: RuntimeId, status: DetectStatus, version?: string): DetectResult => ({ runtime, status, checkedAt: '2026-12-11T00:00:00.000Z', ...(version ? { version } : {}) });
const both = [claudeCode, makeFakeAdapter()];

test('registry: default order is the spec preference and production has claude-code only', () => {
  assert.deepEqual(DEFAULT_ORDER, ['claude-code', 'codex', 'gemini', 'opencode']);
  assert.deepEqual(productionAdapters().map((a) => a.id), ['claude-code']);
});

test('claude-only host: primary claude-code, no fallback, no skipped', () => {
  const s = selectRuntimes({}, [det('claude-code', 'available', '2.1.345')], [claudeCode]);
  assert.deepEqual(s, { primary: 'claude-code', version: '2.1.345', order: ['claude-code'], skipped: [] });
});

test('legacy provider "claude" and order "auto" both select claude-code', () => {
  const d = [det('claude-code', 'available')];
  assert.equal(selectRuntimes({ provider: 'claude' }, d, [claudeCode]).primary, 'claude-code');
  assert.equal(selectRuntimes({ runtimes: { order: 'auto' } }, d, [claudeCode]).primary, 'claude-code');
  assert.equal(primaryRuntime({ runtimes: { order: 'auto' } }), 'claude-code');
  assert.throws(() => primaryRuntime({ runtimes: { order: 'codex' as any } }), /must be a list of runtime names, for example \["claude-code"\], or "auto"/);
});

test('unknown runtime name keeps the provider error text', () => {
  assert.throws(() => selectRuntimes({ runtimes: { order: ['nope'] } }, [], [claudeCode]), /unknown model provider "nope"/);
  assert.throws(() => selectRuntimes({ provider: 'nope' }, [], [claudeCode]), /unknown model provider "nope"/);
});

test('logged-out primary falls back to the next usable runtime and says so', () => {
  const s = selectRuntimes({ runtimes: { order: ['claude-code', 'fake'] } }, [det('claude-code', 'logged-out'), det('fake', 'available', '1.0.0')], both);
  assert.equal(s.primary, 'fake');
  assert.equal(s.version, '1.0.0');
  assert.deepEqual(s.fallback, { from: 'claude-code', reason: 'logged-out' });
  assert.deepEqual(s.skipped, [{ runtime: 'claude-code', status: 'logged-out', hint: 'run: claude auth login' }]);
});

test('unknown-auth is usable but ordered after confirmed auth', () => {
  const s = selectRuntimes({ runtimes: { order: ['claude-code', 'fake'] } }, [det('claude-code', 'unknown-auth'), det('fake', 'available')], both);
  assert.deepEqual(s.order, ['fake', 'claude-code']);
  assert.equal(s.primary, 'fake');
  assert.deepEqual(s.fallback, { from: 'claude-code', reason: 'unknown-auth' });
  assert.deepEqual(s.skipped, []);
  // Alone, unknown-auth runs.
  assert.equal(selectRuntimes({}, [det('claude-code', 'unknown-auth')], [claudeCode]).primary, 'claude-code');
});

test('disabled runtimes are never selected', () => {
  const s = selectRuntimes({ runtimes: { order: ['claude-code', 'fake'], disabled: ['claude-code'] } }, [det('claude-code', 'available'), det('fake', 'available')], both);
  assert.equal(s.primary, 'fake');
  assert.deepEqual(s.order, ['fake']);
  assert.throws(() => selectRuntimes({ runtimes: { disabled: ['claude-code'] } }, [det('claude-code', 'available')], [claudeCode]), /no usable runtime/);
});

test('a runtime without writeTools cannot be primary', () => {
  const ro = makeFakeAdapter({ writeTools: false });
  const s = selectRuntimes({ runtimes: { order: ['fake', 'claude-code'] } }, [det('claude-code', 'available'), det('fake', 'available')], [claudeCode, ro]);
  assert.equal(s.primary, 'claude-code');
  assert.deepEqual(s.skipped, [{ runtime: 'fake', status: 'available', hint: 'fake cannot act as a worker (no write tools)' }]);
});

test('nothing usable throws with every fix hint', () => {
  assert.throws(
    () => selectRuntimes({ runtimes: { order: ['claude-code', 'fake'] } }, [det('claude-code', 'logged-out'), det('fake', 'absent')], both),
    (e: Error) => /no usable runtime/.test(e.message) && e.message.includes('run: claude auth login') && e.message.includes('fix fake-cli (absent)'),
  );
  // A configured runtime with no detection result counts as absent.
  assert.throws(() => selectRuntimes({}, [], [claudeCode]), /install Claude Code/);
});

test('snapshot round-trips and a corrupt or hand-edited file reads as undefined', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-snap-'));
  assert.equal(readSnapshot(dir), undefined);
  const r = [det('claude-code', 'available', '2.1.345')];
  writeSnapshot(dir, r);
  assert.deepEqual(readSnapshot(dir), r);
  for (const bad of ['{', '[]', '{"version":2,"results":[]}', '{"version":1,"results":{}}', '{"version":1,"results":[{"runtime":1}]}', 'null']) {
    writeFileSync(join(dir, 'runtimes.detected.json'), bad);
    assert.equal(readSnapshot(dir), undefined, bad);
  }
});
