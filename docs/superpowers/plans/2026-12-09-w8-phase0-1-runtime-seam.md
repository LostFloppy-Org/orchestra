# W8 Phases 0 and 1: CLI capability spike and runtime adapter seam

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record what each agent CLI supports (phase 0), then put Claude Code behind a runtime adapter contract and a router that every model caller uses, with no behaviour change (phase 1).

**Architecture:** A `RuntimeAdapter` owns one CLI's argv and stream parsing. A shared `spawnSession` owns process lifecycle (timeout, line buffering, log file, exit handling). A `RuntimeRouter` replaces `ModelProvider` and picks the runtime from config; in phase 1 the only real runtime is `claude-code`. `src/agent.ts` keeps its exports as thin wrappers so every caller and test keeps working.

**Tech Stack:** Node (v26.5 on the dev machine) running `.ts` directly via type stripping, `node:test`, no dependencies (as today).

**Spec:** `docs/superpowers/specs/2026-12-09-w8-cross-runtime-design.md` (sections 1, 3, 5; phases 0 and 1).

## Global Constraints

- No new npm dependencies. Node built-ins only.
- No new outbound network calls from Orchestra. Phase 0 makes **no paid model calls**; fixture capture with real CLIs needs the user's approval and belongs to the phase 4 plan.
- A Claude-only host sees no change in behaviour, cost or argv. The golden argv test (Task 2) is the proof and must pass unchanged after every later task.
- Agent CLIs are called **runtimes** in code and docs. "Harness" keeps its current meaning (`harness/v1`).
- `harness/v1/*` and `scorer/*` are not edited in this plan.
- Existing exports of `src/agent.ts` (`buildArgs`, `buildCommand`, `wrapCommand`, `makeClaudeRunner`, `claudeRunner`, `extractJson`, `parseWorkerOutcome`, `preflight`, types) keep their names and signatures.
- Docs follow the repo style: no em dashes.
- `npm test` passes after every task.

## Deviation from the spec (flag to the user)

Spec section 4 (neutral tool names and neutral `toolCounts`) is **moved to the phase 4 plan**. Reason: cache discipline sorts `allowedTools` (`src/conductor.ts:1000`), so renaming tools in `AgentRequest` reorders the Claude argv and breaks the "no behaviour change" promise. Phase 1 treats the existing Claude-style names in `AgentRequest` as Orchestra's canonical tool vocabulary; the first non-Claude adapter maps from them.

Also not in this plan, although spec phase 1 lists them (found by the final review, 2026-12-09; approved by the user 2026-12-10):

- **Fake adapter:** the simulator stays a raw `Runner` mapped to `claude-code`. Moves to the phase 2 plan, where the conformance suite needs configurable capabilities.
- **Adapter registry:** the router has a fixed runtime list. Moves to the phase 3 plan, which adds detection.
- **Tiers instead of literal model names** in `harness/v1/config.json`, `judgeTiers.cheapModel` and `scorer/config.json`: not done, because this plan does not edit `harness/v1` or `scorer/`. `judgeTiers.cheapModel` moves to phase 5 (routing); the harness and scorer changes move to phase 7 (candidate harness `v2`, scorer preference list).
- **Adapter interface:** phase 1 ships `argv` and `parser` only. `build` with `env` and `files`, `detect`, `probe`, `classifyError` and `fixHint` are added by the phases that use them (2 and 3).

## Review Focus

1. **User config with legacy keys:** `.orchestra/config.json` with `"provider": "claude"` keeps working; `"provider": "nope"` still fails with `unknown model provider "nope"`. Test in Task 5.
2. **Claude tool patterns in config** (`Bash(git push:*)`, `WebSearch`, an unknown `mcp__x__y`) produce the same argv as before. Golden case in Task 2.
3. **Multi-result sessions** (background task resumes) keep summed turns and usage, last cost, kept structured output. Existing `test/agent-runner.test.ts` must pass unedited in Task 3.
4. **Error text** of spawn failure, timeout and missing result stays byte-identical (`claude exited 1 without a result. …`, `claude killed by SIGTERM after the 5ms timeout after a result`). Test in Task 3.
5. **Sandboxed sessions** (srt, docker, claude backend) produce the same command and args. Golden cases in Task 2.

---

### Task 1: Phase 0 spike, CLI capability record

**Files:**
- Create: `docs/research/runtimes.md`

**Interfaces:**
- Produces: the capability table that Tasks 3 to 5 encode for `claude-code`, and that the phase 3 to 6 plans encode for `codex`, `gemini` and `opencode`.

- [ ] **Step 1: Collect facts per CLI.** For Claude Code, Codex CLI, Gemini CLI and OpenCode, fill one row per cell below. Sources, in order: the CLI's official docs (use Context7 or the web-fetch agent), then `<cli> --help` and subcommand help on this machine. Run only no-spend commands (`--version`, `--help`, auth status). Each cell gets a value, the source (URL or command) and the CLI version, or "unsupported" or "unverified".

Cells: headless command; event stream format and a sample of the final result event; structured output (native flag or none); model flag and model id format; turn cap; dollar budget cap; cost reported (field name); token usage reported (field names, and whether cached tokens are a subset of input); tool restriction mechanism; native read-only mode; pre-tool hook support (name, payload shape, can it deny); policy or permission file format; auth status command with no spend; credential env vars; model API hosts for egress; min version this applies to.

- [ ] **Step 2: Answer the spec's open questions in a "Findings" section.** At least: does Codex support a pre-tool hook that can deny (decides `guard: hook` vs `none` for Codex); can Gemini's policy engine and OpenCode's permission config express each `guard.decide()` rule (holdout path read, `git push`, network commands, secret paths, scorer writes); which CLIs report dollar cost.

- [ ] **Step 3: Verify the doc.** Every cell has a source or is marked "unverified". No em dashes: `grep -c "—" docs/research/runtimes.md` prints `0`.

- [ ] **Step 4: Commit**

```bash
git add docs/research/runtimes.md
git commit -m "docs(w8): phase 0 capability record for agent CLIs"
```

---

### Task 2: Golden argv fixture for the Claude runtime

**Files:**
- Create: `test/runtime-golden.test.ts`
- Create: `test/fixtures/runtimes/claude-code/argv-golden.json`

**Interfaces:**
- Consumes: `buildCommand(req: AgentRequest): { command: string; args: string[] }` from `src/agent.ts` (current code).
- Produces: the fixture file every later task is checked against.

- [ ] **Step 1: Write the test with its request matrix.** Export `GOLDEN_CASES: Array<{ name: string; req: AgentRequest }>` from the test file. Cases (fixed `cwd`, `prompt`, `system`, `model`, `budgetUsd` values; `env: {}`; `settingsDir` fixed to a temp path made once per run and replaced by `<SETTINGS_DIR>` before comparison, same for `cwd` → `<CWD>` and the package root → `<PKG>`):
  - `minimal`: role worker, no optional fields.
  - `maxTurns-schema`: `maxTurns: 4`, `schema: { type: 'object' }`.
  - `read-only-judge`: the judge tool set from `src/conductor.ts:1356-1358`.
  - `config-patterns`: `allowedTools` from `src/store.ts:13`, `disallowedTools` `['WebFetch', 'WebSearch', 'Bash(git push:*)', 'mcp__x__y']`, `permissionMode: 'plan'`.
  - `sandbox-claude`, `sandbox-srt`, `sandbox-docker`: one each, with a minimal `SandboxPolicy` built the way `test/sandbox-wiring.test.ts` builds one.

Test `golden: claude argv is unchanged` compares `normalize(buildCommand(req))` for every case to the fixture entry with the same name. When `UPDATE_GOLDEN=1` it writes the fixture instead and passes.

- [ ] **Step 2: Generate the fixture from the current code**

Run: `UPDATE_GOLDEN=1 node --test test/runtime-golden.test.ts`
Expected: PASS, and `test/fixtures/runtimes/claude-code/argv-golden.json` holds 7 entries.

- [ ] **Step 3: Run without the flag**

Run: `node --test test/runtime-golden.test.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add test/runtime-golden.test.ts test/fixtures/runtimes/claude-code/argv-golden.json
git commit -m "test(w8): golden argv fixture for the claude runtime"
```

---

### Task 3: Adapter contract, shared session loop, Claude adapter

**Files:**
- Create: `src/runtimes/types.ts`, `src/runtimes/session.ts`, `src/runtimes/claude-code.ts`
- Modify: `src/agent.ts` (move argv building and stream parsing out; keep exports as wrappers)
- Test: `test/runtime-claude.test.ts`; existing `test/agent-runner.test.ts`, `test/sandbox-wiring.test.ts`, `test/container.test.ts`, `test/runtime-golden.test.ts` unedited

**Interfaces:**
- Produces, in `src/runtimes/types.ts`:

```ts
export type RuntimeId = 'claude-code';
export interface RuntimeCapabilities {
  guard: 'hook' | 'policy' | 'none';
  structuredOutput: 'native' | 'prompted';
  budgetCap: boolean; turnCap: boolean; reportsCost: boolean; reportsTokens: boolean;
  toolRestriction: boolean; writeTools: boolean;
  sandboxes: Array<'srt' | 'docker' | 'native'>;
  egressHosts: string[]; envNames: RegExp;
}
export interface StreamParser {
  line(line: string): void;                                  // one stdout line, already split
  result(): Omit<AgentResult, 'durationMs'> | null;         // null: no result event seen
  lastText(): string;
}
export interface RuntimeAdapter {
  id: RuntimeId;
  binary: string;                                            // also the name used in error text
  vendorFamily: string;
  capabilities: RuntimeCapabilities;
  argv(req: AgentRequest): string[];                         // inner argv, binary first
  parser(req: AgentRequest): StreamParser;
}
```

- Produces, in `src/runtimes/session.ts`: `spawnSession(adapter: RuntimeAdapter, req: AgentRequest, spawnFn?: SpawnFn): Promise<AgentResult>` and `makeRuntimeRunner(adapter: RuntimeAdapter, spawnFn?: SpawnFn): Runner`.
- Produces, in `src/runtimes/claude-code.ts`: `export const claudeCode: RuntimeAdapter`, with `binary: 'claude'`, `vendorFamily: 'anthropic'`, and capabilities `guard 'hook'`, `structuredOutput 'native'`, `budgetCap true`, `turnCap true`, `reportsCost true`, `reportsTokens true`, `toolRestriction true`, `writeTools true`, `sandboxes ['srt','docker','native']`, `egressHosts ['api.anthropic.com']`, `envNames /^(ANTHROPIC_|CLAUDE_)/`.
- `src/agent.ts` keeps: `buildArgs(req)` = `claudeCode.argv(req).slice(1)`; `buildCommand(req)` = `wrapCommand(req.sandbox, req.cwd, req.env, claudeCode.argv(req))`; `makeClaudeRunner(spawnFn)` = `makeRuntimeRunner(claudeCode, spawnFn)`; `wrapCommand` stays in `agent.ts` (shared by all runtimes and by the sandbox probes).

- [ ] **Step 1: Write the failing tests** in `test/runtime-claude.test.ts`:
  - `claude adapter: argv equals buildArgs with the binary first`: for each `GOLDEN_CASES` entry (import from `test/runtime-golden.test.ts`), `assert.deepEqual(claudeCode.argv(req), ['claude', ...buildArgs(req)])`.
  - `session: spawn error names the binary`: a `SpawnFn` whose child emits `error` with message `ENOENT` resolves `{ ok: false, error: 'spawn claude failed: ENOENT' }`.
  - `session: no result event`: child writes nothing to stdout, stderr `boom`, closes with code 1: `error === 'claude exited 1 without a result. boom'`.
  - `session: timeout after a result`: same shape as the existing timeout test, `error === 'claude killed by SIGTERM after the 5ms timeout after a result'`.
  - `parser: tool_use calls onAction with summarizeTool text and counts tools`: one assistant message with a `Read` tool_use on `file_path: 'a.ts'`: `onAction` receives `'Read a.ts'`, result `toolCounts` is `{ Read: 1 }`.

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/runtime-claude.test.ts`
Expected: FAIL, cannot find module `../src/runtimes/claude-code.ts`.

- [ ] **Step 3: Implement.** Move `guardSettings` and the argv list from `buildArgs` into `claudeCode.argv`. Move the body of `handle()` in `makeClaudeRunner` (lines 168 to 222 today, including the multi-result comment block with its evidence) into `claudeCode.parser`. Move the spawn, timer, stdout split, log file, `error` and `close` handling into `spawnSession`, using `adapter.binary` where the text says `claude`. The `onAction` and log file behaviour stays in `spawnSession`; the parser receives `req` for `onAction`.

- [ ] **Step 4: Run the new and existing runner tests**

Run: `node --test test/runtime-claude.test.ts test/agent-runner.test.ts test/sandbox-wiring.test.ts test/container.test.ts test/runtime-golden.test.ts`
Expected: PASS, with no edits to the four existing files.

- [ ] **Step 5: Run the full suite**

Run: `npm test`
Expected: all pass (650 before this plan plus the new tests).

- [ ] **Step 6: Commit**

```bash
git add src/runtimes src/agent.ts test/runtime-claude.test.ts
git commit -m "refactor(w8): claude runtime adapter and shared session loop"
```

---

### Task 4: Model table keyed by runtime

**Files:**
- Modify: `src/models.ts`
- Test: `test/models.test.ts` (existing assertions stay; add new ones)

**Interfaces:**
- Consumes: `RuntimeId` from `src/runtimes/types.ts`.
- Produces:

```ts
export interface RuntimeModels { tiers: Record<Tier, Capability>; known: string[] }
export const RUNTIME_MODELS: Record<string, RuntimeModels>;     // key 'claude-code'
export const PROVIDER_ALIASES: Record<string, string>;          // { anthropic: 'claude-code', claude: 'claude-code' }
export function runtimeForModel(name: string, table?: Record<string, RuntimeModels>): string | undefined;
```

`CAPABILITIES` stays exported (derived from `RUNTIME_MODELS`, keyed by both `anthropic` and `claude-code`) so existing tests and callers are unchanged. `DEFAULT_PROVIDER` stays `'anthropic'`. `known` for `claude-code`: `['opus', 'sonnet', 'haiku']`; any name starting with `claude-` also maps to `claude-code`.

- [ ] **Step 1: Write the failing tests**
  - `resolveModel accepts the runtime id`: `resolveModel('strong', 'claude-code') === 'opus'`.
  - `runtimeForModel`: `'opus'` and `'claude-sonnet-x'` give `'claude-code'`; `'gpt-x'` gives `undefined`.
  - `aliases`: `PROVIDER_ALIASES.anthropic === 'claude-code'` and `PROVIDER_ALIASES.claude === 'claude-code'`.

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/models.test.ts`
Expected: FAIL on the new tests only.

- [ ] **Step 3: Implement** `RUNTIME_MODELS`, `PROVIDER_ALIASES`, `runtimeForModel`; make `resolveModel` look up `PROVIDER_ALIASES[provider] ?? provider` in `RUNTIME_MODELS`. Keep the existing error text (`Unknown provider "…" for tier "…". Known providers: …`) and keep the `Object.hasOwn` guard that rejects `toString`.

- [ ] **Step 4: Run tests**

Run: `node --test test/models.test.ts test/harness.test.ts test/runtime-golden.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/models.ts test/models.test.ts
git commit -m "refactor(w8): model tiers keyed by runtime, provider aliases"
```

---

### Task 5: Runtime router replaces ModelProvider; every caller goes through it

**Files:**
- Create: `src/runtimes/router.ts`
- Delete: `src/provider.ts`, `test/provider.test.ts` (replaced by `test/runtime-router.test.ts`)
- Modify: `src/conductor.ts:30,492,528` (provider to router), `src/cli.ts:107-109` (`runner()` builds the router), `src/types.ts:293` (comment on `provider`), `CHANGELOG.md` (Unreleased, Changed), `docs/architecture.md` (one paragraph on runtimes)
- Test: `test/runtime-router.test.ts`; existing `test/cost-wiring.test.ts:235-243` stays unedited

**Interfaces:**
- Consumes: `RuntimeId`, `RuntimeAdapter` (Task 3), `PROVIDER_ALIASES` (Task 4), `claudeRunner` from `src/agent.ts`.
- Produces:

```ts
export interface RuntimeRouter {
  primary: RuntimeId;
  run(req: AgentRequest): Promise<AgentResult>;
}
// Picks the primary from config: `runtimes.order[0]` if set, else the legacy `provider` key, else 'claude-code'.
// Throws `unknown model provider "<name>" (supported: claude, claude-code)` for anything else.
export function primaryRuntime(cfg: { provider?: string; runtimes?: { order?: string[] } }): RuntimeId;
export function createRouter(cfg: { provider?: string; runtimes?: { order?: string[] } }, runners: Partial<Record<RuntimeId, Runner>>): RuntimeRouter;
```

`createRouter` throws `no runner for runtime "<id>"` if the primary has no runner. `ProjectConfig` gains optional `runtimes?: { order?: string[] }`; nothing else of the spec's `runtimes` block is added in this plan.

- [ ] **Step 1: Write the failing tests** in `test/runtime-router.test.ts`:
  - `primaryRuntime: default, legacy provider, order`: `{}` → `'claude-code'`; `{ provider: 'claude' }` → `'claude-code'`; `{ runtimes: { order: ['claude-code'] } }` → `'claude-code'`.
  - `primaryRuntime: unknown is rejected`: `{ provider: 'gpt' }` throws `/unknown model provider "gpt"/`.
  - `router: passes the identical request to the primary runner`: port of the old `test/provider.test.ts` case: the runner receives the same object and its result is returned unchanged.
  - `router: missing runner`: `createRouter({}, {})` throws `/no runner for runtime "claude-code"/`.

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/runtime-router.test.ts`
Expected: FAIL, cannot find module `../src/runtimes/router.ts`.

- [ ] **Step 3: Implement the router**, then switch callers: the conductor builds `createRouter(this.cfg, { 'claude-code': opts.runner })` and calls `this.router.run(...)` where it called `this.provider.run(...)`; `cli.ts` `runner()` returns `createRouter(storeConfigOrDefault, { 'claude-code': claudeRunner }).run` (or the fake runner under `ORCHESTRA_RUNNER=fake`), so evolve, bench, scorer and resume get a router-backed `Runner` with their signatures unchanged. Delete `src/provider.ts` and `test/provider.test.ts`.

- [ ] **Step 4: Run tests**

Run: `node --test test/runtime-router.test.ts test/cost-wiring.test.ts test/runtime-golden.test.ts && npm test`
Expected: PASS, with `test/cost-wiring.test.ts` unedited.

- [ ] **Step 5: Docs.** CHANGELOG under `[Unreleased]` → `### Changed`: one entry saying agent sessions now run through a runtime adapter and router (`src/runtimes/`), Claude Code is the only runtime, behaviour and argv are unchanged, and `provider: "claude"` still works. `docs/architecture.md`: one paragraph naming `RuntimeAdapter`, `spawnSession` and `RuntimeRouter`, and the term "runtime" vs "harness". No em dashes.

- [ ] **Step 6: Commit**

```bash
git add -A src test CHANGELOG.md docs/architecture.md
git commit -m "refactor(w8): runtime router replaces ModelProvider for every caller"
```

---

## After this plan

Next plans, one per spec phase: phase 2 (orchestrator-owned controls), phase 3 (detection, config, auto sandbox), phase 4 (Codex adapter, neutral tool names moved here, fixture capture with approval), phase 5 (routing and failover), phase 6 (Gemini, OpenCode), phase 7 (evolve, scorer preference list, docs).
