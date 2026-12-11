# W8 Phase 3: Detection and Config Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Orchestra detects which runtimes are installed and logged in, configures itself from that in `orchestra init`, explains it in `orchestra doctor`, picks the primary at run start, and turns on srt or docker by itself for a runtime it cannot guard.

**Architecture:** Each adapter gains `minVersion`, `detect(deps)`, `probe(deps)` and `fixHint(result)`. Detection deps (`which`, `exec`, `env`) are injected so every test runs without real CLIs. A registry lists the production adapters in default preference order. A pure `selectRuntimes()` turns config plus detection into the run's primary runtime. The CLI runs detection once per process and builds the router from the selection. The conductor reuses that router instead of wrapping it a second time. `doctor` and `init` render and write the same detection data.

**Tech Stack:** TypeScript on Node (type stripping), `node:test`, no dependencies.

**Spec:** `docs/superpowers/specs/2026-12-09-w8-cross-runtime-design.md` (sections 1, 2, 7, 8, 11, 12; phase 3 row). Deferred items: the phase 0-1 plan moved the **adapter registry** and the `detect`, `probe` and `fixHint` parts of the adapter interface here. The phase 2 plan moved **`runtimeVersion`** and the **price staleness warning** here.

## Global Constraints

- No new npm dependencies. Node built-ins only.
- No new outbound network calls from Orchestra. Detection is `PATH` lookup, `--version` and a local auth status command, and never makes a model call (anti-goal: "Detection spends money or makes network calls at every run start"). Only `doctor`'s probe makes a model call, as `preflight()` does today.
- A Claude-only host sees no change in session argv, cost, retries or prompts. The golden argv test stays green, unedited.
- Keys are never logged or written. Detection reads env variable **names** only, never values. `claude auth status` output carries the user's email and org: parse `loggedIn` and drop the rest; never write it to logs, snapshots or test fixtures.
- Existing exports of `src/agent.ts` keep their names and signatures (`preflight` included).
- Docs: no em dashes.
- `npm test` passes after every task.

## Verified CLI facts (2026-12-11, Claude Code 2.1.345)

- `claude --version` prints `2.1.345 (Claude Code)`.
- `claude auth status --json` (default is JSON) exits 0, ran in 0.13s with no model call, and prints an object whose keys include `loggedIn` (boolean), `authMethod` (`"claude.ai"` for a subscription login), `apiProvider` (`"firstParty"`), plus personal fields (email, org). Only `loggedIn` is used.
- Not verified: what `loggedIn` reports for API-key-only, Bedrock or Vertex users. The plan treats `loggedIn: false` with a credential variable set as `unknown-auth`, which still runs (spec section 5: unknown-auth counts as available).
- Record these in `docs/research/runtimes.md` (Task 6).

## Decisions in this plan (flag to the user)

1. **Claude logged out or too old now refuses at run start.** Today such a run starts and every session fails. After this plan `orchestra run` exits 1 before any agent call with the fix hint (`run: claude auth login`, or `update Claude Code to 2.1.310 or later`). This is the spec's run-start rule; it is the only visible change on a Claude-only host apart from the new `doctor` output and the ~0.2s detection at start.
2. **`ORCHESTRA_RUNNER=fake` skips detection** and treats `claude-code` as available with no version, so the simulator, `npm run demo` and every CLI test stay deterministic. `ORCHESTRA_RUNTIME_DETECT` overrides detection for tests and CI, like `ORCHESTRA_SANDBOX_DETECT`.
3. **`runtimes.roles`, `runtimes.tiers` and `runtimes.failover` are not added yet.** Nothing reads them before phase 5, and writing `failover: true` now would promise a feature that does not exist. `init` writes `runtimes.order` only. This plan adds `order: "auto"` and `runtimes.disabled`.
4. **`policy` guard counts as unguarded** until a runtime ships a conformance test that proves each deny rule fires (spec section 7). No adapter has one yet, so only `hook` skips the automatic sandbox.
5. **Fix for a double router.** The CLI passes a router-wrapped runner to the conductor, which wraps it in a second router. On Claude retries are off so nothing changes today, but on any other runtime retries and the schema prompt would apply twice. The conductor now reuses a router it is handed (Task 3).

## Review Focus

1. **Claude user with only `ANTHROPIC_API_KEY`, or Bedrock or Vertex env, and `loggedIn: false`:** must not be refused; status `unknown-auth`, run proceeds. Test in Task 1.
2. **`claude auth status` hangs, is missing (older CLI) or prints non-JSON:** detection finishes within its timeout and reports `unknown-auth`, never crashes or blocks a run. Test in Task 1.
3. **Hand-edited or corrupt `.orchestra/runtimes.detected.json`:** ignored and re-detected; `doctor` and `run` never crash on it. Test in Task 2.
4. **Resume of a run recorded before W8 (no `runtime` field), or whose runtime is now unavailable:** loads; selection applies at resume as at start and refuses with the fix hint when nothing is available. Test in Task 3.
5. **Unguarded runtime with `--sandbox claude`, or resume with stored isolation `none`:** refused with fix steps, not run unguarded (anti-goal 1). Test in Task 4.

---

### Task 1: Detection on the adapter

**Files:**
- Create: `src/runtimes/detect.ts`
- Modify: `src/runtimes/types.ts`, `src/runtimes/claude-code.ts`, `src/runtimes/fake.ts`
- Test: `test/runtime-detect.test.ts`

**Interfaces:**
- Produces (in `types.ts`):
  - `type DetectStatus = 'available' | 'logged-out' | 'unknown-auth' | 'too-old' | 'absent'`
  - `interface DetectResult { runtime: RuntimeId; status: DetectStatus; path?: string; version?: string; checkedAt: string; detail?: string; probe?: ProbeResult }`
  - `interface ProbeResult { ok: boolean; detail: string; at: string }`
  - `interface DetectDeps { which(cmd: string): string | undefined; exec(cmd: string, args: string[], timeoutMs: number): { status: number | null; stdout: string; stderr: string }; env: Record<string, string | undefined>; now(): Date }`
  - `RuntimeAdapter` gains `minVersion: string`, `detect(deps: DetectDeps): DetectResult`, `probe(deps: DetectDeps): ProbeResult`, `fixHint(d: DetectResult): string | undefined`.
- Produces (in `detect.ts`): `compareVersions(a: string, b: string): number` (dotted numeric, missing parts are 0), `parseVersion(out: string): string | undefined` (first `\d+(\.\d+)+`), `realDetectDeps(): DetectDeps` (`which` scans `PATH`; `exec` is `spawnSync` with `encoding: 'utf8'` and the timeout), `detectAll(adapters: RuntimeAdapter[], deps: DetectDeps): DetectResult[]`.

- [ ] **Step 1: Write the failing tests** with a stub `deps` (a `which` map, an `exec` table keyed by `cmd args.join(' ')`, a fixed `now`):

```ts
test('claude detect: logged in and recent is available with path and version', () => {
  const d = claudeCode.detect(stub({ which: { claude: '/bin/claude' }, exec: { 'claude --version': ok('2.1.345 (Claude Code)'), 'claude auth status --json': ok('{"loggedIn":true,"email":"x@y"}') } }));
  assert.deepEqual({ s: d.status, v: d.version, p: d.path }, { s: 'available', v: '2.1.345', p: '/bin/claude' });
  assert.ok(!JSON.stringify(d).includes('x@y')); // personal fields never kept
});
test('claude detect: not on PATH is absent and never execs', ...);           // status 'absent', exec table empty, calling exec throws
test('claude detect: below 2.1.310 is too-old', ...);                        // '2.1.300 (Claude Code)' -> 'too-old'
test('claude detect: loggedIn false and no credential env is logged-out', ...);
test('claude detect: loggedIn false with ANTHROPIC_API_KEY is unknown-auth', ...);   // also CLAUDE_CODE_USE_BEDROCK=1, CLAUDE_CODE_USE_VERTEX=1
test('claude detect: auth status fails, times out or prints non-JSON is unknown-auth', ...); // status 1; status null (timeout); 'not json'
test('claude detect: unparseable version keeps auth status and leaves version unset', ...);
test('claude fixHint names the command for each status', ...);
// absent: 'install Claude Code: npm install -g @anthropic-ai/claude-code'; logged-out: 'run: claude auth login';
// too-old: 'update Claude Code to 2.1.310 or later'; available and unknown-auth: undefined
test('compareVersions orders dotted versions numerically', ...);             // 2.1.310 > 2.1.31, 2.1 == 2.1.0
test('fake adapter detect reports its configured status', ...);              // makeFakeAdapter({}, { detect: 'logged-out' })
```

- [ ] **Step 2: Run** `node --test test/runtime-detect.test.ts`. Expected: FAIL, `detect` is not a function.

- [ ] **Step 3: Implement.** Claude: `minVersion: '2.1.310'` (the result-shape floor from `docs/research/runtimes.md`). Version via `claude --version` (timeout 5000). Auth via `claude auth status --json` (timeout 5000); read `loggedIn` only. The credential variables checked by name are `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`. Order of checks: absent, too-old, then auth. `probe(deps)` runs the same argv as `preflight()` through `deps.exec` (timeout 90000) and returns `{ ok, detail, at }` with the same detail strings. Leave `preflight()` itself unchanged. Fake: `makeFakeAdapter(caps, opts: { detect?: DetectStatus; probeOk?: boolean } = {})`, `minVersion: '0'`, default `available`.

- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** `feat(w8): runtime detection on the adapter (detect, probe, fixHint)`.

### Task 2: Registry, selection and the detection snapshot

**Files:**
- Create: `src/runtimes/registry.ts`, `src/runtimes/select.ts`
- Modify: `src/runtimes/router.ts` (`primaryRuntime` accepts `"auto"`; `DEFAULT_ADAPTERS` comes from the registry), `src/types.ts` (`runtimes.order?: string[] | 'auto'`, `runtimes.disabled?: string[]`)
- Test: `test/runtime-select.test.ts`

**Interfaces:**
- Consumes: `DetectResult`, `RuntimeAdapter.fixHint` (Task 1).
- Produces:
  - `registry.ts`: `DEFAULT_ORDER = ['claude-code', 'codex', 'gemini', 'opencode']` (spec section 2), `productionAdapters(): RuntimeAdapter[]` (today `[claudeCode]`, in `DEFAULT_ORDER`), `adapterMap(list): Partial<Record<RuntimeId, RuntimeAdapter>>`.
  - `select.ts`: `interface Selection { primary: RuntimeId; version?: string; order: RuntimeId[]; skipped: { runtime: string; status: DetectStatus; hint?: string }[]; fallback?: { from: RuntimeId; reason: DetectStatus } }`; `selectRuntimes(cfg: RouterConfig, detected: DetectResult[], adapters: RuntimeAdapter[]): Selection` (throws `Error` with every fix hint when nothing usable is left).
  - `readSnapshot(dir: string): DetectResult[] | undefined` and `writeSnapshot(dir: string, results: DetectResult[]): void` on `<dir>/runtimes.detected.json`, shape `{ version: 1, results }`.

Selection rules (spec sections 2 and 5): configured order is `runtimes.order`, else `[provider]` mapped through `PROVIDER_ALIASES`, else `"auto"`. `"auto"` is `DEFAULT_ORDER` filtered to known adapters. Unknown names keep today's error `unknown model provider "<name>" (supported: claude, ...)`. Remove `runtimes.disabled`. Usable means `available` or `unknown-auth` and `capabilities.writeTools`. `available` ones come before `unknown-auth` ones, each group in configured order. `fallback` is set when the configured first runtime is not the chosen primary. `skipped` lists every configured runtime that was not usable.

- [ ] **Step 1: Write the failing tests:**

```ts
test('claude-only host: primary claude-code, no fallback, no skipped', ...);
test('legacy provider "claude" and order "auto" both select claude-code', ...);
test('unknown runtime name keeps the provider error text', ...);          // order ['nope'] throws /unknown model provider "nope"/
test('logged-out primary falls back to the next usable runtime and says so', ...); // order ['claude-code','fake'], claude logged-out -> primary 'fake', fallback { from: 'claude-code', reason: 'logged-out' }
test('unknown-auth is usable but ordered after confirmed auth', ...);
test('disabled runtimes are never selected', ...);
test('a runtime without writeTools cannot be primary', ...);
test('nothing usable throws with every fix hint', ...);                    // message contains 'run: claude auth login'
test('snapshot round-trips and a corrupt or hand-edited file reads as undefined', ...); // '{', '[]', '{"version":2}', results not an array
```

- [ ] **Step 2: Run** `node --test test/runtime-select.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement** as specified. `primaryRuntime(cfg)` keeps its signature. With `order: "auto"` it returns the first known runtime in `DEFAULT_ORDER`. With a non-list, non-`"auto"` value it throws the existing message, extended to say `or "auto"`.

- [ ] **Step 4: Run** the test, then `npm test`. Expected: PASS, all pass (the router tests unchanged).

- [ ] **Step 5: Commit** `feat(w8): runtime registry, selection and detection snapshot`.

### Task 3: Selection at run start, one router per run, runtime version on rows

**Files:**
- Modify: `src/runtimes/router.ts`, `src/conductor.ts`, `src/cli.ts`, `src/types.ts`
- Test: `test/runtime-router.test.ts`, `test/conductor.test.ts`, `test/cli.test.ts`

**Interfaces:**
- Consumes: `selectRuntimes`, `readSnapshot`, `writeSnapshot`, `detectAll`, `realDetectDeps`, `productionAdapters`.
- Produces:
  - `RouterOptions` gains `selection?: Selection`. When given, it sets the primary (not `primaryRuntime(cfg)`).
  - `RuntimeRouter` gains `version?: string` and `fallback?: Selection['fallback']`.
  - `routerOf(run: Runner): RuntimeRouter | undefined` is backed by a module `WeakMap` that `createRouter` fills.
  - `Run` gains `runtimeFallback?: { from: string; reason: string }`.
  - `cli.ts` gets `detectRuntimes(store: Store | null): DetectResult[]` with these rules:
    - `ORCHESTRA_RUNTIME_DETECT` set: comma list of `id` or `id=status`; `none` means empty.
    - Else `ORCHESTRA_RUNNER=fake`: `[{ runtime: 'claude-code', status: 'available' }]`.
    - Else `detectAll(productionAdapters(), realDetectDeps())`.
    - Writes the snapshot when `store` exists, keeping a stored `probe` whose runtime and version match.

- [ ] **Step 1: Write the failing tests:**

```ts
// runtime-router.test.ts
test('selection sets primary, version and fallback on the router', ...);
test('routerOf returns the router for its run function and undefined for a plain runner', ...);
// conductor.test.ts
test('conductor reuses a router it is handed: prompted schema appended once, version on ledger rows', ...);
// fake adapter (prompted) behind createRouter with selection {primary:'fake', version:'9.9.9'}; the runner sees the schema prompt exactly once; LedgerRow.runtimeVersion === '9.9.9'
test('run records runtimeFallback when selection fell back', ...);
test('resume of a run with no runtime field loads and runs', ...);
// cli.test.ts (spawned CLI, ORCHESTRA_RUNNER=fake)
test('run refuses before any agent call when no runtime is usable', ...);
// ORCHESTRA_RUNTIME_DETECT='claude-code=logged-out' -> exit 1, stderr contains 'run: claude auth login', no run file written
test('run logs skipped runtimes once and proceeds on the next', ...);     // detection via env, primary still claude-code when available
```

- [ ] **Step 2: Run** `node --test test/runtime-router.test.ts test/conductor.test.ts test/cli.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - `cli.ts` `runner(store)`: detect, select (`die` with the selection error), then `createRouter(cfg, { [primary]: base }, adapterMap(productionAdapters()), { selection })`.
  - Log each skipped runtime once to stderr: `orchestra: <runtime> <status>, skipped (<hint>)`.
  - Log a fallback once: `orchestra: primary <from> is <reason>; using <primary> for this run`.
  - Conductor constructor: `this.router = routerOf(opts.runner) ?? createRouter(this.cfg, { 'claude-code': opts.runner })`.
  - Set `runtimeFallback` on new runs from `this.router.fallback`.
  - Set `runtimeVersion: this.router.version` on `LedgerRow`, next to `runtime`, only when defined.
  - Resume goes through the same `runner(store)`, so selection applies there too.

- [ ] **Step 4: Run** the tests, then `npm test`. Expected: PASS, all pass, the golden argv test unedited.

- [ ] **Step 5: Commit** `feat(w8): select the runtime at run start; one router per run; runtimeVersion on ledger rows`.

### Task 4: Automatic sandbox for runtimes Orchestra cannot guard

**Files:**
- Modify: `src/cli.ts` (`resolveSandbox`, `resumeIsolation` call sites)
- Create: `src/runtimes/guard-sandbox.ts`
- Test: `test/runtime-guard-sandbox.test.ts`

**Interfaces:**
- Consumes: `RuntimeCapabilities.guard`, the `SandboxProbe` shape in `cli.ts` (`srt`, `docker`, `reason`).
- Produces: `guardSandbox(runtime: string, guard: RuntimeCapabilities['guard'], chosen: 'srt' | 'claude' | 'docker' | null, probe: { srt: boolean; docker?: boolean; reason: string }): { backend: 'srt' | 'claude' | 'docker' | null; log?: string } | { refuse: string }`.

Rules (spec section 7; decision 4): `guard === 'hook'` returns `chosen` unchanged. Otherwise:
- `chosen` is `srt` or `docker`: keep it.
- `chosen` is `claude`: refuse. The Claude sandbox is Claude only.
- `chosen` is null: pick `srt` if the probe found it, else `docker`, with `log: 'orchestra: <runtime> has no verified guard; running sessions inside <backend>'`.
- Neither is installed: refuse with `<runtime> has no verified guard, so Orchestra needs srt or docker to protect the holdout and secrets. Install srt (sandbox-runtime) or docker, or switch runtime.`

- [ ] **Step 1: Write the failing tests:**

```ts
test('hook guard (claude-code) keeps the chosen backend, including none', ...);
test('unguarded runtime with no sandbox picks srt, then docker, and logs it', ...);
test('unguarded runtime with nothing installed refuses with fix steps', ...);
test('unguarded runtime refuses the claude sandbox', ...);
test('policy guard is treated as unguarded until verified', ...);
```

- [ ] **Step 2: Run** `node --test test/runtime-guard-sandbox.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement** `guardSandbox`, then wire it in `cmdRun` after `resolveSandbox` and in `cmdResume` after `resumeIsolation`. Both use the primary's capabilities from the selection. `refuse` goes to `die`, `log` to stderr and a run event. On resume, an auto-picked backend that differs from the stored isolation still goes through the existing resume isolation check, so a weaker resume stays refused.

- [ ] **Step 4: Run** the test, then `npm test`. Expected: PASS, all pass (sandbox-wiring tests unchanged: claude-code is `hook`).

- [ ] **Step 5: Commit** `feat(w8): automatic srt or docker for runtimes without a verified guard`.

### Task 5: `orchestra doctor` and `orchestra init` from detection

**Files:**
- Create: `src/runtimes/doctor.ts`
- Modify: `src/cli.ts` (`cmdDoctor`, `init`, `cmdDemo`, usage text)
- Test: `test/runtime-doctor.test.ts`, `test/cli.test.ts`

**Interfaces:**
- Consumes: `detectAll`, `selectRuntimes`, `readSnapshot`, `writeSnapshot`, `RuntimeAdapter.probe`, `PRICES`, `Price.checkedAt`.
- Produces:
  - `doctorReport(input: { adapters: RuntimeAdapter[]; detected: DetectResult[]; cfg: RouterConfig; prices: PriceTable; now: Date; initialised: string | null }): { lines: string[]; ok: boolean }`.
  - `initRuntimes(detected: DetectResult[], adapters: RuntimeAdapter[]): { runtimes: { order: string[] | 'auto' }; lines: string[] }`.
  - `init(cwd?, quiet?, detected?: DetectResult[])`.

Doctor output:
- One line per adapter: `✓|✗|·`, runtime, status, version, guard mode, and `priced` / `reports cost` / `unpriced`.
- An indented `Fix: <hint>` line when a hint exists.
- The probe line for each usable runtime.
- `primary: <id>` from `selectRuntimes`, or the selection error.
- `price entry <runtime>:<model> checked <date> is older than 90 days` for stale entries (spec section 8).
- `<runtime> sessions are unpriced: runBudgetUsd covers priced sessions only` when the primary neither reports cost nor has a price entry.
- The existing initialised line.

`ok` is true when the selection succeeds and the primary's probe passed. `cmdDoctor` runs detection, then the probe for each usable runtime. It saves the results to the snapshot when initialised, prints the lines, and sets the exit code from `ok`. It still works outside a repo.

`init`:
- On a new config, write `runtimes.order` = the usable runtimes in `DEFAULT_ORDER`, or `"auto"` when none is usable.
- Write the snapshot.
- Print `runtimes     <order> (<why>)`, plus fix hints when none is usable.
- Never overwrite an existing config's `runtimes`.
- Init succeeds even with nothing detected (Orchestra can be set up before a CLI is installed).
- `cmdDemo` passes `[{ runtime: 'claude-code', status: 'available' }]`.

- [ ] **Step 1: Write the failing tests:**

```ts
test('doctor: claude available and probe ok reports ok with guard hook and reports cost', ...);
test('doctor: absent and logged-out runtimes show their fix hints and ok is false', ...);
test('doctor: stale price entry and unpriced primary are called out', ...); // a fake price table with checkedAt 2026-01-01, now 2026-12-11
test('init on a one-runtime host writes runtimes.order and doctor is ok with no edits', ...); // spec phase 3 exit check
test('init with nothing usable writes order "auto", prints fix hints and succeeds', ...);
test('init keeps an existing config runtimes untouched', ...);
// cli.test.ts
test('doctor via the CLI with ORCHESTRA_RUNTIME_DETECT=none exits 1 and prints the install hint', ...);
```

- [ ] **Step 2: Run** `node --test test/runtime-doctor.test.ts test/cli.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement** as specified. Change the usage line to `orchestra doctor   Detect agent runtimes, check auth, and show what Orchestra will use`, and add `ORCHESTRA_RUNTIME_DETECT` to the `Env:` block.

- [ ] **Step 4: Run** the tests, then `npm test`. Expected: PASS, all pass.

- [ ] **Step 5: Commit** `feat(w8): doctor and init configure Orchestra from detected runtimes`.

### Task 6: Docs

**Files:**
- Modify: `CHANGELOG.md` ([Unreleased] Added and Changed), `docs/configuration.md` (`runtimes.order` incl. `"auto"`, `runtimes.disabled`, `.orchestra/runtimes.detected.json`, `ORCHESTRA_RUNTIME_DETECT`), `docs/architecture.md` (detection, selection and the guard sandbox in the Runtimes paragraph), `docs/research/runtimes.md` (the verified facts above, dated 2026-12-11), `README.md` (the `doctor` line).

- [ ] **Step 1:** Write the entries. Under Changed, state decision 1 (logged-out or too-old Claude refuses at run start with a fix hint).
- [ ] **Step 2:** Run `grep -n "—" CHANGELOG.md docs/configuration.md docs/architecture.md docs/research/runtimes.md README.md`. Expected: no new matches. Then run `npm test`. Expected: all pass.
- [ ] **Step 3: Commit** `docs(w8): detection, runtimes config, doctor and init`.

---

Next plans: phase 4 (Codex adapter with its detect and probe, guard mode, egress hosts, docker image, real prices, recorded fixtures, neutral tool names), phase 5 (routing and failover, `runtimes.roles`, `runtimes.tiers`, `runtimes.failover`), phase 6, phase 7.
