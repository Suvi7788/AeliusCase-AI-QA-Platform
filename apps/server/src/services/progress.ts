/**
 * In-memory progress of long-running requests (e.g. script generation), keyed by a client-chosen key.
 * The client polls it while its request is pending. Nothing is persisted; entries expire after a few minutes.
 */
export interface ProgressState {
  step: number;
  total: number;
  label: string;
  startedAt: string;
  stepStartedAt: string;
  done: boolean;
  error: string | null;
}

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 200;

export class ProgressTracker {
  private entries = new Map<string, ProgressState & { expires: number }>();

  /** Returns a reporter for one operation; a missing key gives a no-op reporter. */
  reporter(key: string | undefined, total: number) {
    if (!key) return { step: (_n: number, _label: string) => {}, finish: (_error?: string) => {} };
    this.prune();
    const now = new Date().toISOString();
    this.entries.set(key, { step: 0, total, label: 'Starting', startedAt: now, stepStartedAt: now, done: false, error: null, expires: Date.now() + TTL_MS });
    return {
      step: (n: number, label: string) => {
        const e = this.entries.get(key);
        if (e) Object.assign(e, { step: n, label, stepStartedAt: new Date().toISOString(), expires: Date.now() + TTL_MS });
      },
      finish: (error?: string) => {
        const e = this.entries.get(key);
        if (e) Object.assign(e, { step: e.total, label: error ? 'Failed' : 'Done', done: true, error: error ?? null, expires: Date.now() + TTL_MS });
      },
    };
  }

  get(key: string): ProgressState | null {
    const e = this.entries.get(key);
    if (!e || e.expires < Date.now()) return null;
    const { expires: _x, ...state } = e;
    return state;
  }

  private prune() {
    const now = Date.now();
    for (const [k, e] of this.entries) if (e.expires < now) this.entries.delete(k);
    while (this.entries.size >= MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
  }
}
