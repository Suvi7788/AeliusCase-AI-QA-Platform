import { redact } from './redact.js';

/**
 * Prepares a Playwright page snapshot (the ARIA tree in error-context.md) for an AI prompt. Only used when
 * AI_SEND_PAGE_SNAPSHOTS=true. The snapshot shows the real page structure (roles, headers, cell texts), which is
 * what an AI needs to correct wrong locator assumptions.
 *
 * - secrets are redacted (registered values and credential patterns);
 * - SSN-, phone-, email- and card-like values are masked; other digits are kept (dates and case numbers are
 *   needed to understand the layout);
 * - URLs are reduced to their path;
 * - the text is trimmed to the part around the element the failure was about (or the first table).
 *
 * Masking is pattern-based: names and other free text on the page are NOT removed. Do not enable snapshots for
 * environments whose screens show real client data unless that is acceptable.
 */
export function sanitizePageSnapshot(text: string, opts: { focus?: string[]; maxChars?: number } = {}): string {
  const max = opts.maxChars ?? 12_000;
  let s = redact(text);
  s = s
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '###-##-####')
    .replace(/\b\d{9}\b/g, '#########')
    .replace(/\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g, '(###) ###-####')
    .replace(/\b(?:\d[ -]?){13,19}\b/g, '[CARD]')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[EMAIL]')
    .replace(/https?:\/\/[^\s"')\]]+/g, (u) => {
      try {
        return new URL(u).pathname;
      } catch {
        return '[URL]';
      }
    });
  if (s.length <= max) return s;
  const lines = s.split('\n');
  const lower = lines.map((l) => l.toLowerCase());
  let anchor = -1;
  for (const f of opts.focus ?? []) {
    const needle = f.toLowerCase();
    anchor = lower.findIndex((l) => l.includes(needle));
    if (anchor >= 0) break;
  }
  if (anchor < 0) anchor = lower.findIndex((l) => /\btable\b/.test(l));
  if (anchor < 0) return `${s.slice(0, max)}\n[... trimmed]`;
  const out: string[] = [];
  let used = 0;
  for (let i = Math.max(0, anchor - 15); i < lines.length && used < max; i++) {
    out.push(lines[i]!);
    used += lines[i]!.length + 1;
  }
  return `[... trimmed to the region around the failure]\n${out.join('\n')}\n[... trimmed]`;
}

/** Words worth anchoring the snapshot on, taken from the failing locator/assertion message. */
export function focusTermsFromError(error: string | null): string[] {
  if (!error) return [];
  const terms = [...error.matchAll(/(?:hasText:\s*\/|name:\s*['"/]|getByText\(\s*['"/]|text=)([^/'"]{3,40})/gi)].map((m) => m[1]!.trim());
  return [...new Set(terms)];
}
