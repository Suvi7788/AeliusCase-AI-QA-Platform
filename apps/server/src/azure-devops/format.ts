import { XMLParser } from 'fast-xml-parser';
import type { TestStep } from '@aqa/shared';

/** Helpers to convert between Azure DevOps rich-text/XML fields and plain data. */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+|#39);/gi, (m, e: string) => {
    if (e.startsWith('#x') || e.startsWith('#X')) return String.fromCodePoint(Number.parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(Number.parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Converts Azure DevOps HTML (description, acceptance criteria, repro steps) to readable plain text. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return '';
  let s = String(html);
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '\n- ');
  s = s.replace(/<\/(p|div|h[1-6]|tr|ul|ol|table)>/gi, '\n');
  s = s.replace(/<\/t[dh]>/gi, ' | ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== ''))
    .join('\n')
    .trim();
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function escapeXml(s: string): string {
  return escapeHtml(s).replace(/'/g, '&apos;');
}

/** Plain text (with newlines) to simple HTML paragraphs. */
export function textToHtml(s: string): string {
  return s
    .split(/\n/)
    .map((l) => `<div>${escapeHtml(l) || '<br>'}</div>`)
    .join('');
}

/**
 * Builds the Microsoft.VSTS.TCM.Steps XML. Each parameterizedString holds HTML that is itself XML-escaped.
 * Step ids start at 2 (Azure DevOps reserves 1 for the steps container in practice).
 */
export function buildStepsXml(steps: TestStep[]): string {
  const stepXml = steps
    .map((step, i) => {
      const id = i + 2;
      const type = step.expected.trim() ? 'ValidateStep' : 'ActionStep';
      const action = escapeXml(`<DIV><P>${escapeHtml(step.action)}</P></DIV>`);
      const expected = escapeXml(step.expected.trim() ? `<DIV><P>${escapeHtml(step.expected)}</P></DIV>` : '<DIV><P><BR/></P></DIV>');
      return `<step id="${id}" type="${type}"><parameterizedString isformatted="true">${action}</parameterizedString><parameterizedString isformatted="true">${expected}</parameterizedString><description/></step>`;
    })
    .join('');
  return `<steps id="0" last="${steps.length + 1}">${stepXml}</steps>`;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  isArray: (name) => name === 'step' || name === 'parameterizedString' || name === 'compref',
  processEntities: true,
});

/** Parses Microsoft.VSTS.TCM.Steps (including shared-step references, reported as a placeholder step). */
export function parseStepsXml(xml: string | null | undefined): TestStep[] {
  if (!xml || !xml.trim()) return [];
  let doc: any;
  try {
    doc = xmlParser.parse(xml);
  } catch {
    return [];
  }
  const out: TestStep[] = [];
  const walk = (node: any) => {
    if (!node) return;
    for (const step of node.step ?? []) {
      const ps = step.parameterizedString ?? [];
      const text = (p: any) => htmlToText(typeof p === 'string' ? p : (p?.['#text'] ?? ''));
      const action = text(ps[0]);
      if (action) out.push({ action, expected: text(ps[1]) });
    }
    for (const ref of node.compref ?? []) {
      out.push({ action: `[Shared steps ${ref['@_ref'] ?? ''}]`, expected: '' });
      walk(ref);
    }
  };
  walk(doc.steps);
  return out;
}

/**
 * Parses a user-entered work item identifier: "12345", "#12345", "US12345", "US-12345", "AB#12345", or a work
 * item URL. Configured prefixes are accepted case-insensitively, with an optional "-" or space.
 */
export function parseWorkItemId(input: string, prefixes: string[]): number | null {
  const raw = input.trim();
  const urlMatch = raw.match(/_workitems\/edit\/(\d+)/i) ?? raw.match(/workItems\/(\d+)/i);
  if (urlMatch) return toId(urlMatch[1]!);
  if (/^\d+$/.test(raw)) return toId(raw);
  const sorted = [...prefixes].sort((a, b) => b.length - a.length);
  for (const prefix of sorted) {
    if (raw.toUpperCase().startsWith(prefix.toUpperCase())) {
      const rest = raw.slice(prefix.length).replace(/^[\s\-_:]+/, '');
      if (/^\d+$/.test(rest)) return toId(rest);
    }
  }
  return null;
}

function toId(s: string): number | null {
  const n = Number.parseInt(s, 10);
  return Number.isSafeInteger(n) && n > 0 && n < 2_147_483_647 ? n : null;
}
