import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { AgentRequest, SpawnFn } from '../src/agent.ts';
import { claudeCode } from '../src/runtimes/claude-code.ts';
import { classifyCommon } from '../src/runtimes/errors.ts';
import { makeRuntimeRunner } from '../src/runtimes/session.ts';
import type { ErrorClass, RawExit } from '../src/runtimes/types.ts';

const req: AgentRequest = { role: 'worker', prompt: 'p', system: 's', cwd: process.cwd(), model: 'm', budgetUsd: 1 };
const raw = (o: Partial<RawExit>): RawExit => ({ error: '', code: 1, signal: null, stderr: '', spawnFailed: false, timedOut: false, sawResult: false, ...o });

const CASES: Array<[string, Partial<RawExit>, ErrorClass]> = [
  ['spawn failure', { error: 'spawn claude failed: ENOENT', spawnFailed: true, code: null }, 'unavailable'],
  ['timeout', { error: 'claude killed by SIGTERM after the 5ms timeout after a result', timedOut: true, signal: 'SIGTERM', sawResult: true }, 'transient'],
  ['429', { error: 'API Error: 429 rate_limit_error', sawResult: true }, 'transient'],
  ['overloaded', { error: 'Overloaded', sawResult: true }, 'transient'],
  ['network reset in stderr', { error: 'claude exited 1 without a result. read ECONNRESET', stderr: 'read ECONNRESET' }, 'transient'],
  ['401', { error: 'API Error: 401 authentication_error', sawResult: true }, 'auth'],
  ['logged out', { error: 'Invalid API key. Please run /login', sawResult: true }, 'auth'],
  ['budget', { error: 'error_max_budget_usd', sawResult: true }, 'budget'],
  ['turns', { error: 'error_max_turns', sawResult: true }, 'budget'],
  ['orchestra stop', { error: 'fake-cli stopped by Orchestra: token cap (100)', signal: 'SIGTERM', sawResult: true }, 'budget'],
  ['context', { error: 'Prompt is too long', sawResult: true }, 'context_overflow'],
  ['refusal', { error: 'The model refused to continue', sawResult: true }, 'refusal'],
  ['crash', { error: 'claude exited 1 without a result. segfault', code: 1, stderr: 'segfault' }, 'crash'],
];

for (const [name, r, want] of CASES) {
  test(`classifyCommon: ${name} is ${want}`, () => assert.equal(classifyCommon(raw(r)), want));
}

test('claude adapter classifies with the common rules', () => {
  assert.equal(claudeCode.classifyError(raw({ error: 'API Error: 429', sawResult: true })), 'transient');
});

const child = (o: { error?: string; lines?: object[] }): SpawnFn =>
  ((_c: string, _a: string[], _o: any) => {
    const c: any = new EventEmitter();
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    c.kill = () => true;
    setImmediate(() => {
      if (o.error) return c.emit('error', new Error(o.error));
      for (const l of o.lines ?? []) c.stdout.write(JSON.stringify(l) + '\n');
      setTimeout(() => c.emit('close', 0, null), 1);
    });
    return c;
  }) as unknown as SpawnFn;

test('session: spawn failure is unavailable', async () => {
  const res = await makeRuntimeRunner(claudeCode, child({ error: 'ENOENT' }))(req);
  assert.equal(res.error, 'spawn claude failed: ENOENT');
  assert.equal(res.errorClass, 'unavailable');
});

test('session: error result is classified', async () => {
  const res = await makeRuntimeRunner(claudeCode, child({ lines: [{ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 3 }] }))(req);
  assert.equal(res.ok, false);
  assert.equal(res.errorClass, 'budget');
});

test('session: success has no errorClass', async () => {
  const res = await makeRuntimeRunner(claudeCode, child({ lines: [{ type: 'result', subtype: 'success', result: 'done', num_turns: 1, total_cost_usd: 0.01 }] }))(req);
  assert.equal(res.ok, true);
  assert.equal('errorClass' in res, false);
});

test('classifyCommon: the error text wins over stderr noise', () => {
  assert.equal(classifyCommon(raw({ error: 'fake-cli stopped by Orchestra: token cap (1000)', stderr: 'warn: 429 rate limit, retrying', signal: 'SIGTERM' })), 'budget');
  assert.equal(classifyCommon(raw({ error: 'error_max_turns', stderr: 'overloaded' , sawResult: true })), 'budget');
});
