import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardSandbox } from '../src/runtimes/guard-sandbox.ts';

const probe = (srt: boolean, docker: boolean) => ({ srt, docker, reason: 'test' });

test('hook guard (claude-code) keeps the chosen backend, including none', () => {
  for (const chosen of [null, 'srt', 'claude', 'docker'] as const) {
    assert.deepEqual(guardSandbox('claude-code', 'hook', chosen, probe(false, false)), { backend: chosen });
  }
});

test('unguarded runtime with no sandbox picks srt, then docker, and logs it', () => {
  assert.deepEqual(guardSandbox('fake', 'none', null, probe(true, true)), { backend: 'srt', log: 'orchestra: fake has no verified guard; running sessions inside srt' });
  assert.deepEqual(guardSandbox('fake', 'none', null, probe(false, true)), { backend: 'docker', log: 'orchestra: fake has no verified guard; running sessions inside docker' });
  assert.deepEqual(guardSandbox('fake', 'none', 'srt', probe(true, true)), { backend: 'srt' });
  assert.deepEqual(guardSandbox('fake', 'none', 'docker', probe(false, true)), { backend: 'docker' });
});

test('unguarded runtime with nothing installed refuses with fix steps', () => {
  assert.deepEqual(guardSandbox('fake', 'none', null, probe(false, false)), {
    refuse: 'fake has no verified guard, so Orchestra needs srt or docker to protect the holdout and secrets. Install srt (sandbox-runtime) or docker, or switch runtime.',
  });
});

test('unguarded runtime refuses the claude sandbox', () => {
  const r = guardSandbox('fake', 'none', 'claude', probe(true, true));
  assert.ok('refuse' in r && /Claude Code's sandbox only guards claude-code/.test(r.refuse), JSON.stringify(r));
});

test('policy guard is treated as unguarded until verified', () => {
  assert.deepEqual(guardSandbox('fake', 'policy', null, probe(true, false)).backend, 'srt');
});

test('guardedIsolation: run auto-picks for an unguarded primary, resume without a sandbox refuses', async () => {
  const { guardedIsolation } = await import('../src/cli.ts');
  const { makeFakeAdapter } = await import('../src/runtimes/fake.ts');
  const { claudeCode } = await import('../src/runtimes/claude-code.ts');
  const adapters = [claudeCode, makeFakeAdapter()];
  const p = { backend: 'srt' as const, srt: true, claude: false, docker: false, reason: 'test' };
  const iso = { backend: null, unattended: false };
  assert.deepEqual(guardedIsolation({ primary: 'claude-code' }, iso, p, { adapters }), { iso });
  const run = guardedIsolation({ primary: 'fake' }, iso, p, { adapters });
  assert.ok('iso' in run && run.iso.backend === 'srt' && run.iso.unattended === false && /no verified guard/.test(run.log ?? ''));
  const resume = guardedIsolation({ primary: 'fake' }, iso, p, { adapters, resume: true });
  assert.ok('refuse' in resume && /Resume with --sandbox srt or --sandbox docker/.test(resume.refuse));
  assert.ok('iso' in guardedIsolation({ primary: 'fake' }, { backend: 'docker' as const }, p, { adapters, resume: true }));
  assert.ok('iso' in guardedIsolation({ primary: 'claude-code' }, iso, p, { adapters, resume: true }));
});
