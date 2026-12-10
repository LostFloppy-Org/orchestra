// Shared session loop for every runtime: spawn (wrapped for the sandbox backend), stdout line splitting,
// raw log file, timeout, and exit handling. The adapter supplies argv and the stream parser.

import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { wrapCommand, type AgentRequest, type AgentResult, type Runner, type SpawnFn } from '../agent.ts';
import type { RuntimeAdapter } from './types.ts';

export function spawnSession(adapter: RuntimeAdapter, req: AgentRequest, spawnFn: SpawnFn = spawn): Promise<AgentResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const name = adapter.binary;
    const { command, args } = wrapCommand(req.sandbox, req.cwd, req.env, adapter.argv(req));
    const child = spawnFn(command, args, { cwd: req.cwd, stdio: ['ignore', 'pipe', 'pipe'], env: req.env ?? process.env });
    if (req.logFile) mkdirSync(dirname(req.logFile), { recursive: true });
    const parser = adapter.parser(req);
    let buf = '';
    let stderr = '';

    let timedOut = false;
    const timer = req.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, req.timeoutMs)
      : null;

    const handle = (line: string) => {
      if (!line.trim()) return;
      if (req.logFile) appendFileSync(req.logFile, line + '\n');
      parser.line(line);
    };

    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        handle(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      const error = `spawn ${command} failed: ${err.message}`;
      const errorClass = adapter.classifyError({ error, code: null, signal: null, stderr, spawnFailed: true, timedOut, sawResult: false });
      resolve({ ok: false, text: '', costUsd: 0, turns: 0, durationMs: Date.now() - started, error, errorClass });
    });
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (timer) clearTimeout(timer);
      if (buf) handle(buf);
      const result = parser.result();
      const classify = (error: string) => adapter.classifyError({ error, code, signal, stderr, spawnFailed: false, timedOut, sawResult: Boolean(result) });
      if (result) {
        const final = { ...result, durationMs: Date.now() - started };
        // A session can emit a success result and then resume (background task notification). If it is
        // then killed (our timeout SIGTERM) or exits non-zero, the earlier success does not describe how
        // the session ended, so report it as failed. Text, cost, turns and usage are kept for the ledger.
        // Exit 0 keeps the result as reported, and an error result keeps its own, more specific error.
        if (final.ok && (signal || (code !== null && code !== 0))) {
          const how = signal ? `killed by ${signal}${timedOut ? ` after the ${req.timeoutMs}ms timeout` : ''}` : `exited ${code}`;
          const error = `${name} ${how} after a result`;
          return resolve({ ...final, ok: false, error, errorClass: classify(error) });
        }
        if (!final.ok) return resolve({ ...final, errorClass: classify(final.error ?? '') });
        return resolve(final);
      }
      const error = `${name} exited ${code} without a result. ${stderr.trim().slice(0, 500)}`;
      resolve({ ok: false, text: parser.lastText(), costUsd: 0, turns: 0, durationMs: Date.now() - started, error, errorClass: classify(error) });
    });
  });
}

export const makeRuntimeRunner = (adapter: RuntimeAdapter, spawnFn: SpawnFn = spawn): Runner => (req) => spawnSession(adapter, req, spawnFn);
