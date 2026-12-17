/**
 * Deterministic text similarity for duplicate detection. Compares functional intent (title + steps + expected
 * results), not only titles: TF-IDF-weighted cosine over normalised, lightly stemmed tokens, with the title
 * weighted higher and generic QA words removed.
 */

const STOP = new Set(
  `a an the and or of to in on for with by from at as is are be been was were it this that these those then than into via
  verify verifies verified validate validates ensure ensures check checks test tests testing case cases user users should shall must
  can will able when given click clicks clicked select selects selected open opens opened navigate navigates page button field fields
  displayed display displays shown show shows appear appears correctly successfully expected result results step steps new existing
  i me my we our you your has have had not no yes all any each`.split(/\s+/),
);

export function stem(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ss|us|is)$/.test(w)) return w;
  if (/(xes|ches|shes|sses|zes)$/.test(w)) return w.slice(0, -2);
  else if (w.endsWith('s')) w = w.slice(0, -1);
  if (w.length > 7 && /(ation|ment)$/.test(w)) w = w.replace(/(ation|ment)$/, '');
  else if (w.endsWith('ing') && w.length - 3 >= 3) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length - 2 >= 3) w = w.slice(0, -2);
  // save / saved / saving / saves all become "sav"; note / notes become "not" (internal tokens only).
  if (w.endsWith('e') && w.length > 3) w = w.slice(0, -1);
  return w;
}

export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
}

export interface SimilarityDoc {
  ref: string;
  title: string;
  body: string; // steps and expected results
}

type Vec = Map<string, number>;

function tf(doc: SimilarityDoc): Vec {
  const v: Vec = new Map();
  for (const t of tokens(doc.title)) v.set(t, (v.get(t) ?? 0) + 2);
  for (const t of tokens(doc.body)) v.set(t, (v.get(t) ?? 0) + 1);
  return v;
}

function cosine(a: Vec, b: Vec, idf: Map<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [t, w] of a) {
    const x = w * (idf.get(t) ?? 1);
    na += x * x;
    const y = (b.get(t) ?? 0) * (idf.get(t) ?? 1);
    dot += x * y;
  }
  for (const [t, w] of b) {
    const y = w * (idf.get(t) ?? 1);
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface Match {
  ref: string;
  title: string;
  score: number;
}

function vec(text: string): Vec {
  const v: Vec = new Map();
  for (const t of tokens(text)) v.set(t, (v.get(t) ?? 0) + 1);
  return v;
}

/**
 * For each candidate, the best-matching corpus document. When both documents have steps, the score is
 * 0.35 x title similarity + 0.65 x steps/expected-results similarity, so two cases with different titles but the
 * same actions and checks still match; otherwise the combined text is compared.
 */
export function bestMatches(candidates: SimilarityDoc[], corpus: SimilarityDoc[]): (Match | null)[] {
  const all = [...candidates, ...corpus];
  const df = new Map<string, number>();
  const combined = all.map(tf);
  const titles = all.map((d) => vec(d.title));
  const bodies = all.map((d) => vec(d.body));
  for (const v of combined) for (const t of v.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const n = all.length;
  const idf = new Map<string, number>();
  for (const [t, d] of df) idf.set(t, Math.log(1 + n / d));
  const nc = candidates.length;
  return candidates.map((_, ci) => {
    let best: Match | null = null;
    corpus.forEach((doc, ki) => {
      const k = nc + ki;
      const bothHaveSteps = bodies[ci]!.size >= 3 && bodies[k]!.size >= 3;
      const score = bothHaveSteps
        ? 0.35 * cosine(titles[ci]!, titles[k]!, idf) + 0.65 * cosine(bodies[ci]!, bodies[k]!, idf)
        : cosine(combined[ci]!, combined[k]!, idf);
      if (!best || score > best.score) best = { ref: doc.ref, title: doc.title, score };
    });
    return best;
  });
}

export const DUPLICATE_THRESHOLD = 0.82;
export const SIMILAR_THRESHOLD = 0.55;

export function classifySimilarity(score: number): 'duplicate' | 'similar' | 'new' {
  if (score >= DUPLICATE_THRESHOLD) return 'duplicate';
  if (score >= SIMILAR_THRESHOLD) return 'similar';
  return 'new';
}

/** Short keywords of a story title for searching existing coverage. */
export function keywordsOf(text: string, limit = 4): string[] {
  const words = (text.toLowerCase().match(/[a-z][a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w));
  return [...new Set(words)].slice(0, limit);
}
