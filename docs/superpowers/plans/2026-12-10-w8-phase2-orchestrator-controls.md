# W8 Phase 2: Orchestrator-Owned Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Orchestra prices, caps, validates, classifies and retries agent sessions itself, so a runtime with no native dollar cap, no cost report and no native schema output is still safe to run. Claude Code hosts see no change.

**Architecture:** The shared session loop (`src/runtimes/session.ts`) gains cost pricing, token and turn caps, and error classification for runtimes whose capabilities say they lack them. The router (`src/runtimes/router.ts`) gains structured-output handling (prompted schema, validation, one repair retry) and transient retries, both off by default for `claude-code`. A configurable fake adapter and a conformance suite prove all of it without a real CLI. Runs and ledger rows record the runtime and a model-set fingerprint.

**Tech Stack:** TypeScript run by Node type stripping, `node:test`, no dependencies.

**Spec:** `docs/superpowers/specs/2026-12-09-w8-cross-runtime-design.md` (sections 1, 6, 8, 10, 11; phase 2 row). Deferred items from `docs/superpowers/plans/2026-12-09-w8-phase0-1-runtime-seam.md` that land here: the fake adapter, and `classifyError` from the full adapter interface.

## Global Constraints

- No new npm dependencies. Node built-ins only.
- No new outbound network calls from Orchestra itself.
- "A Claude-only host sees **any** change in behaviour, cost or argv" is an anti-goal. `test/runtime-golden.test.ts` and the existing runner tests stay green and unedited.
- "On `claude-code`, the new retries below (transient, schema repair, context overflow) are **off by default**." On for other runtimes, opt-in for Claude via `runtimes.retries`.
- Transient retries: "max 2" on the same runtime, with backoff.
- Unpriced sessions "record `costUsd: null` (shown as "n/a")", "are capped by turns and tokens", and "are not counted toward `runBudgetUsd`".
- "Token semantics normalized before `cacheReadShare`: OpenAI-style cached tokens are a subset of input; Anthropic's are separate. Adapters convert to Anthropic's split."
- "Like Claude Code today, a session can end up to one turn past the cap."
- API keys are never logged or written to run files.
- No em dashes in code comments, docs or commit messages.

## Decisions this plan makes (rulings, flag to the user)

- **`costUsd` stays a number.** Unpriced sessions carry `costUsd: 0` plus `unpriced: true` on `AgentResult` and `LedgerRow`, instead of `costUsd: null`. Making `costUsd` nullable would touch every sum in the conductor, stats and dashboards. Readers show "n/a" when `unpriced` is set. Cost if wrong: a later phase changes the type.
- **No real-vendor prices ship in this phase.** `PRICES` has no `claude-code` entries (Claude reports its own cost) and no others until phase 4 adds Codex with sourced numbers. Tests use the fake runtime's table.
- **The simulator stays a `Runner`.** `ORCHESTRA_RUNNER=fake` (`src/fake.ts`) keeps driving the conductor. The new fake *adapter* (`src/runtimes/fake.ts`) is a separate thing: a configurable runtime for the conformance suite and the router tests. Cost if wrong: phase 5 wraps the simulator as an adapter.
- **Fixtures replay through an injected `SpawnFn`**, not a real process. Claude's conformance fixtures are synthetic (shaped like the 2.1.x stream the existing runner tests use) and live under `test/fixtures/runtimes/claude-code/synthetic/`; recorded fixtures need a real CLI with keys and come with phase 4.
- **A schema failure after the repair retry keeps the result.** It adds `schemaErrors` and `errorClass: 'bad_output'` but keeps `ok` and the text, so callers fall back to `extractJson` exactly as today. Cost if wrong: a bad verdict reaches a caller that should have treated it as a failed session.
- **`context_overflow` retry with a smaller atlas pack moves to phase 5.** It needs the conductor to rebuild the pack; this phase only classifies the error.
- **Failover events and the `mixed` fingerprint mark move to phase 5**, which adds failover. This phase records the runtime and the fingerprint only.
- **`runtimeVersion` is recorded only when known.** Detection (phase 3) supplies it; until then it is absent.
- **Defaults left to the builder:** `budgets.unpriced = { maxTurns: 40, maxTokens: 2000000 }` per session, one setting for all roles; backoff `[1000, 4000]` ms.

## Review Focus

1. **Claude-only host with transient-looking errors** (`rate limit`, `overloaded`): no retry, no repair prompt, same single ledger row as today. Test in Task 5 and Task 6.
2. **Retries spending past the conductor's reservation:** each retry gets only what is left of the original `budgetUsd`, and the returned `costUsd` is the sum. Test in Task 6.
3. **A runtime that reports tokens but no cost, on a model with no price entry:** `unpriced: true`, `costUsd: 0`, turn and token caps applied, run budget unchanged. Test in Task 3 and Task 4.
4. **Odd usage numbers** (cached greater than input, missing fields, strings): normalized usage has no negative values and no `NaN`. Test in Task 3.
5. **Schemas and values the validator does not expect** (unknown keywords, a top-level array or string, `null`): no throw; unknown keywords are ignored. Test in Task 5.

---

### Task 1: Error taxonomy and `classifyError`

**Files:**
- Create: `src/runtimes/errors.ts`
- Modify: `src/runtimes/types.ts`, `src/runtimes/claude-code.ts`, `src/runtimes/session.ts`, `src/agent.ts` (`AgentResult` field)
- Test: `test/runtime-errors.test.ts`

**Interfaces:**
- Produces, in `src/runtimes/types.ts`:

```ts
export type RuntimeId = 'claude-code' | 'fake';
export type ErrorClass = 'unavailable' | 'transient' | 'auth' | 'budget' | 'context_overflow' | 'refusal' | 'bad_output' | 'crash';
export interface RawExit {
  error: string;          // the AgentResult error text
  code: number | null;
  signal: string | null;
  stderr: string;
  spawnFailed: boolean;   // the child emitted 'error' (binary missing, not executable)
  timedOut: boolean;
  sawResult: boolean;     // the parser produced a result event
}
// RuntimeAdapter gains:
classifyError(raw: RawExit): ErrorClass;
```

- Produces, in `src/runtimes/errors.ts`: `classifyCommon(raw: RawExit): ErrorClass`, the rule list every adapter starts from, in this order:
  1. `spawnFailed` → `unavailable`
  2. `timedOut` → `transient`
  3. `/\b(429|529)\b|rate.?limit|overloaded|temporarily unavailable|ECONNRESET|ETIMEDOUT/i` → `transient`
  4. `/\b401\b|unauthori[sz]ed|authenticat|invalid api key|not logged in|please log ?in/i` → `auth`
  5. `/max.?budget|budget exceeded|error_max_turns|max.?turns|stopped by Orchestra: (budget|turn|token) cap/i` → `budget`
  6. `/prompt is too long|context (window|length)|too many tokens/i` → `context_overflow`
  7. `/\brefus/i` → `refusal`
  8. otherwise → `crash`
- `AgentResult` gains `errorClass?: ErrorClass`. `spawnSession` sets it on every `ok: false` result, and nowhere else. Error text is unchanged.
- `claudeCode.classifyError = classifyCommon`.

- [ ] **Step 1: Write the failing tests** in `test/runtime-errors.test.ts`, table-driven over `classifyCommon` with one `RawExit` per rule above (for example `{ error: 'API Error: 429 rate_limit_error', ... }` → `'transient'`, `{ error: 'error_max_budget_usd', sawResult: true }` → `'budget'`, `{ error: 'claude exited 1 without a result. segfault', code: 1 }` → `'crash'`), plus:
  - `session: spawn failure is unavailable`: a `SpawnFn` whose child emits `error` gives `errorClass === 'unavailable'` and the same error text as today.
  - `session: success has no errorClass`: a normal result line gives `'errorClass' in res === false`.

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/runtime-errors.test.ts`
Expected: FAIL, cannot find module `../src/runtimes/errors.ts`.

- [ ] **Step 3: Implement** the types, `classifyCommon`, and the `RawExit` assembly in `spawnSession`'s `error` and `close` handlers.

- [ ] **Step 4: Run tests**

Run: `node --test test/runtime-errors.test.ts test/runtime-claude.test.ts test/agent-runner.test.ts test/runtime-golden.test.ts`
Expected: PASS, existing files unedited.

- [ ] **Step 5: Commit**

```bash
git add src/runtimes src/agent.ts test/runtime-errors.test.ts
git commit -m "feat(w8): error taxonomy and classifyError for runtimes"
```

---

### Task 2: Fake adapter and the conformance suite

**Files:**
- Create: `src/runtimes/fake.ts`, `src/runtimes/usage.ts`, `test/runtime-replay.ts`, `test/runtime-conformance.ts`, `test/runtime-conformance.test.ts`, `test/fixtures/runtimes/fake/v1/*.jsonl`, `test/fixtures/runtimes/claude-code/synthetic/*.jsonl`

**Interfaces:**
- Consumes: `RuntimeAdapter`, `ErrorClass`, `classifyCommon` (Task 1); `summarizeTool` from `src/runtimes/claude-code.ts`; `spawnSession`.
- Produces, in `src/runtimes/fake.ts`:

```ts
export const FAKE_CAPABILITIES: RuntimeCapabilities; // guard 'none', structuredOutput 'prompted', budgetCap false, turnCap false,
  // reportsCost false, reportsTokens true, toolRestriction true, writeTools true, sandboxes ['srt','docker'], egressHosts [], envNames /^FAKE_/
export function makeFakeAdapter(capabilities?: Partial<RuntimeCapabilities>): RuntimeAdapter;
// id 'fake', binary 'fake-cli', vendorFamily 'fake', argv(req) = ['fake-cli', '--model', req.model], classifyError = classifyCommon
```

The fake runtime's stream is JSONL, one event per line:

| Event | Effect |
|---|---|
| `{"t":"text","text":"..."}` | `lastText`, `onAction('says: <first line>')` |
| `{"t":"tool","name":"Read","input":{...}}` | `onAction(summarizeTool(name, input))`, `toolCounts[name] += 1` |
| `{"t":"turn","usage":{"input":N,"output":N,"cached":N}}` | `turns += 1`; usage adds up, OpenAI style (cached is a subset of input), converted with `fromSubsetUsage` |
| `{"t":"done","text":"...","structured":{...},"costUsd":N}` | result `ok: true`; `structured` and `costUsd` optional; `costUsd` used only when `reportsCost` |
| `{"t":"error","message":"..."}` | result `ok: false`, `error: message` |

- Produces, in `src/runtimes/usage.ts`: `fromSubsetUsage(u: { input?: unknown; output?: unknown; cached?: unknown; cacheWrite?: unknown }): Usage`, where `inputTokens = max(0, input - cached)`, `cacheReadTokens = min(cached, input)`, and non-numbers count as 0. Later adapters with OpenAI-style usage reuse it.
- Produces, in `test/runtime-replay.ts`: `replaySpawn(f: { lines: string[]; code?: number; stderr?: string; lineDelayMs?: number; hang?: boolean }): SpawnFn` (writes `lines` with `lineDelayMs` between them; then closes with `code`, or with `hang` waits until `kill(sig)` and closes with that signal) and `loadFixture(path): string[]`.
- Produces, in `test/runtime-conformance.ts`: `conformance(label: string, adapter: RuntimeAdapter, fixtures: ConformanceFixtures)`, which registers `node:test` cases named `<label> conformance: <case>`. Cases in this task: `result shape` (ok, text, turns, usage with four numeric fields, `durationMs`), `tool events` (onAction strings and `toolCounts`), `error result` (ok false, error text, `errorClass` set), `timeout` (hang plus `timeoutMs: 20`: ok false, `errorClass === 'transient'`). Later tasks add cases.

- [ ] **Step 1: Write fixtures and the suite file.** Fake fixtures: `ok.jsonl` (text, one tool `Read a.ts`, two turns, done), `error.jsonl` (one turn, error `rate limit exceeded`). Claude synthetic fixtures: the same two sessions in Claude stream-json (`assistant` messages and a `result` line), copying line shapes from `test/agent-runner.test.ts`. `test/runtime-conformance.test.ts` calls `conformance('fake', makeFakeAdapter(), …)` and `conformance('claude-code', claudeCode, …)`.

- [ ] **Step 2: Run to see it fail**

Run: `node --test test/runtime-conformance.test.ts`
Expected: FAIL, cannot find module `../src/runtimes/fake.ts`.

- [ ] **Step 3: Implement `makeFakeAdapter`, its parser and `fromSubsetUsage`.** The parser also implements `progress()` from Task 4's interface if Task 4 is done first; otherwise Task 4 adds it.

- [ ] **Step 4: Run tests**

Run: `node --test test/runtime-conformance.test.ts`
Expected: PASS, 8 cases (4 per runtime).

- [ ] **Step 5: Commit**

```bash
git add src/runtimes/fake.ts test/runtime-replay.ts test/runtime-conformance.ts test/runtime-conformance.test.ts test/fixtures/runtimes
git commit -m "test(w8): fake runtime adapter and adapter conformance suite"
```

---

### Task 3: Price table, computed cost, token normalization

**Files:**
- Create: `src/runtimes/prices.ts`
- Modify: `src/runtimes/session.ts`, `src/agent.ts` (`AgentResult.unpriced`), `src/types.ts` (`LedgerRow.unpriced`), `src/conductor.ts` (ledger row copies `unpriced`)
- Test: `test/runtime-prices.test.ts`; new conformance case

**Interfaces:**
- Produces, in `src/runtimes/prices.ts`:

```ts
export interface Price { inputPerM: number; outputPerM: number; cacheReadPerM: number; cacheWritePerM: number; source: string; checkedAt: string }
export const PRICES: Partial<Record<RuntimeId, Record<string, Price>>>; // empty in this phase (see rulings)
export function priceFor(runtime: RuntimeId, model: string, table?: Partial<Record<RuntimeId, Record<string, Price>>>): Price | undefined;
export function costOf(usage: Usage, price: Price): number; // rounded to 6 decimals
```

- `spawnSession(adapter, req, spawnFn, prices = PRICES)`: when `!adapter.capabilities.reportsCost`, sets `costUsd = costOf(usage, price)` if `priceFor(adapter.id, req.model, prices)` exists, else `costUsd: 0` and `unpriced: true`. Runtimes with `reportsCost` are untouched.
- `LedgerRow` gains `unpriced?: true`; the conductor ledger write adds `...(res.unpriced ? { unpriced: true } : {})`.

- [ ] **Step 1: Write the failing tests**
  - `costOf`: usage `{1_000_000, 1_000_000, 1_000_000, 1_000_000}` with price `{1, 2, 0.1, 1.25}` gives `4.35`.
  - `fromSubsetUsage` (from Task 2): `{input: 100, output: 20, cached: 60}` gives `{ inputTokens: 40, outputTokens: 20, cacheReadTokens: 60, cacheWriteTokens: 0 }`; `{input: 10, cached: 50}` gives `inputTokens 0, cacheReadTokens 10`; `{input: 'x'}` gives all zeros (Review Focus 4).
  - Conformance case `cost`: fake `ok.jsonl` with a fake price table entry gives the computed cost and no `unpriced`; with an empty table gives `costUsd 0`, `unpriced: true` (Review Focus 3). Claude `ok.jsonl` keeps the reported `total_cost_usd` whatever the table says.

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/runtime-prices.test.ts test/runtime-conformance.test.ts`
Expected: FAIL, cannot find module `../src/runtimes/prices.ts`.

- [ ] **Step 3: Implement** `prices.ts`, pricing in `spawnSession`, and the ledger field.

- [ ] **Step 4: Run tests**

Run: `node --test test/runtime-prices.test.ts test/runtime-conformance.test.ts test/agent-runner.test.ts test/cost-wiring.test.ts`
Expected: PASS, existing files unedited.

- [ ] **Step 5: Commit**

```bash
git add src test/runtime-prices.test.ts test/runtime-conformance.ts
git commit -m "feat(w8): price table, computed cost and token normalization"
```

---

### Task 4: Orchestrator-owned caps in the session loop

**Files:**
- Modify: `src/runtimes/types.ts` (`StreamParser.progress`), `src/runtimes/session.ts`, `src/runtimes/fake.ts`, `src/runtimes/router.ts`, `src/agent.ts` (`AgentRequest.maxTokens`), `src/types.ts` (`ProjectConfig.budgets.unpriced`), `src/store.ts` (default)
- Test: new conformance cases; `test/runtime-router.test.ts`

**Interfaces:**
- `StreamParser` gains optional `progress?(): { turns: number; usage?: Usage }`. The fake parser implements it; the Claude parser does not.
- `AgentRequest` gains `maxTokens?: number` (input plus output plus cache tokens, per session).
- `spawnSession`, after each parsed line, when the parser has `progress()`:
  - `!budgetCap` and a price exists and `costOf(usage) >= req.budgetUsd` → stop with reason `budget cap ($<budgetUsd>)`;
  - `!turnCap` and `req.maxTurns` and `turns >= req.maxTurns` → stop with reason `turn cap (<maxTurns>)`;
  - `req.maxTokens` and total tokens `>= req.maxTokens` → stop with reason `token cap (<maxTokens>)`.
  - Stop = `child.kill('SIGTERM')` once; the result is `ok: false`, `error: '<binary> stopped by Orchestra: <reason>'`, `errorClass: 'budget'`, with usage, turns and cost so far kept.
- `ProjectConfig.budgets` gains `unpriced?: { maxTurns: number; maxTokens: number }`, default `{ maxTurns: 40, maxTokens: 2000000 }` in `src/store.ts`.
- `createRouter(cfg, runners, adapters = { 'claude-code': claudeCode })`: the third parameter supplies capabilities. Before running, when the adapter has `!reportsCost` and no price for `req.model`, the router sets `maxTurns = min(req.maxTurns ?? Infinity, unpriced.maxTurns)` and `maxTokens = unpriced.maxTokens`. The supported-runtime list in the unknown-provider error comes from the adapters passed, so the default text stays `(supported: claude, claude-code)`.

- [ ] **Step 1: Write the failing tests**
  - Conformance `budget stop` (fake only, `lineDelayMs: 5`, `hang: true`, priced so the second turn crosses `budgetUsd`): ok false, `errorClass 'budget'`, `error` matches `/stopped by Orchestra: budget cap/`, `turns === 2`.
  - Conformance `turn stop` (fake, `maxTurns: 1`): stops after turn 1.
  - Conformance `claude ignores caps`: Claude `ok.jsonl` with `budgetUsd: 0.000001` still returns `ok: true` (Claude enforces its own cap).
  - Router `unpriced session gets turn and token caps`: fake adapter, empty price table, `req.maxTurns: 100`; the runner receives `maxTurns: 40, maxTokens: 2000000` (Review Focus 3).
  - Router `claude request passes through unchanged`: the runner receives the identical object (existing test, unedited).

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/runtime-conformance.test.ts test/runtime-router.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement** as described. The kill happens at most once; a session can end up to one turn past the cap.

- [ ] **Step 4: Run tests**

Run: `node --test test/runtime-conformance.test.ts test/runtime-router.test.ts test/runtime-golden.test.ts test/agent-runner.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src test/runtime-conformance.ts test/runtime-router.test.ts
git commit -m "feat(w8): orchestrator-owned budget, turn and token caps"
```

---

### Task 5: Structured output: prompted schema, validation, repair retry

**Files:**
- Create: `src/runtimes/schema.ts`
- Modify: `src/runtimes/router.ts`, `src/agent.ts` (`AgentResult.schemaErrors`), `src/types.ts` (`ProjectConfig.runtimes.retries`)
- Test: `test/runtime-schema.test.ts`, `test/runtime-router.test.ts`, new conformance case

**Interfaces:**
- Produces, in `src/runtimes/schema.ts`: `validate(value: unknown, schema: object, path = '$'): string[]`. Supports `type` (a name or a list; `integer` means a whole number), `properties`, `required`, `items`, `enum`, `const`, `minimum`, `maximum`, `minItems`. Ignores every other keyword. Never throws. Messages look like `$.tasks[0].id: expected string, got number` and `$: missing required "tasks"`.
- `ProjectConfig.runtimes` gains `retries?: boolean | Partial<Record<RuntimeId, boolean>>`. Produces `retriesOn(cfg, id: RuntimeId): boolean`: an explicit value wins; otherwise `id !== 'claude-code'`.
- `AgentResult` gains `schemaErrors?: string[]`.
- Router, for a request with `schema`:
  - `structuredOutput: 'prompted'` → the prompt gets `\n\nReply with one JSON object that matches this JSON schema, and put nothing after it:\n<JSON.stringify(schema)>`; after an ok result, `structured = extractJson(res)` when the runtime gave none.
  - When `retriesOn` and the result is ok and `structured` is missing or `validate` returns errors: one repair session with prompt `<original prompt>\n\nYour JSON failed: <first 5 errors joined by '; '>. Reply again with only the corrected JSON object.` and `budgetUsd` reduced by the first session's cost. Cost, turns, duration and usage of both sessions are summed. Still invalid: return the repair result with `schemaErrors` and `errorClass: 'bad_output'`, `ok` and text kept (see rulings).
  - When `retriesOn` is false: the result is returned untouched (Claude default).

- [ ] **Step 1: Write the failing tests**
  - `validate`: a valid planner-shaped value gives `[]`; wrong type, missing required, enum miss, `minItems` and `minimum` each give one message with the path; `validate([], {type:'object'})`, `validate(null, {type:'object'})` and `validate({}, {type:'object', patternProperties: {}})` do not throw (Review Focus 5).
  - Router `prompted schema is appended and parsed`: fake adapter, runner returns text `ok {"a":1}`: the runner saw the schema in the prompt; the result has `structured {a:1}`.
  - Router `repair retry fixes invalid JSON`: first result `{a:'x'}` against `{a: number}`, second `{a:1}`: two runner calls, second prompt contains `Your JSON failed: $.a: expected number, got string`, costs summed.
  - Router `claude: no repair by default`: claude adapter, invalid structured: one runner call, result identical (Review Focus 1).
  - Router `retries: {"claude-code": true}` turns repair on for Claude.

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/runtime-schema.test.ts test/runtime-router.test.ts`
Expected: FAIL, cannot find module `../src/runtimes/schema.ts`.

- [ ] **Step 3: Implement** `schema.ts`, `retriesOn`, and the router steps.

- [ ] **Step 4: Run tests**

Run: `node --test test/runtime-schema.test.ts test/runtime-router.test.ts test/runtime-conformance.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src test/runtime-schema.test.ts test/runtime-router.test.ts
git commit -m "feat(w8): schema validation, prompted structured output, repair retry"
```

---

### Task 6: Transient retries with backoff

**Files:**
- Modify: `src/runtimes/router.ts`
- Test: `test/runtime-router.test.ts`

**Interfaces:**
- `createRouter(cfg, runners, adapters?, opts?: { sleep?: (ms: number) => Promise<void>; backoffMs?: number[] })`, default backoff `[1000, 4000]`.
- When `retriesOn` and the result has `errorClass === 'transient'`: retry on the same runtime up to 2 times, waiting `backoffMs[i]` before retry `i`. Each retry's `budgetUsd` is the original minus everything spent so far; stop retrying when less than `0.01` is left. The returned result is the last attempt's with `costUsd`, `turns`, `durationMs` and usage summed over all attempts, plus `retries: <n>` on `AgentResult`.
- The conductor's ledger row adds `...(res.errorClass ? { errorClass: res.errorClass } : {})` and `...(res.retries ? { retries: res.retries } : {})`; `LedgerRow` gains both fields.
- Retries run before the structured-output step, so a repaired session is never retried for a transient error twice over.

- [ ] **Step 1: Write the failing tests**
  - Router `transient retried then succeeds`: fake adapter, runner fails twice with `errorClass: 'transient'` (cost 0.1 each), then succeeds (cost 0.1): three calls, sleeps `[1000, 4000]`, `costUsd 0.3`, `retries 2`.
  - Router `retry budget shrinks` (Review Focus 2): `budgetUsd 0.25`, attempts cost 0.1 each: the second call gets `0.15`, the third `0.05`, and the total never exceeds 0.25.
  - Router `no retry for auth, budget, refusal, crash`: one call each.
  - Router `claude: no transient retry by default`: one call (Review Focus 1).

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/runtime-router.test.ts`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement** the retry loop and the ledger fields.

- [ ] **Step 4: Run tests**

Run: `node --test test/runtime-router.test.ts test/cost-wiring.test.ts test/run-budget.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src test/runtime-router.test.ts
git commit -m "feat(w8): transient retries with backoff inside the run budget"
```

---

### Task 7: Runtime and model-set fingerprint in runs and the ledger; docs

**Files:**
- Create: `src/runtimes/fingerprint.ts`
- Modify: `src/types.ts` (`Run`, `ActiveAgent`, `LedgerRow`), `src/conductor.ts` (run creation, `call`, run-end summary), `CHANGELOG.md`, `docs/configuration.md`, `docs/architecture.md`
- Test: `test/runtime-fingerprint.test.ts`, `test/conductor.test.ts` (one new case)

**Interfaces:**
- Produces, in `src/runtimes/fingerprint.ts`:

```ts
export interface ModelSet { fingerprint: string; refs: Record<string, string> } // refs: slot -> "<runtime>:<model>"
export function modelSet(cfg: ProjectConfig, models: Record<Role, string>, provider: string | undefined, primary: RuntimeId): ModelSet;
```

  Slots: one per role in `models`; `planner.draft` when `planner.cascade.enabled`; `judge.cheap` when `judgeTiers.enabled`; `panel.<i>` per member and `panel.escalate` when `verification.panel.enabled`; `oracles` when `verification.oracles.enabled` and its `model` is set. Each name goes through `resolveModel(name, provider ?? DEFAULT_PROVIDER)`; the runtime is `runtimeForModel(resolved) ?? primary`. `fingerprint` = first 12 hex chars of sha256 over `JSON.stringify` of `refs` with keys sorted.
- `Run` gains `runtime?: string` and `modelSet?: ModelSet`, set when a run is created (not on resume). `ActiveAgent` and `LedgerRow` gain `runtime?: string`, set from `this.router.primary` in `Conductor.call`. `LedgerRow` gains `runtimeVersion?: string`, unset until phase 3.
- Run end: when any session of the run was unpriced, one log line `<n> sessions were unpriced (cost n/a); runBudgetUsd covers priced sessions only.` (count kept in a conductor field).

- [ ] **Step 1: Write the failing tests**
  - `modelSet: default config`: refs for planner, worker, judge, librarian, evolver are `claude-code:<model>`; the fingerprint is 12 hex chars and is stable across two calls.
  - `modelSet: optional slots`: enabling the cascade with `draftModel: 'haiku'` adds `planner.draft: 'claude-code:haiku'` and changes the fingerprint; key order in the config does not change it.
  - `conductor: run records runtime and model set`: a fake-runner run has `run.runtime === 'claude-code'`, `run.modelSet.fingerprint` set, and every ledger row of the run has `runtime: 'claude-code'`.

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/runtime-fingerprint.test.ts test/conductor.test.ts`
Expected: FAIL, cannot find module `../src/runtimes/fingerprint.ts`.

- [ ] **Step 3: Implement** `fingerprint.ts`, the type fields, the conductor wiring and the summary line.

- [ ] **Step 4: Run the full suite**

Run: `npm test`
Expected: all pass (664 before this plan plus the new tests); `test/runtime-golden.test.ts`, `test/agent-runner.test.ts`, `test/cost-wiring.test.ts` unedited.

- [ ] **Step 5: Docs.** CHANGELOG `[Unreleased]` → `### Added`: orchestrator-owned controls for runtimes without native ones (pricing, caps, schema validation and repair, error classes, transient retries), runtime and model-set fingerprint on runs and ledger rows, unchanged behaviour on Claude Code. `docs/configuration.md`: rows for `runtimes.retries` and `budgets.unpriced`. `docs/architecture.md`: extend the Runtimes section with the session-loop controls and the router steps (retry, structured output). No em dashes.

- [ ] **Step 6: Commit**

```bash
git add -A src test CHANGELOG.md docs/configuration.md docs/architecture.md
git commit -m "feat(w8): runtime and model-set fingerprint on runs and ledger rows"
```

---

## Exit check (spec phase 2)

"Fake adapter with no native cap or cost passes the conformance suite": `node --test test/runtime-conformance.test.ts` passes every case for `makeFakeAdapter()` (default capabilities: `budgetCap false`, `reportsCost false`, `structuredOutput 'prompted'`), and the full suite is green.

## After this plan

Phase 3 (detection, `runtimes` config, `init` and `doctor`, registry, automatic sandbox, price staleness warning), phase 4 (Codex adapter, real prices, recorded fixtures, neutral tool names), phase 5 (failover, `mixed` fingerprints, `context_overflow` retry, judge tiers as refs), phase 6, phase 7.
