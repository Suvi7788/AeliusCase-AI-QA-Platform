/**
 * Turns test case steps into bug repro steps with ONE action per line.
 *
 * Test case steps are often compound ("Session A: from the dashboard, open X > Docs, open Move on the document, then
 * select Y and click Move"). A developer reading a bug needs each action on its own line, so a step is split at
 * "then", semicolons, and at commas / "and" that start a new action verb; "open A > B" paths become one line per
 * level; a leading "from the X" becomes "Go to the X". A "Session A:" prefix is kept on every line it applies to.
 * Commas that do not start a new action (e.g. "Type, Category and Note") are left alone. Teardown / "repeat the
 * steps" housekeeping is not a repro step and is left out.
 */

const VERBS = [
  'open', 'click', 'select', 'choose', 'go', 'navigate', 'type', 'enter', 'fill', 'delete', 'remove', 'upload', 'download',
  'check', 'uncheck', 'tick', 'untick', 'verify', 'confirm', 'search', 'close', 'press', 'reload', 'refresh', 'set', 'read',
  'move', 'cancel', 'save', 'add', 'return', 'wait', 'scroll', 'expand', 'collapse', 'sign', 'log', 'create', 'edit',
  'change', 'drag', 'drop', 'hover', 'switch', 'repeat', 'find', 'attach', 'submit', 'apply',
];
const VERB = `(?:${VERBS.join('|')})\\b`;

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

const PREP = '(?:for|to|of|in|on|with|by|from|into)';
/** Test housekeeping, not something a developer repeats to see the bug. */
const HOUSEKEEPING = /^(?:teardown|clean ?up|cleanup|repeat (?:the |these )?steps)\b/i;

/** Splits one sentence into action clauses. */
function clausesOf(sentence: string): string[] {
  const raw = sentence
    // "…, then …", "… and then …", "…; …", "… then …"
    .split(/\s*(?:,\s*and then|,\s*then|;|\band then\b|\bthen\b)\s*/i)
    // ", <verb> …" and " and <verb> …" start a new action
    .flatMap((part) => part.split(new RegExp(`\\s*(?:,|\\band\\b)\\s+(?=${VERB})`, 'i')))
    .map((c) => c.trim().replace(/^,\s*/, '').replace(/,$/, ''))
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    // "Search for and click X" -> "Search for X", "Click X"
    const dangling = new RegExp(`\\s${PREP}$`, 'i').test(c);
    const next = raw[i + 1];
    if (dangling && next) {
      const obj = next.replace(new RegExp(`^${VERB}\\s*`, 'i'), '');
      out.push(`${c} ${obj}`, next);
      i++;
      continue;
    }
    // "Open the details of X, then of Y" -> "Open the details of Y"
    const tail = new RegExp(`^(${PREP})\\s+(.+)$`, 'i').exec(c);
    const prev = out[out.length - 1];
    if (tail && prev) {
      const at = prev.toLowerCase().lastIndexOf(` ${tail[1]!.toLowerCase()} `);
      if (at > 0) {
        out.push(`${prev.slice(0, at)} ${tail[1]} ${tail[2]}`);
        continue;
      }
    }
    out.push(c);
  }
  return out;
}

/** Splits one test case step into single-action lines (housekeeping such as teardown is left out). */
export function splitStep(step: string): string[] {
  let text = step.replace(/\s+/g, ' ').trim().replace(/[.;]+$/, '');
  if (!text) return [];
  const session = /^(session\s+[a-z0-9]+)\s*:\s*/i.exec(text);
  if (session) text = text.slice(session[0].length);
  const prefix = session ? `${cap(session[1]!)}: ` : '';

  const lines: string[] = [];
  for (const sentence of text.split(/\.\s+(?=[A-Z])/)) {
    for (const c of clausesOf(sentence.replace(/\.$/, ''))) {
      if (HOUSEKEEPING.test(c)) continue;
      const from = /^from (the )?(.+)$/i.exec(c);
      if (from) {
        lines.push(`Go to the ${from[2]}`);
        continue;
      }
      const path = /^(open|go to|navigate to)\s+(.+)$/i.exec(c);
      if (path && path[2]!.includes('>')) {
        path[2]!.split(/\s*>\s*/).filter(Boolean).forEach((p, i) => lines.push(i === 0 ? `${cap(path[1]!)} ${p}` : `Open ${p}`));
        continue;
      }
      // "Move the document to X through A > B > C" -> "Click A (to move the document to X)", "Click B", "Click C"
      const via = /^(.+?)\s+(?:through|via|using)\s+(.+>.+)$/i.exec(c);
      if (via) {
        via[2]!.split(/\s*>\s*/).filter(Boolean).forEach((p, i) => lines.push(i === 0 ? `Click ${p} (to ${via[1]![0]!.toLowerCase()}${via[1]!.slice(1)})` : `Click ${p}`));
        continue;
      }
      lines.push(cap(c));
    }
  }
  return lines.map((l) => `${prefix}${l}`);
}

export const FAIL_MARK = '<-- fails here';
export const PRECONDITION = 'Precondition: ';

/**
 * Repro steps for a bug: preconditions (prefixed "Precondition: "), then the test case steps up to and including the
 * failed one, split into single actions. The last action of the failed step carries the FAIL_MARK.
 */
export function reproStepsFor(preconditions: string[], steps: { stepNo: number; action: string }[], failedStep: number | null): string[] {
  const out = preconditions.map((p) => `${PRECONDITION}${p.trim()}`).filter((p) => p.length > PRECONDITION.length);
  for (const st of steps) {
    if (failedStep && st.stepNo > failedStep) break;
    const lines = splitStep(st.action);
    out.push(...lines);
    // mark the failed step's last action (or the last action before it, if the step was only housekeeping)
    if (st.stepNo === failedStep && out.length > preconditions.length) out[out.length - 1] = `${out[out.length - 1]}  ${FAIL_MARK}`;
  }
  return out;
}
