import { desc, eq, and } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { auditLogs, aiActivityLogs } from '../db/schema.js';
import { redactDeep, redact } from '../security/redact.js';

/** Append-only audit trail of every state-changing action (who, what, which entity, details). */
export class AuditService {
  constructor(private readonly db: Db) {}

  record(actor: string, action: string, entityType: string, entityId: string | number | null, details?: unknown): void {
    this.db
      .insert(auditLogs)
      .values({
        actor,
        action,
        entityType,
        entityId: entityId === null ? null : String(entityId),
        details: details === undefined ? null : redactDeep(details),
      })
      .run();
  }

  list(opts: { entityType?: string; entityId?: string; limit?: number } = {}) {
    const where = [];
    if (opts.entityType) where.push(eq(auditLogs.entityType, opts.entityType));
    if (opts.entityId) where.push(eq(auditLogs.entityId, opts.entityId));
    return this.db
      .select()
      .from(auditLogs)
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(auditLogs.id))
      .limit(Math.min(opts.limit ?? 100, 1000))
      .all();
  }

  recordAi(entry: {
    agent: string;
    provider: string;
    model: string | null;
    isMock: boolean;
    storyId?: number | null;
    status: 'success' | 'error';
    inputSummary?: string;
    outputSummary?: string;
    error?: string;
    durationMs?: number;
    inputTokens?: number | null;
    outputTokens?: number | null;
    actor?: string;
  }): void {
    this.db
      .insert(aiActivityLogs)
      .values({
        ...entry,
        storyId: entry.storyId ?? null,
        inputSummary: entry.inputSummary ? redact(entry.inputSummary).slice(0, 2000) : null,
        outputSummary: entry.outputSummary ? redact(entry.outputSummary).slice(0, 2000) : null,
        error: entry.error ? redact(entry.error).slice(0, 2000) : null,
        inputTokens: entry.inputTokens ?? null,
        outputTokens: entry.outputTokens ?? null,
        actor: entry.actor ?? null,
      })
      .run();
  }

  listAi(limit = 100) {
    return this.db.select().from(aiActivityLogs).orderBy(desc(aiActivityLogs.id)).limit(Math.min(limit, 1000)).all();
  }
}
