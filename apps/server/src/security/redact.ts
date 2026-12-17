/**
 * Removes secrets from any text that leaves the process (logs, API responses, reports, AI prompts).
 *
 * Two layers: exact known secret values registered at start-up (PAT, API keys, the regression pack's
 * TEST_PASSWORD read only to scrub it), and patterns for credential-shaped text that may appear in
 * Playwright output or HTTP errors.
 */

const knownSecrets = new Set<string>();

export function registerSecret(value: string | null | undefined): void {
  if (!value) return;
  const v = value.trim();
  // Very short values would redact ordinary words; they are not plausible secrets.
  if (v.length >= 6) knownSecrets.add(v);
}

export function clearRegisteredSecrets(): void {
  knownSecrets.clear();
}

const PATTERNS: Array<[RegExp, string]> = [
  [/(authorization\s*[:=]\s*)(basic|bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1$2 [REDACTED]'],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/-]{20,}={0,2}/gi, '$1 [REDACTED]'],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, '[REDACTED_ANTHROPIC_KEY]'],
  [/("?(?:password|passwd|pwd|secret|token|api[_-]?key|pat|access[_-]?token|cookie|set-cookie)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}]+)/gi, '$1[REDACTED]'],
  [/([?&](?:token|key|sig|signature|code|password)=)[^&\s"']+/gi, '$1[REDACTED]'],
  [/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[REDACTED]@'],
];

export function redact(text: string): string {
  if (!text) return text;
  let out = text;
  for (const secret of knownSecrets) {
    if (out.includes(secret)) out = out.split(secret).join('[REDACTED]');
  }
  for (const [re, repl] of PATTERNS) out = out.replace(re, repl);
  return out;
}

/** Deep-redacts strings inside JSON-compatible values. */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = /^(pat|password|secret|token|apiKey|api_key|authorization)$/i.test(k) && typeof v === 'string' ? '[REDACTED]' : redactDeep(v);
    }
    return out as T;
  }
  return value;
}

/** True when the text still contains a registered secret (used as a last check before sending to an AI provider). */
export function containsKnownSecret(text: string): boolean {
  for (const secret of knownSecrets) if (text.includes(secret)) return true;
  return false;
}
