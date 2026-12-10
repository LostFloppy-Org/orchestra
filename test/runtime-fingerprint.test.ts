import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelSet } from '../src/runtimes/fingerprint.ts';
import { DEFAULT_PROJECT_CONFIG } from '../src/store.ts';
import type { ProjectConfig, Role } from '../src/types.ts';

const MODELS: Record<Role, string> = { planner: 'opus', worker: 'sonnet', judge: 'opus', librarian: 'sonnet', evolver: 'opus' };
const cfg = (o: Partial<ProjectConfig> = {}): ProjectConfig => ({ ...structuredClone(DEFAULT_PROJECT_CONFIG), ...o });

test('modelSet: default config maps every role to claude-code', () => {
  const m = modelSet(cfg({ judgeTiers: { ...DEFAULT_PROJECT_CONFIG.judgeTiers, enabled: false } }), MODELS, undefined, 'claude-code');
  assert.deepEqual(m.refs, { planner: 'claude-code:opus', worker: 'claude-code:sonnet', judge: 'claude-code:opus', librarian: 'claude-code:sonnet', evolver: 'claude-code:opus' });
  assert.match(m.fingerprint, /^[0-9a-f]{12}$/);
  assert.equal(modelSet(cfg({ judgeTiers: { ...DEFAULT_PROJECT_CONFIG.judgeTiers, enabled: false } }), MODELS, undefined, 'claude-code').fingerprint, m.fingerprint);
});

test('modelSet: tiers resolve, optional slots add entries and change the fingerprint', () => {
  const base = cfg({ judgeTiers: { ...DEFAULT_PROJECT_CONFIG.judgeTiers, enabled: false } });
  const before = modelSet(base, { ...MODELS, worker: 'strong' }, 'claude', 'claude-code');
  assert.equal(before.refs.worker, 'claude-code:opus');
  const withCascade = cfg({ ...base, planner: { cascade: { enabled: true, draftModel: 'haiku', confidenceThreshold: 0.7 } } });
  const after = modelSet(withCascade, { ...MODELS, worker: 'strong' }, 'claude', 'claude-code');
  assert.equal(after.refs['planner.draft'], 'claude-code:haiku');
  assert.notEqual(after.fingerprint, before.fingerprint);
});

test('modelSet: judge tiers, panel and oracles slots', () => {
  const c = cfg({
    judgeTiers: { enabled: true, cheapModel: 'haiku', margin: 0.1 },
    verification: {
      ...DEFAULT_PROJECT_CONFIG.verification,
      panel: { enabled: true, judges: [{ model: 'sonnet' }, { model: 'claude-x-1' }], escalateModel: null },
      oracles: { ...DEFAULT_PROJECT_CONFIG.verification.oracles, enabled: true, model: 'opus' },
    },
  });
  const m = modelSet(c, MODELS, undefined, 'claude-code');
  assert.equal(m.refs['judge.cheap'], 'claude-code:haiku');
  assert.equal(m.refs['panel.0'], 'claude-code:sonnet');
  assert.equal(m.refs['panel.1'], 'claude-code:claude-x-1');
  assert.equal(m.refs['panel.escalate'], 'claude-code:opus');
  assert.equal(m.refs.oracles, 'claude-code:opus');
});

test('modelSet: an unknown model name goes to the primary runtime', () => {
  const m = modelSet(cfg({ judgeTiers: { ...DEFAULT_PROJECT_CONFIG.judgeTiers, enabled: false } }), { ...MODELS, worker: 'gpt-x' }, undefined, 'fake');
  assert.equal(m.refs.worker, 'fake:gpt-x');
  assert.equal(m.refs.planner, 'claude-code:opus');
});
