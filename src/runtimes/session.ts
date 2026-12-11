// Shared session loop for every runtime: spawn (wrapped for the sandbox backend), stdout line splitting,
// raw log file, timeout, and exit handling. The adapter supplies argv and the stream parser.

import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { wrapCommand, type AgentRequest, type AgentResult, type Runner, type SpawnFn } from '../agent.ts';
import { costOf, PRICES, priceFor, type PriceTable } from './prices.ts';
import type { RuntimeAdapter } from './types.ts';

// Cost for runtimes that do not report it: priced from tokens when the table has the model, else marked
// unpriced (costUsd 0, not counted toward runBudgetUsd). Runtimes that report cost are left untouched.
function priced(adapter: RuntimeAdapter, req: AgentRequest, r: AgentResult, prices: PriceTable): AgentResult {
  if (adapter.capabilities.reportsCost) return r;
  const price = priceFor(adapter.id, req.model, prices);
  if (price && r.usage) return { ...r, costUsd: costOf(r.usage, price) };
  if (price) return { ...r, costUsd: 0 };
  return { ...r, costUsd: 0, unpriced: true };
}

export function spawnSession(adapter: RuntimeAdapter, req: AgentRequest, spawnFn: SpawnFn = spawn, prices: PriceTable = PRICES): Promise<AgentResult> {
  return new Promise((done) => {
    const resolve = (r: AgentResult) => done(priced(adapter, req, r, prices));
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

    // Caps the runtime cannot enforce itself, checked after every line. The kill lands after the turn that
    // crossed the cap, so a session can end up to one turn past it (as with Claude Code's own cap).
    const caps = adapter.capabilities;
    const price = priceFor(adapter.id, req.model, prices);
    let stopReason: string | undefined;
    const checkCaps = () => {
      if (stopReason || !parser.progress || parser.result()) return; // a finished session is never stopped
      const { turns, usage } = parser.progress();
      const tokens = usage ? usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens : 0;
      if (!caps.budgetCap && price && usage && costOf(usage, price) >= req.budgetUsd) stopReason = `budget cap ($${req.budgetUsd})`;
      // Like --max-turns N, N full turns are allowed: the stop comes when turn N+1 completes.
      else if (!caps.turnCap && req.maxTurns && turns > req.maxTurns) stopReason = `turn cap (${req.maxTurns})`;
      else if (req.maxTokens && tokens >= req.maxTokens) stopReason = `token cap (${req.maxTokens})`;
      if (stopReason) child.kill('SIGTERM');
    };

    const handle = (line: string) => {
      if (!line.trim()) return;
      if (req.logFile) appendFileSync(req.logFile, line + '\n');
      parser.line(line);
      checkCaps();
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
      if (stopReason && !result) {
        // Stopped by Orchestra before a result: report what the session did so far, so its spend is still
        // recorded. The class is budget by construction, whatever the CLI wrote to stderr.
        const error = `${name} stopped by Orchestra: ${stopReason}`;
        const p = parser.progress!();
        return resolve({ ok: false, text: parser.lastText(), costUsd: 0, turns: p.turns, durationMs: Date.now() - started, error, errorClass: 'budget', ...(p.usage ? { usage: p.usage } : {}) });
      }
      if (result) {
        const final = { ...result, durationMs: Date.now() - started };
        // A session can emit a success result and then resume (background task notification). If it is
        // then killed (our timeout SIGTERM) or exits non-zero, the earlier success does not describe how
        // the session ended, so report it as failed. Text, cost, turns and usage are kept for the ledger.
        // Exit 0 keeps the result as reported, and an error result keeps its own, more specific error.
        // A result that arrived after Orchestra's own cap SIGTERM still describes a finished session.
        if (final.ok && !stopReason && (signal || (code !== null && code !== 0))) {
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
