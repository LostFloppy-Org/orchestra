// Error taxonomy for runtime sessions (W8, spec section 6). Every adapter maps a failed session to one
// ErrorClass; the router uses the class to decide retries (and, from phase 5, failover). The rules read
// the result error text and stderr, so they work for any CLI whose messages follow common API wording.

import type { ErrorClass, RawExit } from './types.ts';

const RULES: Array<[RegExp, ErrorClass]> = [
  [/\b(429|529)\b|rate.?limit|overloaded|temporarily unavailable|ECONNRESET|ETIMEDOUT/i, 'transient'],
  [/\b401\b|unauthori[sz]ed|authenticat|invalid api key|not logged in|please log ?in/i, 'auth'],
  [/max.?budget|budget exceeded|error_max_turns|max.?turns|stopped by Orchestra: (budget|turn|token) cap/i, 'budget'],
  [/prompt is too long|context (window|length)|too many tokens/i, 'context_overflow'],
  [/\brefus/i, 'refusal'],
];

export function classifyCommon(raw: RawExit): ErrorClass {
  if (raw.spawnFailed) return 'unavailable';
  if (raw.timedOut) return 'transient';
  // The error text decides first; stderr only when the error text matches no rule. A CLI can log a
  // retried 429 to stderr during a session that then failed for another reason.
  for (const text of [raw.error, raw.stderr]) for (const [re, cls] of RULES) if (re.test(text)) return cls;
  return 'crash';
}
