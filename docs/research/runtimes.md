# Runtime capability record (W8 phase 0)

Date: 2026-12-09. Purpose: W8 phase 0 spike, as defined in `docs/superpowers/specs/2026-12-09-w8-cross-runtime-design.md` (row "0 Spike"). This file records what each agent CLI offers for headless use by Orchestra, with a source on every cell.

How this was gathered: no model calls were made. Local evidence comes only from `--version`, `--help`, subcommand `--help`, `codex login status` and `opencode auth list` (both read local state only). Everything else comes from official docs (fetched 2026-12-09) or from Orchestra source for Claude Code.

Versions observed on this machine:

| CLI | Command | Observed |
|---|---|---|
| Claude Code | `claude --version` | `2.1.340 (Claude Code)` |
| Codex CLI | `codex --version` | `codex-cli 0.166.0` |
| Gemini CLI | `gemini --version` | **not on PATH** (`command not found`). The expected 0.66.0 could not be confirmed locally, so no Gemini cell is backed by local `--help`. |
| OpenCode | `opencode --version` | `1.18.33` |

Status vocabulary: **verified** (source given), **unsupported** (source shows no such feature), **unverified** (no source found or source silent). Unless a cell says otherwise, its version is the one in that table's heading. Docs pages carry no version number, so docs-sourced cells are tagged "docs, current as of 2026-12-09".

## Sources

| Key | Source |
|---|---|
| O1 | Orchestra `src/agent.ts` (`buildArgs` L96-127, `makeClaudeRunner` L179+, result parsing L218-250, `guardSettings` L83-94). Verified in production on Claude Code 2.1.3xx (comment cites 2.1.310). |
| O2 | Orchestra `src/guard.ts` L100-105 (exit 2, and `hookSpecificOutput.permissionDecision: "deny"`). |
| O3 | Orchestra `src/sandbox.ts` L46 (`MODEL_API_HOST = 'api.anthropic.com'`), L92 (`permissions.deny Read(...)/Edit(...)`); `src/conductor.ts` L1239 (`Bash(git commit:*)` disallowedTools). |
| L-claude | `claude --help`, `claude auth --help` (2.1.340) |
| L-codex | `codex --help`, `codex exec --help`, `codex login --help`, `codex login status` (0.166.0) |
| L-oc | `opencode --help`, `opencode run --help`, `opencode auth --help`, `opencode auth list` (1.18.33) |
| D-cc-env | https://code.claude.com/docs/en/env-vars |
| D-cx-exec | https://learn.chatgpt.com/docs/non-interactive-mode (redirect target of developers.openai.com/codex/noninteractive) |
| D-cx-hooks | https://learn.chatgpt.com/docs/hooks (redirect target of developers.openai.com/codex/hooks) |
| D-cx-rules | https://developers.openai.com/codex/rules (via search summary; page itself not fetched) |
| D-cx-sec | https://developers.openai.com/codex/agent-approvals-security (via search summary) |
| D-gm-headless | https://geminicli.com/docs/cli/headless/ |
| D-gm-ref | https://geminicli.com/docs/cli/cli-reference |
| D-gm-policy | https://geminicli.com/docs/reference/policy-engine/ |
| D-gm-hooks | https://geminicli.com/docs/hooks/ and https://geminicli.com/docs/hooks/reference/ |
| D-gm-auth | https://geminicli.com/docs/get-started/authentication/ |
| D-gm-settings | https://geminicli.com/docs/cli/settings/ |
| S-gm | gemini-cli source via Context7 `/google-gemini/gemini-cli`: `packages/core/src/output/types.ts` (StreamStats), `docs/cli/trusted-folders.md`, `packages/core/src/code_assist/server.ts` |
| D-oc-perm | https://opencode.ai/docs/permissions/ |
| D-oc-agents | https://opencode.ai/docs/agents (Context7 `/websites/opencode_ai`) |
| D-oc-plugins | https://opencode.ai/docs/build/plugins/effect and /build/plugins/server (Context7) |
| D-oc-prov | https://opencode.ai/docs/cli/providers and /docs/config (Context7) |
| S-oc | opencode source via Context7 `/anomalyco/opencode`: `packages/cli/src/run/noninteractive.ts`, its test, and console inference docs |

## Claude Code (`claude`), 2.1.340 local, facts verified on 2.1.3xx via O1

| Cell | Value | Source |
|---|---|---|
| Headless command | `claude -p <prompt> --output-format stream-json --verbose ...` | O1, L-claude |
| Event stream | JSONL. `type: "assistant"` (content blocks `text`, `tool_use`), final `type: "result"` with `subtype`, `is_error`, `result`, `structured_output`, `total_cost_usd`, `num_turns`, `usage`, `errors`. A session can emit several `result` events (background-task resume): `usage` and `num_turns` per segment, `total_cost_usd` cumulative. | O1 L218-250 |
| Structured output | Native: `--json-schema <schema>` (print mode only); result in `structured_output` | L-claude, O1 |
| Model flag | `--model <alias or full name>` (aliases such as `opus`, `sonnet`) | L-claude |
| Turn cap | `--max-turns N` (works; not listed in `--help` output) | O1 L121 |
| Dollar budget cap | `--max-budget-usd <amount>` (print mode only) | L-claude, O1 |
| Cost reported | `total_cost_usd` (cumulative) | O1 |
| Token usage | `usage.input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`. Orchestra treats cache fields as separate counters; whether `input_tokens` excludes them was not re-checked against docs: **unverified** | O1 `parseUsage` L56-66 |
| Tool restriction | `--tools` (built-in set, `""` for none), `--allowedTools`, `--disallowedTools` with rule syntax like `Bash(git commit:*)` | L-claude, O1, O3 |
| Native read-only | `--permission-mode plan` (choice listed); also `--tools` with read tools only | L-claude |
| Pre-tool hook | `PreToolUse` via `--settings` JSON `hooks`. Payload JSON on stdin includes `tool_name`, `tool_input`. Can deny: exit 2, or stdout `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":...}}` | O1 L83-94, O2 |
| Policy / permission file | `settings.json` `permissions.allow/deny` with `Read(...)`, `Edit(...)`, `Bash(...)` rules; passed inline via `--settings`, sources limited by `--setting-sources` | O1, O3 |
| Auth status (free) | `claude auth status --json` (JSON is the default; `--text` for plain). Ran on 2.1.345 on 2026-12-11: exit 0 in 0.13s when logged in, no model call. Logged out, or with only `ANTHROPIC_API_KEY`, it exits 1 and still prints the JSON with `loggedIn: false`; with `CLAUDE_CODE_USE_BEDROCK` or an `apiKeyHelper` it reports `loggedIn: true` (checked under a throwaway HOME). Keys include `loggedIn` (boolean), `authMethod` (`claude.ai` for a subscription), `apiProvider` (`firstParty`), plus the account's email and org, which Orchestra never reads or stores. Vertex: **unverified**. `claude --version` printed `2.1.345 (Claude Code)`. | L-claude, local run 2026-12-11 |
| Credential env vars | `ANTHROPIC_API_KEY` (always used in `-p` when set), `ANTHROPIC_AUTH_TOKEN`; `CLAUDE_CODE_OAUTH_TOKEN`: **unverified** (docs page truncated) | D-cc-env |
| Model API hosts | `api.anthropic.com` (plus `ANTHROPIC_BASE_URL` override) | O3, D-cc-env |
| Min version | 2.1.310 for the result-shape facts (O1 comment); 2.1.340 for help-derived cells | O1, L-claude |

## Codex CLI (`codex`), 0.166.0

| Cell | Value | Source |
|---|---|---|
| Headless command | `codex exec [OPTIONS] [PROMPT]` (prompt from stdin if omitted or `-`) | L-codex |
| Event stream | `--json` prints JSONL: `thread.started`, `turn.started`, `item.*` (agent message, reasoning, command execution, file change, MCP tool call, web search, plan update), `turn.completed`, `turn.failed`, `error`. Sample final event carries `"usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122,"reasoning_output_tokens":0}`. Docs do not state `turn.completed` is always last. | D-cx-exec |
| Structured output | Native: `--output-schema <FILE>` (JSON Schema file); `-o <FILE>` writes last message | L-codex, D-cx-exec |
| Model flag | `-m, --model <MODEL>` or `-c model="<slug>"`; id is a plain model slug (help example `o3`). Valid slug list: **unverified** | L-codex |
| Turn cap | None found in `codex exec --help`; docs silent: **unverified** | L-codex |
| Dollar budget cap | None found in help or docs: **unverified** (likely unsupported) | L-codex, D-cx-exec |
| Cost reported | Not reported (tokens only) | D-cx-exec |
| Token usage | `input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens`. Cached as subset of input: **unverified** (sample has cached < input, consistent with subset, but docs silent) | D-cx-exec |
| Tool restriction | No per-tool allow/deny flag. Mechanisms: sandbox mode (`-s read-only / workspace-write / danger-full-access`), execpolicy `.rules` for shell commands, PreToolUse hooks | L-codex, D-cx-rules, D-cx-hooks |
| Native read-only | `-s read-only`; docs say `codex exec` defaults to read-only sandbox | L-codex, D-cx-exec |
| Pre-tool hook | `PreToolUse` in `hooks.json` (`/etc/codex/`, `$CODEX_HOME/`, trusted `.codex/`) or `[hooks]` in `config.toml`. Stdin: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `model`, `permission_mode`, `turn_id`, `tool_name`, `tool_use_id`, `tool_input` (`tool_input.command` for Bash and apply_patch). Deny: exit 2 with reason on stderr, or `hookSpecificOutput.permissionDecision: "deny"` + `permissionDecisionReason` (legacy `decision: "block"`). Covers shell, unified exec, apply_patch (matched as `apply_patch`/`Edit`/`Write`), MCP tools, local function tools; not hosted tools like WebSearch. Hooks need persisted trust (hash based) unless managed or `--dangerously-bypass-hook-trust`. Docs: "a useful guardrail, not a complete enforcement boundary". | D-cx-hooks, L-codex |
| Policy / permission file | `config.toml` (`-c key=value` overrides, `--profile`); execpolicy `.rules` files in Starlark (`prefix_rule(pattern=[...], decision="allow"/"prompt"/"forbidden")`, most restrictive wins), in `~/.codex/rules/` or trusted `<repo>/.codex/rules/`; marked experimental. `--ignore-rules` skips them. | L-codex, D-cx-rules |
| Auth status (free) | `codex login status` (ran: printed login method, exit 0) | L-codex |
| Credential env vars | `CODEX_API_KEY` (for `codex exec`); `OPENAI_API_KEY` mentioned (as `--with-api-key` stdin source and in docs warning) | D-cx-exec, L-codex |
| Model API hosts | `api.openai.com` appears only as an example allowed domain; ChatGPT-login hosts: **unverified** | D-cx-sec |
| Min version | 0.166.0 for help-derived cells; docs-derived cells current as of 2026-12-09 | L-codex |

## Gemini CLI (`gemini`), not installed locally; docs current as of 2026-12-09

Note: docs state Gemini CLI was replaced by Antigravity CLI for unpaid tier and Google One users on 2026-06-18 (D-gm-headless, D-gm-ref). Paid API key or Vertex auth is assumed below.

| Cell | Value | Source |
|---|---|---|
| Headless command | `gemini -p <prompt>` (forces non-interactive; also non-TTY triggers headless) | D-gm-headless, D-gm-ref |
| Event stream | `-o stream-json`: JSONL `init` (`session_id`, `model`), `message` (`role`, `content`, `delta`), `tool_use` (`tool_name`, `tool_id`, `parameters`), `tool_result`, `error`, final `result` with `status` (`success`/`error`), optional `error {type,message}`, `stats {total_tokens, input_tokens, output_tokens, cached, input, duration_ms, tool_calls, models{<name>:{...}}}`. `-o json` gives one object with `response`, `stats`, optional `error`. | S-gm, D-gm-headless |
| Structured output | None found (no schema flag in CLI reference): **unverified** (likely unsupported) | D-gm-ref |
| Model flag | `-m, --model`: aliases `auto`, `pro`, `flash`, `flash-lite` or names like `gemini-2.5-pro` | D-gm-ref |
| Turn cap | Setting `model.maxSessionTurns` (default -1); headless exit code 53 = turn limit exceeded. No CLI flag. | D-gm-settings, D-gm-headless |
| Dollar budget cap | Unsupported (no budget setting; `billing.overageStrategy` is not a cap) | D-gm-settings |
| Cost reported | Not reported (tokens only) | S-gm |
| Token usage | `stats.input_tokens`, `output_tokens`, `total_tokens`, `cached`, `input`; source comment: `cached` and `input` are a "Breakdown of input_tokens", so cached is a **subset** of input | S-gm |
| Tool restriction | Policy Engine (TOML rules). `--allowed-tools` is deprecated in favour of it. | D-gm-ref, D-gm-policy |
| Native read-only | `--approval-mode plan` exists; strict read-only semantics **unverified** | D-gm-ref |
| Pre-tool hook | `BeforeTool` under `hooks` in `settings.json` (matcher regex on tool name). Stdin: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `timestamp`, `tool_name`, `tool_input`, `mcp_context`, `original_request_name`. Deny: stdout `{"decision":"deny","reason":...}` (alias `block`) or exit 2 with stderr reason. Project hooks are fingerprinted and untrusted after change. | D-gm-hooks |
| Policy / permission file | TOML in `~/.gemini/policies/*.toml` (user) or admin dirs (macOS `/Library/Application Support/GeminiCli/policies`), plus `--admin-policy` / `adminPolicyPaths`. Workspace `.gemini/policies` is **disabled**. Rule fields: `toolName`, `mcpName`, `argsPattern` (RE2 over JSON args), `commandPrefix`, `commandRegex`, `decision` (`allow`/`deny`/`ask_user`), `priority`, `denyMessage`, `allowRedirection`, `allowCommandSubstitution`. Highest priority wins (tier bases inconsistent in docs). | D-gm-policy |
| Auth status (free) | None documented: **unverified** | D-gm-ref, D-gm-auth |
| Credential env vars | `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_CLOUD_PROJECT` (`GOOGLE_CLOUD_PROJECT_ID` fallback), `GOOGLE_CLOUD_LOCATION`, `GOOGLE_APPLICATION_CREDENTIALS`. Cached OAuth creds also work. | D-gm-auth |
| Model API hosts | `cloudcode-pa.googleapis.com` (Code Assist/OAuth path, from source). API key host (`generativelanguage.googleapis.com`) and Vertex host: **unverified** | S-gm |
| Min version | **unverified** (binary absent; docs unversioned) | |

## OpenCode (`opencode`), 1.18.33

| Cell | Value | Source |
|---|---|---|
| Headless command | `opencode run [message..] --format json` (also `--dir`, `--agent`, `--model`) | L-oc |
| Event stream | JSONL, each `{type, timestamp, sessionID, ...}`. Types include `step_start`, `text`, `tool_use`, `step_finish`. `step_finish.part` carries `reason` (e.g. `stop`, `tool-calls`), `cost`, `tokens`, `snapshot`. There is no single session-level result event; totals must be summed over `step_finish` (inference from source: **unverified**). | S-oc |
| Structured output | None in `opencode run --help`: unsupported at 1.18.33 | L-oc |
| Model flag | `-m provider/model` | L-oc |
| Turn cap | Agent config `steps: N` (final step removes tools and asks for summary). No CLI flag. | D-oc-agents |
| Dollar budget cap | None found: **unverified** (likely unsupported) | L-oc |
| Cost reported | `part.cost` on `step_finish` (USD; with own provider key it is an estimate) | S-oc |
| Token usage | `part.tokens` on `step_finish`; exact sub-field names **unverified**. Console API doc says `input` excludes cache reads and writes (separate) and `output` includes `reasoning`; whether the CLI event uses the same semantics is **unverified**. | S-oc |
| Tool restriction | `permissions` rules per action (`read`, `edit`, `shell`, `webfetch`, `websearch`, `glob`, `grep`, `external_directory`, `subagent`, `skill`, ...) | D-oc-perm |
| Native read-only | Built-in `plan` agent via `--agent plan`: **unverified**; achievable with `edit` deny rules | D-oc-perm |
| Pre-tool hook | Plugin hook `tool.execute.before` / `ctx.tool.hook("execute.before", cb)`, receives `{tool, input}`; can replace input or fail with `Tool.Error` (denies the call). JS/TS plugin, not a shell command. Which plugin API 1.18.33 ships: **unverified** | D-oc-plugins |
| Policy / permission file | `opencode.json(c)`. Docs describe V2: `permissions` is an ordered array of `{action, resource, effect}` with `effect` in `allow`/`deny`/`ask`; `*` matches any chars including `/`, `?` one char; last match wins; no match means `ask`; any `deny` among checked resources denies. V1 used `permission` map with `bash`. Which format 1.18.33 reads: **unverified** | D-oc-perm |
| Auth status (free) | `opencode auth list` (ran: printed credentials file path and count) | L-oc |
| Credential env vars | Provider env vars (e.g. `ANTHROPIC_API_KEY`), or `{env:VAR}` in config; full list per provider: **unverified** | D-oc-prov |
| Model API hosts | Depends on configured provider; any opencode-owned hosts: **unverified** | |
| Min version | 1.18.33 for help-derived cells; docs/source cells current as of 2026-12-09 | L-oc |

## Findings

**(a) Codex pre-tool hook that can deny.** Yes. `PreToolUse` in `hooks.json` denies via exit 2 or `permissionDecision: "deny"`, the same JSON shape Orchestra's guard already emits (O2). It covers shell, apply_patch, MCP and local function tools, not hosted WebSearch. Two caveats for Orchestra: hooks need persisted trust, so a headless run needs `--dangerously-bypass-hook-trust` (or a managed hook); and the payload's `tool_name` values differ (`Bash`, `apply_patch`, `mcp__...`), so the guard needs a Codex payload adapter. Docs call hooks a guardrail, not an enforcement boundary, so pair with `-s workspace-write`.

**(b) Deny-rule expressiveness.**

| Rule | Gemini Policy Engine | OpenCode permissions |
|---|---|---|
| Deny reading `.orchestra/holdout/` | Partial: `argsPattern` regex per read tool (`read_file`, `glob`, `grep`, ...); argument key names unverified; shell `cat` needs separate `commandRegex` | Yes: `read` (and `glob`, `grep`) resource `.orchestra/holdout/*` deny; shell reads need separate `shell` rules |
| Deny `git push` | Yes: `commandPrefix = "git push"`, `decision = "deny"` | Yes: `shell` resource `git push *` deny |
| Deny `curl`/`wget`/`ssh` | Yes: `commandPrefix` per command (or `commandRegex`) | Yes: `shell` `curl *`, `wget *`, `ssh *` deny |
| Deny `npm publish` | Yes: `commandPrefix = "npm publish"` | Yes: `shell` `npm publish *` deny |
| Deny secret reads (`.env*`, `*.pem`, `id_rsa`) | Partial: `argsPattern` regex on read tools; same caveats as holdout | Yes: `read` `*.env*`, `*.pem`, `*id_rsa*` deny (default only asks for `*.env`) |
| Deny writes to a directory | Partial: `argsPattern` on `write_file`/`replace`; shell writes not covered | Yes: `edit` resource `<dir>/*` deny (covers edit, write, patch) |

Both match command text, not semantics (compound commands such as `cd x && git push` are **unverified** in both). Gemini only loads user or admin policies (workspace policies are disabled), so Orchestra must inject via `--admin-policy` or a per-run `HOME`.

**(c) Cost vs tokens.** Dollar cost: Claude Code (`total_cost_usd`) and OpenCode (`part.cost` per step, an estimate with own keys). Tokens only: Codex and Gemini. Orchestra must price Codex and Gemini itself.

**(d) Native JSON-schema structured output.** Claude Code (`--json-schema`) and Codex (`--output-schema`). Not found for Gemini or OpenCode run.

**(e) CI blockers and the flags that clear them.**
- Claude Code: none hit in Orchestra; `--permission-prompts none` turns any prompt into a deny, `--permission-mode` sets edit policy (O1).
- Codex: git repo check (`--skip-git-repo-check`); hook trust (`--dangerously-bypass-hook-trust`); read-only default sandbox (`-s workspace-write`); approvals (`-a never` on top-level help, `--approve-for-me` on exec; exec default approval policy **unverified**).
- Gemini: untrusted folder exits with `FatalUntrustedWorkspaceError` when folder trust is enabled (`--skip-trust` or `GEMINI_CLI_TRUST_WORKSPACE=true`); in non-interactive mode `ask_user` is treated as deny, so writes need `--approval-mode auto_edit` or `yolo` plus deny policies; free-tier users moved to Antigravity CLI.
- OpenCode: unmatched rules default to `ask`; behavior of `ask` in `opencode run` without `--auto` is **unverified**; `--auto` approves everything not explicitly denied (deny rules still enforced per D-oc-perm).

## Open items (unverified)

1. Claude: whether `usage.input_tokens` excludes cache tokens (docs not re-fetched); `CLAUDE_CODE_OAUTH_TOKEN` description.
2. Codex: turn cap; dollar budget; cached tokens subset of input; valid model slugs; exec default approval policy; ChatGPT-login egress hosts.
3. Gemini: local binary and version (not on PATH); structured output; strict read-only of `plan` mode; auth status command; API-key and Vertex hosts; read tool argument names for `argsPattern`; minimum version.
4. OpenCode: session-level result event (vs summing steps); `tokens` sub-field names and cache semantics in CLI events; budget cap; `plan` agent read-only; plugin API and permission format (V1 vs V2) at 1.18.33; `ask` handling in `run`; provider env var list; egress hosts.
5. Gemini and OpenCode: compound shell command matching against deny rules.

Unverified cell count (in the four tables, fully or partly): 20.
