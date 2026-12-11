import { join } from 'node:path';
import { claudeCode } from '../src/runtimes/claude-code.ts';
import { makeFakeAdapter } from '../src/runtimes/fake.ts';
import { conformance } from './runtime-conformance.ts';

const FX = join(import.meta.dirname, 'fixtures', 'runtimes');

conformance('fake', makeFakeAdapter(), { dir: join(FX, 'fake', 'v1') });
conformance('claude-code', claudeCode, { dir: join(FX, 'claude-code', 'synthetic') });
