# W8: cross-runtime Orchestra (design)

Written 2026-12-09. Status: approved 2026-12-09. Extends the W8 plan in [docs/research/llm-agnostic.md](../../research/llm-agnostic.md) and replaces its phase order. Epic: #89 (issues #90 to #105).

## Intent

**Orchestra must not depend on one vendor.** Today every agent session is `claude -p`. If Claude Code or Anthropic is unavailable, too expensive, or not allowed on a host, Orchestra cannot run at all.

After W8:

- Orchestra **detects which agent CLIs are installed and logged in on the host** and configures itself from them. Nothing is assumed about which CLI is present.
- Any role (planner, worker, judge, librarian, evolver) can run on any detected CLI that can do that role safely.
- **Routing works across CLIs.** Tiers, the planner cascade and judge tiers can resolve to models on different CLIs.
- **Failover is the default.** One primary CLI runs every role; if a session fails because of the CLI (outage, rate limit, auth, crash), that session is retried on the next available CLI.
- **Spreading roles across vendors is opt-in**, per role (for example workers on one vendor, judges on another).

Success test: on a host with Codex CLI and no Claude Code, plus srt or docker (or a verified Codex hook, section 7), `orchestra init` followed by `orchestra run "<goal>"` plans, works, judges and merges with no manual runtime config, and `orchestra doctor` explains what it found. Without any guard or sandbox the run refuses with fix steps.

## Terms

- **Runtime:** an agent CLI that runs one session (tool loop plus model): Claude Code, Codex CLI, Gemini CLI, OpenCode. The user calls these "harnesses". In code and docs they are **runtimes**, because "harness" already means Orchestra's own versioned prompts and config (`harness/v1`, evolve, promotion), and mixing the two would corrupt evolve's per-harness scores.
- **Adapter:** Orchestra code for one runtime: detect it, build its command, parse its output into an `AgentResult`.
- **Model ref:** what a role or tier points at: `"<runtime>:<model>"`, `"<runtime>:<tier>"`, or a bare tier or model (resolved on the primary runtime, which keeps today's configs valid).
- **Model-set fingerprint:** a hash of the resolved role-to-(runtime, model) map of a run.

## Goals

1. A runtime adapter contract, with Claude Code moved behind it and **no behaviour change** for a Claude-only host (byte-identical argv, golden test).
2. Adapters for Claude Code, Codex CLI, Gemini CLI and OpenCode.
3. Host detection and self-configuration in `orchestra init`, `orchestra doctor` and at run start.
4. Model routing across runtimes: tiers, planner cascade, judge tiers and the judge panel accept model refs on any available runtime.
5. Failover per session, on CLI-caused failures only.
6. Opt-in per-role runtime choice.
7. Safety and cost controls that do not depend on Claude Code features: guard, run spend ceiling, structured output.
8. Evolve and stats stay valid when model sets differ.

## Non-goals

- Installing CLIs or logging in. Orchestra reports what is missing and the command to fix it, and never runs installers or login flows.
- A native Orchestra agent loop over provider APIs (option 2 in Approaches). It may come later as one more adapter.
- Learned routers (RouteLLM-style). Routing stays rule based: tiers, cascades, failover. The ledger keeps logging outcomes so a learned router can be trained later.
- Windows support beyond what exists today.

## Anti-goals (failure even if it "works")

- A role runs **unguarded** because its runtime has no hook and no sandbox was required.
- An eval replay or the scorer **silently changes model** through failover, so evolve compares different model sets.
- A Claude-only host sees **any** change in behaviour, cost or argv.
- API keys are logged, written to run files, or passed to a runtime that does not need them.
- Detection spends money or makes network calls at every run start.

## Constraints

- No new npm dependencies. Node built-ins only, as today.
- No new outbound network calls from Orchestra itself. Runtimes call their own vendors, as `claude` does today.
- Every new capability is opt-in or degrades to today's behaviour.
- All CLI facts (flags, event shapes, hook support) must be checked against the installed CLI and its docs during the build, and recorded with version and date. The ones below were read from `--help` of codex-cli 0.166.0, gemini 0.66.0 and opencode 1.18.33 on 2026-12-09 and are **unverified beyond that**.

## Approaches

| Option | What | Trade-off | Decision |
|---|---|---|---|
| 1. CLI adapters | One thin adapter per agent CLI, wrapping its headless mode. Orchestra supplies what a CLI lacks. | Uses mature agent loops (best worker quality). Each CLI has its own flags, events and guard mechanism to maintain. | **Chosen** (user, 2026-12-09). It is the only option that fits "detect what is installed and use it". |
| 2. Native loop over provider APIs | Orchestra's own small tool loop (read, search, shell, edit) over OpenAI-compatible APIs. | Fully vendor neutral with only API keys. We build and maintain the tools, and worker quality trails mature CLIs. | Deferred. Can be added later as one more adapter. |
| 3. Gateway | Keep Claude Code and point it at other models (LiteLLM). | Near-zero code. Still depends on Claude Code, so it fails the intent. | Rejected. |

## Decided with the user

- Driver: vendor independence (not cost, not judge diversity).
- Self-configuration from host detection, not from a fixed list of installed tools.
- Routing mode: **both**. Failover by default, per-role spreading opt-in.
- Approach 1.
- **Unguardable runtimes (Q1, option a):** when a role's runtime has no verified hook or policy guard, Orchestra turns on srt or docker by itself if one is installed, and refuses with fix steps if neither is. A runtime's native read-only mode counts as tool restriction for read-only roles, never as holdout protection.
- **Scorer per host (Q2, option a):** the scorer has a pinned preference list, one entry per vendor; a host uses the first available. Scores compare only under the same scorer.
- **Unknown price (Q3, option a):** subscription-auth sessions and unpriced models report cost as n/a and are capped by turns and tokens only. `runBudgetUsd` covers priced sessions only, and `doctor` says so.

## Design

### 1. Adapter contract

`src/runtimes/` holds one module per adapter plus the registry. `AgentRequest` and `AgentResult` (`src/agent.ts`) stay the contract between the conductor and adapters.

```ts
interface RuntimeAdapter {
  id: 'claude-code' | 'codex' | 'gemini' | 'opencode';
  vendorFamily: string;                         // 'anthropic', 'openai', 'google', 'multi'
  detect(): DetectResult;                        // sync, no network, no spend
  probe(): Promise<ProbeResult>;                 // doctor only: one tiny real call
  capabilities(version: string): RuntimeCapabilities;
  models(): Record<Tier, string> & { known: string[] };
  build(req: AgentRequest): { argv: string[]; files?: TempFile[]; env: Record<string, string> };
  parse(stream: AsyncIterable<string>, req: AgentRequest): Promise<Omit<AgentResult, 'durationMs'>>;
  classifyError(r: RawExit): ErrorClass;         // see section 6
  fixHint(d: DetectResult): string | undefined;  // e.g. 'run: codex login'
}

interface RuntimeCapabilities {
  guard: 'hook' | 'policy' | 'none';            // how guard.decide() is enforced (section 7)
  structuredOutput: 'native' | 'prompted';
  budgetCap: boolean;                           // runtime stops itself at a $ cap
  turnCap: boolean;
  reportsCost: boolean;                         // else Orchestra prices tokens (section 8)
  reportsTokens: boolean;
  toolRestriction: boolean;                     // can limit a session to read-only tools
  sandboxes: Array<'srt' | 'docker' | 'native'>;
  writeTools: boolean;                          // can act as a worker
  egressHosts: string[];                        // model API hosts, for sandbox allow-lists
  envNames: RegExp;                             // credential env vars it needs (section 9)
}
```

- The spawn loop in `makeClaudeRunner` (timeout, line buffering, log file, `onAction`, exit handling) becomes a shared `spawnSession(adapter, req)`. Adapters own argv and parsing only.
- `wrapCommand` already wraps any inner argv for srt and docker, so sandboxing works for every adapter unchanged.
- `ModelProvider` and `resolveProvider` (`src/provider.ts`) are replaced by a `RuntimeRouter` (section 5). `Conductor.call`, `evolve`, `bench`, `scorer` and the CLI all go through it. Today only `Conductor.call` uses the seam (`src/cli.ts:108` hands a raw `Runner` to the others).
- `ORCHESTRA_RUNNER=fake` stays: the fake becomes a `fake` adapter with configurable capabilities, so the conformance suite and every existing test run without real CLIs.

### 2. Detection and self-configuration

**Detection** (`detect()`): `PATH` lookup, `--version`, and a no-spend auth check. The auth check uses the CLI's own status command or credential file where one exists, and reports `unknown` otherwise. It never makes a model call. Result per runtime: `available`, `logged-out`, `unknown-auth`, `too-old` (below a minimum version the adapter was verified against), or `absent`.

**Probe** (`probe()`, `orchestra doctor` only): one tiny headless call per detected runtime, capped at $0.05 or the cheapest model, to confirm auth and that the event stream parses. This replaces today's Claude-only `preflight()`.

**Where it is stored:**

- `.orchestra/runtimes.detected.json`: the last detection snapshot (runtime, path, version, status, checkedAt). Machine written, never edited by hand.
- `.orchestra/config.json` → `runtimes`: user intent. Written once by `orchestra init` from the snapshot, then owned by the user. Later detections never overwrite it.

```jsonc
"runtimes": {
  "order": ["claude-code", "codex", "gemini", "opencode"], // primary first, then failover order; "auto" = detected, default preference order
  "failover": true,
  "roles": {                       // opt-in spreading; absent role = primary
    "judge": "codex:strong"
  },
  "tiers": {                       // optional pins; absent = adapter defaults
    "codex": { "strong": "<model>", "fast": "<model>" }
  },
  "disabled": []                   // runtimes never to use even if detected
}
```

**At run start:** detection runs again (cheap). Runtimes in `order` that are not `available` are skipped with one log line. If the primary is unavailable, the next one becomes primary for this run, and the run record says so. If no runtime that can act as a worker is available, the run exits 1 with the `fixHint`s.

Default preference order when `order` is `"auto"`: claude-code, codex, gemini, opencode. **Builder's call (mine):** this keeps Claude-only and Claude-first hosts unchanged. The user can reorder.

### 3. Models and tiers per runtime

- `CAPABILITIES` in `src/models.ts` becomes per runtime: tier → model, context window, cache minimum, plus `checkedAt` and `source`. Model ids are data the user can override in `runtimes.tiers`, because vendors rename models often.
- Literal model names in defaults become tiers: `harness/v1/config.json` (`opus`, `sonnet`), `judgeTiers.cheapModel` (`haiku`, `src/store.ts:18`), and `scorer/config.json`. Tier → Claude model mapping is unchanged, so behaviour on Claude hosts is identical.
- A bare literal model name (`"opus"`) is looked up in every adapter's `known` list. Found in exactly one: that runtime. Otherwise: the primary. Existing configs keep working.
- Atlas budgets use the resolved model's `contextTokens` instead of assuming 200k.

### 4. Neutral tools, events and prompts

- Neutral tool names: `read`, `search`, `edit`, `write`, `shell`, `web`. Role policies (`src/conductor.ts`, `src/store.ts`) use them. Each adapter maps them to its own tool names and its own way of restricting tools. Old Claude names in user config are mapped on load.
- `toolCounts` and `onAction` use neutral names, so `exploration.ts`, the dashboards and the statusline work for every runtime.
- `harness/v1` is **not edited** (my call): it is the incumbent, and editing it would change Claude's system prompt. Runtime-neutral prompts ship as a candidate harness `v2` that must earn promotion through the normal evolve gate.
- Non-Claude adapters append a short tool glossary (their tool names for read, search, edit, shell) as a separate system block, outside the evolvable harness, so evolve cannot tune prompts toward one runtime. The Claude adapter adds no glossary.

### 5. Routing and failover

`RuntimeRouter.run(req, ref)` resolves a model ref to (adapter, model), applies the capability checks, runs the session, and fails over.

- **Resolution:** role ref from `runtimes.roles`, else the harness model or tier on the primary. Cascade draft models, judge tiers' cheap model and panel members are model refs too, so a cascade can draft on one runtime and escalate to another.
- **Capability fit:** a ref that resolves to a runtime unable to do the role (for example a worker on a runtime with `writeTools: false`, or a role whose guard cannot be enforced, section 7) is rejected at run start, not mid-run.
- **Failover:** only on error classes `unavailable`, `transient` (after the adapter's own retries), `auth` and `crash` (section 6). The session is rerun from scratch on the next runtime in `order` that fits the role, at the same tier. Never on `bad_output`, `refusal`, `budget`, `context_overflow`, a failed check, or a judge verdict.
- **Budget:** a failed-over session's spend counts against the run ceiling. The reservation logic in `Conductor.call` (`src/conductor.ts:1930`) is unchanged, so failover cannot exceed `runBudgetUsd`.
- **Stickiness:** after a failover, later sessions of the same role in that run go to the runtime that worked, to avoid paying the failure again. Logged once.
- **Worker failover resets the worktree** (my call). The conductor, not the router, owns failover for workers: the router returns a failover-class error, the conductor resets the task worktree to the task's base, and reruns the attempt on the next runtime. Partial work from the failed session is discarded, so the judge never sees mixed authorship. Read-only roles fail over inside the router.
- **`unknown-auth` counts as available** (my call), ordered after runtimes with confirmed auth. The first `auth` error marks that runtime unavailable for the rest of the run, and stickiness only ever moves to a runtime that succeeded. `doctor`'s probe result is saved in `runtimes.detected.json` and reused at run start.
- **No failover for eval replays or the scorer.** They pin their runtime and model; failure is recorded as an error so evolve never mixes model sets (anti-goal).

### 6. Error taxonomy and retries

On `claude-code`, the new retries below (transient, schema repair, context overflow) are **off by default** (my call), so a Claude-only host keeps today's behaviour and cost. They are on by default for other runtimes and opt-in for Claude via `runtimes.retries`.

Adapters map exits to `unavailable`, `transient` (429, overloaded, timeout), `auth`, `budget`, `context_overflow`, `refusal`, `bad_output`, `crash`. The router retries `transient` with backoff on the same runtime (max 2) before failover. `context_overflow` triggers one retry with a smaller atlas pack. Per-runtime concurrency limits (`runtimes.concurrency.<id>`) sit under the global `concurrency`.

### 7. Guard on every runtime

`guard.decide()` (`src/guard.ts`) stays the single rule set: holdout hidden, no push or publish, no secrets, network commands denied, scorer read-only.

| Runtime guard | How | Rule |
|---|---|---|
| `hook` | Runtime calls `orchestra guard` before each tool call (Claude Code `PreToolUse`; Codex if its hooks verify, see open items). The guard input parser accepts each runtime's payload shape. | Allowed for every role. |
| `policy` | `decide()`'s deny rules are translated into the runtime's own policy file (Gemini policy engine, OpenCode permission config), written outside the worktree like the srt settings. | Allowed only if a conformance test proves each deny rule fires on that runtime version. |
| `none` | No enforcement. | Runs only inside srt or docker, whose deny-read list covers the holdout and secrets. Orchestra **turns one on automatically** for that session (srt preferred, then docker) when the user did not pick a sandbox, and logs it. If neither is installed, the run refuses at start with fix steps, attended or not. |

**Tool restriction for read-only roles:** a runtime's native read-only mode (for example `codex exec --sandbox read-only`) satisfies `toolRestriction` for planner, judge, librarian and scorer. It does **not** count as holdout protection; that still needs `hook`, `policy`, or srt/docker.

The holdout matters most: if a worker or a judge reads the hidden scenarios, every verdict is void. So any role on a runtime without a verified hook or policy requires an OS sandbox with the holdout in `denyRead`.

### 8. Cost, budget and tokens owned by Orchestra

- **Price table** per (runtime, model): input, output, cache read, cache write per million tokens, with `source` URL and `checkedAt`. `doctor` warns when an entry is older than 90 days.
- `costUsd` = runtime-reported cost when `reportsCost`, else computed from tokens and the table.
- **Spend ceiling** on runtimes without `budgetCap`: the shared spawn loop tracks tokens per turn from the event stream, prices them, and stops the session (SIGTERM) when it reaches its cap. Like Claude Code today, a session can end up to one turn past the cap.
- **Unknown price and subscription auth:** sessions on a subscription login, and models with no price table entry and no runtime-reported cost, record `costUsd: null` (shown as "n/a"). They are capped by turns and tokens (`budgets.unpricedMaxTurns`, `budgets.unpricedMaxTokens` per role, defaults left to the builder) and are not counted toward `runBudgetUsd`. `doctor` and the run summary state which sessions were unpriced.
- **Token semantics** normalized before `cacheReadShare`: OpenAI-style cached tokens are a subset of input; Anthropic's are separate. Adapters convert to Anthropic's split.

### 9. Isolation, network and secrets

- srt and docker wrap any adapter (`wrapCommand`). The `claude` sandbox backend stays Claude only.
- Per-runtime `egressHosts` feed `sandbox.allowedHosts` for srt and the docker egress proxy, so a sandboxed session reaches its own model API and nothing else.
- Docker: one image per runtime, or one image with several CLIs. The image name is per runtime in config. Pre-flight checks the CLI exists in the image.
- Env scrubbing: each session gets only its runtime's credential variables (`envNames`), plus what it gets today. Push and publish credentials stay stripped. Keys are never logged; logs and run files record variable names only.
- Runtime-native sandboxes (for example `codex exec --sandbox`) are **not** treated as the isolation boundary in this design (my call): they are not covered by Orchestra's pre-flight probes. They can be turned on as defence in depth.

### 10. Structured output

`native` runtimes get the schema (Claude `--json-schema`, Codex `--output-schema <file>`). `prompted` runtimes get the schema appended to the prompt. Orchestra validates every structured result against its schema, with one repair retry ("your JSON failed: …"). This replaces `extractJson`'s last-`{…}` regex as the only fallback.

### 11. Eval validity

- `LedgerRow`, `Run` and `ActiveAgent` gain `runtime` and `runtimeVersion`. `Run` gains the model-set fingerprint and any failover events.
- **Fingerprint scope** (my call): the configured, resolved map of every model ref a run can use, including the cascade draft model, the judge tiers' cheap model, panel members and the escalation model. A run in which failover happened is marked `mixed` and left out of fingerprint comparisons.
- `orchestra stats` groups by fingerprint. Historical scores, the outcome cache and archive scores are only compared within one fingerprint.
- **Within one evolve cycle** both incumbent and candidate run fresh on the same host, so a candidate that changes `config.models` is still a valid paired comparison (that is the experiment). Its promotion is recorded against the fingerprint it ran on, and it must re-earn promotion on another fingerprint.
- **Legacy rows** (no `runtime`) are read as `claude-code`, with a fingerprint derived from their model names. No migration rewrites files.
- The scorer has a **pinned preference list** in `scorer/config.json`, one `runtime:model` per vendor (for example `claude-code:opus`, then a Codex and a Gemini entry). A host uses the first available entry for the whole evolve cycle, with no failover inside the cycle (section 5). The scorer's identity (`version` plus the chosen entry) is part of every score, and scores compare only under the same scorer identity. Adding the list bumps the scorer version; past scores keep their old identity, read as `claude-code:opus`. If no entry is available, evolve refuses with fix steps.
- Bench arms can set `runtimes` so cross-runtime quality, cost and time are measured with the existing paired statistics.

### 12. Product surface

- `orchestra doctor`: table of runtimes (status, version, auth, capabilities, guard mode, priced or not), probe results, fix hints.
- `orchestra init`: detects, writes `runtimes`, prints what it chose and why.
- Dashboards, statusline and `orchestra status` show the runtime next to the model.
- README and site: "Works with Claude Code, Codex CLI, Gemini CLI and OpenCode, whichever are installed."
- The Claude Code plugin, skills and statusline stay one front end among several.

## Testing

- **Golden test:** Claude argv from the new adapter equals today's `buildArgs` output for a matrix of requests.
- **Conformance suite** every adapter must pass against recorded fixtures: result shape, tool events, neutral tool names, structured output, guard deny for each rule, budget stop, timeout, error classes, failover trigger.
- **Recorded fixtures:** captured event streams from each real CLI version, checked in under `test/fixtures/runtimes/<id>/<version>/`, recaptured by a script when a CLI updates. Captured by hand on a dev machine with keys; CI never calls a real CLI.
- **Router tests** with fake adapters: detection states, primary fallback, failover classes, stickiness, no failover for eval and scorer, budget ceiling across failover.
- **Real runs** before calling a runtime supported: one real `orchestra run` on the calc fixture per runtime, with and without srt, recorded in `docs/status.md`.

## Phases

| Phase | Scope | Exit check |
|---|---|---|
| 0 Spike | Verify each CLI's headless flags, event shape, auth status command, hook or policy support, cost and token reporting, against current docs. Record in `docs/research/runtimes.md`. | Every capability cell for 4 runtimes filled with source and version, or marked unsupported. |
| 1 Seam, no behaviour change | Adapter contract, registry, shared spawn loop, Claude adapter, `RuntimeRouter` used by conductor, evolve, bench, scorer and CLI, fake adapter, neutral tool names, tiers instead of literals. | All tests green, golden argv identical. |
| 2 Orchestrator-owned controls | Price table, computed cost, token-based ceiling, schema validation with repair retry, error taxonomy, retries, runtime and fingerprint in ledger and run. | Fake adapter with no native cap or cost passes the conformance suite. |
| 3 Detection and config | `detect`, `probe`, `runtimes.detected.json`, `runtimes` config, `init` and `doctor`, automatic sandbox selection for unguardable runtimes. | On a host with only one runtime, `init` + `doctor` configure it with no edits. |
| 4 Second runtime | Codex adapter, guard mode for it, egress hosts, docker image. | Real run on the calc fixture with Codex only merges. |
| 5 Routing and failover | Model refs everywhere, cross-runtime cascade and judge tiers, failover, stickiness, per-role spreading. | Router tests; a real run with an injected primary outage fails over and merges. |
| 6 More runtimes | Gemini and OpenCode adapters. | Conformance suite plus one real run each. |
| 7 Evolve and docs | Per-fingerprint promotion, prompt clean-up with glossaries, README, site, configuration docs. | Evolve refuses cross-fingerprint comparison; docs updated. |

Each phase is its own PR, CI gated, with a CHANGELOG entry. Phases 1 to 3 change nothing for a Claude-only host.

## Open decisions

None. D1 (unknown price) was settled as Q3 above.

## Left to the builder

- Module layout inside `src/runtimes/`, exact type names, how fixtures are recorded.
- Backoff timings, concurrency defaults per runtime.
- Exact `doctor` table layout.
- Whether Gemini or OpenCode comes first in phase 6.

## Risks

- **CLI drift:** flags and event shapes change between versions. Mitigation: minimum versions per adapter, recorded fixtures, `too-old` detection status.
- **Worker quality varies by runtime.** Mitigation: bench arms per runtime before a runtime is recommended for workers.
- **Guard gaps** on runtimes without hooks. Mitigation: refuse without a sandbox; conformance tests per deny rule.
- **Price table drift.** Mitigation: `source`, `checkedAt`, doctor warning.
- **Scope.** This is 7 phases and about 17 issues. Mitigation: every phase ships alone and leaves Claude-only behaviour unchanged.
