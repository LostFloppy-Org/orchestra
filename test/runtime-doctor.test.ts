import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { init } from '../src/cli.ts';
import { claudeCode } from '../src/runtimes/claude-code.ts';
import { doctorReport, initRuntimes } from '../src/runtimes/doctor.ts';
import { makeFakeAdapter } from '../src/runtimes/fake.ts';
import { readSnapshot } from '../src/runtimes/select.ts';
import type { DetectResult, DetectStatus, RuntimeId } from '../src/runtimes/types.ts';
import { tempRepo } from './helpers.ts';

const now = new Date('2026-12-11T00:00:00Z');
const det = (runtime: RuntimeId, status: DetectStatus, extra: Partial<DetectResult> = {}): DetectResult => ({ runtime, status, checkedAt: now.toISOString(), ...extra });
const probeOk = { ok: true, detail: 'claude 2.1.345 (Claude Code), headless auth OK', at: now.toISOString() };
const base = { adapters: [claudeCode], cfg: {}, prices: {}, now, initialised: '/repo/.orchestra' };

test('doctor: claude available and probe ok reports ok with guard hook and reports cost', () => {
  const r = doctorReport({ ...base, detected: [det('claude-code', 'available', { version: '2.1.345', probe: probeOk })] });
  assert.equal(r.ok, true);
  const text = r.lines.join('\n');
  assert.match(text, /✓ claude-code\s+available\s+2\.1\.345\s+guard hook\s+reports cost/);
  assert.match(text, /probe ✓ claude 2\.1\.345 \(Claude Code\), headless auth OK/);
  assert.match(text, /primary: claude-code/);
  assert.match(text, /✓ initialised at \/repo\/\.orchestra/);
  assert.doesNotMatch(text, /Fix:|unpriced|older than/);
});

test('doctor: a failed probe makes ok false', () => {
  const r = doctorReport({ ...base, detected: [det('claude-code', 'available', { probe: { ok: false, detail: 'claude 2.1.345: Invalid API key', at: '' } })] });
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /probe ✗ claude 2\.1\.345: Invalid API key/);
});

test('doctor: absent and logged-out runtimes show their fix hints and ok is false', () => {
  const fake = makeFakeAdapter({}, { detect: 'absent' });
  const r = doctorReport({ ...base, adapters: [claudeCode, fake], cfg: { runtimes: { order: ['claude-code', 'fake'] } }, detected: [det('claude-code', 'logged-out', { version: '2.1.345' }), det('fake', 'absent')], initialised: null });
  assert.equal(r.ok, false);
  const text = r.lines.join('\n');
  assert.match(text, /✗ claude-code\s+logged-out/);
  assert.match(text, /Fix: run: claude auth login/);
  assert.match(text, /✗ fake\s+absent/);
  assert.match(text, /Fix: fix fake-cli \(absent\)/);
  assert.match(text, /✗ no usable runtime/);
  assert.match(text, /· not initialised in this repo \(orchestra init\)/);
});

test('doctor: stale price entry and unpriced primary are called out', () => {
  const fake = makeFakeAdapter();
  const stale = { fake: { 'm-old': { inputPerM: 1, outputPerM: 1, cacheReadPerM: 0, cacheWritePerM: 0, source: 'https://example.invalid/prices', checkedAt: '2026-01-01' } } };
  const r = doctorReport({ ...base, adapters: [fake], cfg: { runtimes: { order: ['fake'] } }, prices: stale, detected: [det('fake', 'available', { probe: { ...probeOk, detail: 'fake ok' } })] });
  const text = r.lines.join('\n');
  assert.match(text, /price entry fake:m-old checked 2026-01-01 is older than 90 days/);
  assert.match(text, /✓ fake\s+available\s+\S+\s+guard none\s+priced/);
  const unpriced = doctorReport({ ...base, adapters: [fake], cfg: { runtimes: { order: ['fake'] } }, detected: [det('fake', 'available', { probe: probeOk })] });
  assert.match(unpriced.lines.join('\n'), /fake sessions are unpriced: runBudgetUsd covers priced sessions only/);
});

test('initRuntimes orders usable runtimes by preference, or writes "auto" with fix hints', () => {
  assert.deepEqual(initRuntimes([det('claude-code', 'available')], [claudeCode]).runtimes, { order: ['claude-code'] });
  assert.deepEqual(initRuntimes([det('claude-code', 'unknown-auth')], [claudeCode]).runtimes, { order: ['claude-code'] });
  const none = initRuntimes([det('claude-code', 'absent')], [claudeCode]);
  assert.deepEqual(none.runtimes, { order: 'auto' });
  assert.match(none.lines.join('\n'), /Fix: install Claude Code/);
});

test('init on a one-runtime host writes runtimes.order and doctor is ok with no edits', () => {
  const store = tempRepo();
  // tempRepo already wrote a config; start from a repo with none.
  rmSync(store.path('config.json'));
  const detected = [det('claude-code', 'available', { version: '2.1.345' })];
  init(store.root, true, detected);
  const cfg = store.config();
  assert.deepEqual(cfg.runtimes, { order: ['claude-code'] });
  assert.deepEqual(readSnapshot(store.dir), detected);
  const r = doctorReport({ ...base, cfg, detected: [{ ...detected[0], probe: probeOk }], initialised: store.dir });
  assert.equal(r.ok, true, r.lines.join('\n'));
});

test('init with nothing usable writes order "auto" and succeeds', () => {
  const store = tempRepo();
  rmSync(store.path('config.json'));
  init(store.root, true, [det('claude-code', 'absent')]);
  assert.deepEqual(store.config().runtimes, { order: 'auto' });
});

test('init keeps an existing config runtimes untouched', () => {
  const store = tempRepo({ runtimes: { order: ['claude-code'], retries: true } } as any);
  init(store.root, true, [det('claude-code', 'absent')]);
  assert.deepEqual(store.config().runtimes, { order: ['claude-code'], retries: true });
});
