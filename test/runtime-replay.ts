// Replays a recorded or hand-written event stream as a child process, for runtime adapter tests.

import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import type { SpawnFn } from '../src/agent.ts';

export interface Replay {
  lines: string[];
  code?: number; // exit code after the last line (default 0)
  stderr?: string;
  lineDelayMs?: number; // wait between lines
  hang?: boolean; // after the lines, wait until killed and close with that signal
  onSpawn?: (command: string, args: string[]) => void;
}

export function replaySpawn(f: Replay): SpawnFn {
  return ((command: string, args: string[]) => {
    f.onSpawn?.(command, args);
    const child: any = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let closed = false;
    const close = (code: number | null, signal: string | null) => {
      if (closed) return;
      closed = true;
      child.emit('close', code, signal);
    };
    child.kill = (sig: string) => (setImmediate(() => close(null, sig)), true);
    (async () => {
      await new Promise((r) => setImmediate(r));
      if (f.stderr) child.stderr.write(f.stderr); // before the lines, as a CLI logs warnings while it works
      for (const l of f.lines) {
        if (closed) return;
        child.stdout.write(l + '\n');
        if (f.lineDelayMs) await new Promise((r) => setTimeout(r, f.lineDelayMs));
      }
      if (!f.hang) setTimeout(() => close(f.code ?? 0, null), 1);
    })();
    return child;
  }) as unknown as SpawnFn;
}

export function loadFixture(path: string): string[] {
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim());
}
