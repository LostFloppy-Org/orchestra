# Runtime fixtures

Event streams replayed by `test/runtime-conformance.ts`. Each runtime's `ok.jsonl` describes the same session
(two turns, one `Read a.ts`, final text `all done`), so the conformance suite holds every adapter to the same
expectations.

- `fake/v1/`: the fake runtime's own JSONL format (see `src/runtimes/fake.ts`).
- `claude-code/synthetic/`: hand-written in Claude Code's stream-json shape, matching the lines in
  `test/agent-runner.test.ts`. Not captured from a real CLI.

Recorded fixtures from real CLIs go under `<runtime>/<version>/` and are captured by hand on a machine with keys.
CI never calls a real CLI.
