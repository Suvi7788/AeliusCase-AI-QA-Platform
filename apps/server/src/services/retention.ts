import { eq, inArray, isNull } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { schema } from '../db/client.js';
import { nowIso } from './mappers.js';

const { attachments, executionResults } = schema;

/**
 * Evidence retention. Files of passed results are removed after EVIDENCE_RETENTION_DAYS_PASSED days, files of all
 * other results (failed, flaky, blocked) after EVIDENCE_RETENTION_DAYS days. A result that was flaky keeps its files
 * for the longer period, because its failed attempt is the evidence. Only files are removed: database records,
 * analyses and the deletion date stay, so history is never lost. 0 days disables removal for that class.
 */
export class RetentionService {
  constructor(private readonly ctx: AppContext) {}

  policy() {
    const e = this.ctx.config.evidence;
    return {
      passedKeep: e.passedKeep,
      retentionDays: e.retentionDays,
      retentionDaysPassed: e.retentionDaysPassed,
      capture: { video: this.ctx.config.regression.video, screenshot: this.ctx.config.regression.screenshot, trace: this.ctx.config.regression.trace, retries: this.ctx.config.regression.retries },
      store: this.ctx.evidence.kind,
    };
  }

  run(opts: { dryRun?: boolean; now?: Date } = {}) {
    const now = (opts.now ?? new Date()).getTime();
    const day = 86_400_000;
    const { retentionDays, retentionDaysPassed } = this.ctx.config.evidence;
    const live = this.ctx.db.select().from(attachments).where(isNull(attachments.deletedAt)).all();
    if (!live.length) return { dryRun: Boolean(opts.dryRun), candidates: 0, removed: 0, bytes: 0, files: [] as string[] };
    const results = this.ctx.db.select().from(executionResults).where(inArray(executionResults.id, [...new Set(live.map((a) => a.executionResultId))])).all();
    const byId = new Map(results.map((r) => [r.id, r]));
    const due = live.filter((a) => {
      const r = byId.get(a.executionResultId);
      if (!r) return false;
      const passedClean = r.status === 'Passed' && !r.flaky;
      const days = passedClean ? retentionDaysPassed : retentionDays;
      if (!days) return false;
      const at = Date.parse(r.finishedAt ?? r.createdAt);
      return Number.isFinite(at) && now - at > days * day;
    });
    let removed = 0;
    let bytes = 0;
    if (!opts.dryRun) {
      for (const a of due) {
        try {
          this.ctx.evidence.remove(a.relPath);
        } catch {
          /* already gone */
        }
        this.ctx.db.update(attachments).set({ deletedAt: nowIso() }).where(eq(attachments.id, a.id)).run();
        removed++;
        bytes += a.size;
      }
      if (removed) this.ctx.audit.record('system', 'evidence.retention', 'attachments', null, { removed, bytes, retentionDays, retentionDaysPassed });
    } else bytes = due.reduce((n, a) => n + a.size, 0);
    return { dryRun: Boolean(opts.dryRun), candidates: due.length, removed, bytes, files: due.slice(0, 50).map((a) => a.relPath) };
  }
}
