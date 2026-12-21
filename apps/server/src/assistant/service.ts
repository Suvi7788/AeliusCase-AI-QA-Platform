import path from 'node:path';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import type { Services } from '../app.js';
import { schema } from '../db/client.js';
import type { AiImage } from '../ai/provider.js';
import { redact } from '../security/redact.js';
import { badRequest, conflict, notFound } from '../services/errors.js';
import { nowIso } from '../services/mappers.js';
import { ASSISTANT_SYSTEM, AssistantStep, buildAssistantPrompt, mockAssistantStep, type TranscriptItem } from './agent.js';
import { ASSISTANT_TOOLS, getTool, parseToolInput, runTool, type Refs, type ToolResult } from './tools.js';

const { chatConversations, chatMessages, chatActions } = schema;

/** Steps (model calls) per reply: read, read again, answer. */
export const MAX_STEPS = 4;
const RESULT_CHARS = 7000;
const STEP_RESULT_CHARS = 30_000;

const clip = (v: unknown, n: number) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v, null, 1);
  return s.length > n ? `${s.slice(0, n)}\n… (truncated)` : s;
};

type StepResult = { tool: string; ok: boolean; result: string; data?: unknown };

/**
 * AI QA Assistant conversations. A user message starts a reply in the background: the model reads platform data with
 * read tools (run immediately, recorded as actions) and may propose write tools, which wait for QA. A proposed action
 * runs only through confirm(), as the confirming user, using the platform's services and approval gates; its real
 * result is recorded on the action, added to the conversation and audited.
 */
export class AssistantService {
  private readonly inflight = new Map<number, Promise<void>>();

  constructor(
    private readonly ctx: AppContext,
    private readonly services: Services,
  ) {}

  /** After a restart: replies and actions that were in progress are marked as interrupted (never left "running"). */
  recover() {
    const msg = 'Interrupted: the server restarted while this was in progress. Send the message again.';
    this.ctx.db.update(chatMessages).set({ status: 'error', error: msg, progress: null }).where(eq(chatMessages.status, 'pending')).run();
    this.ctx.db.update(chatActions).set({ status: 'failed', error: msg }).where(eq(chatActions.status, 'running')).run();
  }

  tools() {
    return ASSISTANT_TOOLS.map((t) => ({ name: t.name, kind: t.kind, description: t.description }));
  }

  // ---------------------------------------------------------------- conversations

  list() {
    const convs = this.ctx.db.select().from(chatConversations).where(isNull(chatConversations.deletedAt)).orderBy(desc(chatConversations.updatedAt)).all();
    const pending = this.ctx.db
      .select({ conversationId: chatActions.conversationId, n: sql<number>`count(*)` })
      .from(chatActions)
      .where(eq(chatActions.status, 'proposed'))
      .groupBy(chatActions.conversationId)
      .all();
    const busy = new Set(this.ctx.db.select({ c: chatMessages.conversationId }).from(chatMessages).where(eq(chatMessages.status, 'pending')).all().map((x) => x.c));
    return convs.map((c) => ({ ...c, proposedActions: pending.find((p) => p.conversationId === c.id)?.n ?? 0, busy: busy.has(c.id) }));
  }

  create(actor: string, title?: string) {
    const row = this.ctx.db.insert(chatConversations).values({ title: (title?.trim() || 'New conversation').slice(0, 120), createdBy: actor }).returning().get();
    this.ctx.audit.record(actor, 'assistant.conversation_create', 'chat_conversation', row.id);
    return row;
  }

  private conv(id: number) {
    const c = this.ctx.db.select().from(chatConversations).where(eq(chatConversations.id, id)).get();
    if (!c || c.deletedAt) throw notFound(`Conversation ${id}`);
    return c;
  }

  get(id: number) {
    const c = this.conv(id);
    const messages = this.ctx.db.select().from(chatMessages).where(eq(chatMessages.conversationId, id)).orderBy(asc(chatMessages.id)).all();
    const actions = this.ctx.db.select().from(chatActions).where(eq(chatActions.conversationId, id)).orderBy(asc(chatActions.id)).all();
    const tools = new Map(ASSISTANT_TOOLS.map((t) => [t.name, t]));
    return {
      ...c,
      messages,
      actions: actions.map((a) => {
        const t = tools.get(a.tool);
        let confirmText: string | null = null;
        try {
          confirmText = t?.confirmText && a.kind === 'write' ? t.confirmText(a.input as never) : null;
        } catch {
          confirmText = null;
        }
        return { ...a, confirmText };
      }),
    };
  }

  rename(id: number, title: string, actor: string) {
    this.conv(id);
    this.ctx.db.update(chatConversations).set({ title: title.trim().slice(0, 120) }).where(eq(chatConversations.id, id)).run();
    this.ctx.audit.record(actor, 'assistant.conversation_rename', 'chat_conversation', id, { title });
    return this.conv(id);
  }

  /** Hides the conversation. Its messages and actions stay for the audit trail (actions that changed data are also in audit_logs). */
  remove(id: number, actor: string) {
    this.conv(id);
    if (this.inflight.has(id)) throw conflict('Claude is still working on this conversation; wait for the reply before deleting it.');
    this.ctx.db.update(chatConversations).set({ deletedAt: nowIso(), deletedBy: actor }).where(eq(chatConversations.id, id)).run();
    this.ctx.audit.record(actor, 'assistant.conversation_delete', 'chat_conversation', id);
    return { id, deleted: true };
  }

  // ---------------------------------------------------------------- messages

  /** Stores the message and starts Claude's reply in the background (poll get() for progress and the result). */
  send(id: number, text: string, actor: string) {
    const c = this.conv(id);
    const clean = redact(text.trim());
    if (!clean) throw badRequest('Write a message.');
    if (this.inflight.has(id) || this.ctx.db.select().from(chatMessages).where(and(eq(chatMessages.conversationId, id), eq(chatMessages.status, 'pending'))).get())
      throw conflict('Claude is still replying in this conversation; wait for the reply first.');
    const user = this.ctx.db.insert(chatMessages).values({ conversationId: id, role: 'user', content: clean, createdBy: actor }).returning().get();
    const reply = this.ctx.db.insert(chatMessages).values({ conversationId: id, role: 'assistant', content: '', status: 'pending', progress: 'Thinking…', createdBy: actor }).returning().get();
    const title = c.title === 'New conversation' ? clean.replace(/\s+/g, ' ').slice(0, 70) : c.title;
    this.ctx.db.update(chatConversations).set({ updatedAt: nowIso(), title }).where(eq(chatConversations.id, id)).run();
    const p = this.process(id, reply.id, actor).finally(() => this.inflight.delete(id));
    this.inflight.set(id, p);
    return { userMessageId: user.id, assistantMessageId: reply.id };
  }

  /** Waits for the conversation's reply in progress (tests). */
  async idle(id: number) {
    await this.inflight.get(id);
  }

  private progress(messageId: number, text: string) {
    this.ctx.db.update(chatMessages).set({ progress: text }).where(eq(chatMessages.id, messageId)).run();
  }

  /** The conversation as the model sees it: messages, plus what each action did (reads in one line). */
  private transcript(conversationId: number, beforeMessageId: number): TranscriptItem[] {
    const msgs = this.ctx.db.select().from(chatMessages).where(eq(chatMessages.conversationId, conversationId)).orderBy(asc(chatMessages.id)).all().filter((m) => m.id < beforeMessageId);
    const acts = this.ctx.db.select().from(chatActions).where(eq(chatActions.conversationId, conversationId)).orderBy(asc(chatActions.id)).all();
    const items: TranscriptItem[] = [];
    for (const m of msgs) {
      if (m.role === 'tool') {
        items.push({ role: 'action', text: m.content });
        continue;
      }
      if (m.role === 'assistant' && m.status === 'error') {
        items.push({ role: 'assistant', text: `(this reply failed: ${m.error ?? 'error'})` });
        continue;
      }
      items.push({ role: m.role as 'user' | 'assistant', text: m.content });
      for (const a of acts.filter((x) => x.messageId === m.id)) {
        if (a.kind === 'read') items.push({ role: 'action', text: `read ${a.tool}: ${a.status === 'completed' ? a.summary : `failed: ${a.error}`}` });
        else if (a.status === 'proposed') items.push({ role: 'action', text: `proposal #${a.id} ${a.tool} is waiting for QA: ${JSON.stringify(a.input).slice(0, 600)}` });
      }
    }
    return items.slice(-40).map((i) => ({ ...i, text: i.text.slice(0, 4000) }));
  }

  private async process(conversationId: number, messageId: number, actor: string) {
    const transcript = this.transcript(conversationId, messageId);
    const lastUser = [...transcript].reverse().find((t) => t.role === 'user')?.text ?? '';
    const stepResults: StepResult[] = [];
    let images: AiImage[] = [];
    let provider: { name: string; model: string | null; isMock: boolean } | null = null;
    try {
      let final: AssistantStep | null = null;
      for (let step = 0; step < MAX_STEPS; step++) {
        this.progress(messageId, step === 0 ? 'Thinking…' : `Thinking about ${stepResults.length} result(s)…`);
        const res = await this.ctx.runner.run(
          {
            agent: 'qa-assistant',
            system: ASSISTANT_SYSTEM,
            user: buildAssistantPrompt(transcript, stepResults, step, MAX_STEPS, new Date().toISOString().slice(0, 10)),
            schema: AssistantStep,
            fallback: () => mockAssistantStep(lastUser, stepResults, step),
            images: images.length ? images : undefined,
            maxTokens: 8000,
          },
          { actor, inputSummary: `AI QA Assistant: conversation ${conversationId}, step ${step + 1}`, outputSummary: (o) => `${o.toolCalls.length} tool call(s)` },
        );
        provider = { name: res.provider, model: res.model, isMock: res.isMock };
        const calls = res.output.toolCalls;
        const known = calls.filter((c) => ASSISTANT_TOOLS.some((t) => t.name === c.tool));
        for (const c of calls.filter((x) => !known.includes(x))) {
          this.ctx.db.insert(chatActions).values({ conversationId, messageId, tool: c.tool.slice(0, 80), kind: 'read', input: null, reason: c.reason, status: 'failed', error: `Unknown tool "${c.tool}": only the listed tools exist.` }).run();
          stepResults.push({ tool: c.tool, ok: false, result: `Unknown tool "${c.tool}". Use only the listed tools.` });
        }
        const reads = known.filter((c) => getTool(c.tool).kind === 'read');
        const writes = known.filter((c) => getTool(c.tool).kind === 'write');
        if (reads.length && step < MAX_STEPS - 1) {
          if (writes.length) stepResults.push({ tool: '(platform)', ok: false, result: 'Write tools requested together with read tools were ignored. Propose them again after reading.' });
          images = [];
          for (const c of reads) {
            const r = await this.runRead(conversationId, messageId, c, actor);
            stepResults.push(r);
            images.push(...this.screenshotsFor(r));
          }
          images = images.slice(0, 2);
          const total = stepResults.reduce((n, r) => n + r.result.length, 0);
          if (total > STEP_RESULT_CHARS) for (const r of stepResults) r.result = clip(r.result, Math.floor(STEP_RESULT_CHARS / stepResults.length));
          continue;
        }
        for (const c of writes) this.propose(conversationId, messageId, c);
        final = res.output;
        break;
      }
      this.ctx.db
        .update(chatMessages)
        .set({ content: redact(final?.reply ?? 'I could not finish within the allowed steps. Ask again with a narrower request.'), status: 'complete', progress: null, provider: provider?.name ?? null, model: provider?.model ?? null, isMock: provider?.isMock ?? false })
        .where(eq(chatMessages.id, messageId))
        .run();
    } catch (err) {
      const e = err as Error & { code?: string };
      this.ctx.db
        .update(chatMessages)
        .set({ status: 'error', progress: null, error: redact(`${e.code ? `${e.code}: ` : ''}${e.message}`).slice(0, 2000), provider: provider?.name ?? this.ctx.runner.provider.name, model: provider?.model ?? this.ctx.runner.provider.model, isMock: provider?.isMock ?? this.ctx.runner.provider.isMock })
        .where(eq(chatMessages.id, messageId))
        .run();
    } finally {
      this.ctx.db.update(chatConversations).set({ updatedAt: nowIso() }).where(eq(chatConversations.id, conversationId)).run();
    }
  }

  private async runRead(conversationId: number, messageId: number, c: { tool: string; inputJson: string; reason: string }, actor: string): Promise<StepResult> {
    const tool = getTool(c.tool);
    let input: unknown = null;
    const row = this.ctx.db.insert(chatActions).values({ conversationId, messageId, tool: tool.name, kind: 'read', input: null, reason: c.reason, status: 'running' }).returning().get();
    try {
      input = parseToolInput(tool, JSON.parse(c.inputJson || '{}'));
      this.ctx.db.update(chatActions).set({ input }).where(eq(chatActions.id, row.id)).run();
      this.progress(messageId, `Reading: ${tool.name.replace(/_/g, ' ')} ${shortInput(input)}`);
      const r = await runTool(tool, input, { ctx: this.ctx, services: this.services, actor });
      this.ctx.db.update(chatActions).set({ status: 'completed', summary: r.summary, output: r.data as never, executedAt: nowIso() }).where(eq(chatActions.id, row.id)).run();
      this.addRefs(conversationId, r.refs);
      return { tool: tool.name, ok: true, result: `${r.summary}\n${clip(r.data, RESULT_CHARS)}`, data: r.data };
    } catch (err) {
      const msg = err instanceof SyntaxError ? `inputJson is not valid JSON: ${err.message}` : (err as Error).message;
      this.ctx.db.update(chatActions).set({ status: 'failed', error: redact(msg).slice(0, 2000), executedAt: nowIso() }).where(eq(chatActions.id, row.id)).run();
      return { tool: tool.name, ok: false, result: msg };
    }
  }

  /** A write tool the model asked for: stored as a proposal (validated) for QA to review. Invalid input is shown as failed. */
  private propose(conversationId: number, messageId: number, c: { tool: string; inputJson: string; reason: string }) {
    const tool = getTool(c.tool);
    try {
      const input = parseToolInput(tool, JSON.parse(c.inputJson || '{}'));
      this.ctx.db.insert(chatActions).values({ conversationId, messageId, tool: tool.name, kind: 'write', input, reason: c.reason, status: 'proposed', summary: tool.confirmText?.(input) ?? tool.name }).run();
    } catch (err) {
      const msg = err instanceof SyntaxError ? `inputJson is not valid JSON: ${err.message}` : (err as Error).message;
      this.ctx.db.insert(chatActions).values({ conversationId, messageId, tool: tool.name, kind: 'write', input: safeJson(c.inputJson), reason: c.reason, status: 'failed', error: `Could not prepare this action: ${msg}` }).run();
    }
  }

  /** The final failure screenshots of an investigated result, when screenshots may be sent to the AI. */
  private screenshotsFor(r: StepResult): AiImage[] {
    if (!r.ok || r.tool !== 'get_execution_result' || !this.ctx.config.ai.sendScreenshots || !this.ctx.runner.provider.supportsImages) return [];
    const ev = ((r.data as any)?.evidence ?? []) as { attempt: number; kind: string; url: string; name: string }[];
    const lastAttempt = Math.max(0, ...ev.map((e) => e.attempt ?? 0));
    const out: AiImage[] = [];
    for (const e of ev.filter((x) => x.kind === 'screenshot' && (x.attempt ?? 0) === lastAttempt).slice(0, 2)) {
      try {
        const { row } = this.services.executions.attachment(Number(e.url.split('/').pop()));
        const ext = path.extname(row.relPath).toLowerCase();
        if (!['.png', '.jpg', '.jpeg'].includes(ext) || row.size > 4_000_000) continue;
        out.push({ mediaType: ext === '.png' ? 'image/png' : 'image/jpeg', base64: this.ctx.evidence.readBuffer(row.relPath).toString('base64'), label: e.name });
      } catch {
        /* evidence removed or unreadable: the text evidence is still given */
      }
    }
    return out;
  }

  private addRefs(conversationId: number, refs?: Refs) {
    if (!refs) return;
    const c = this.ctx.db.select().from(chatConversations).where(eq(chatConversations.id, conversationId)).get();
    if (!c) return;
    const merge = (a: number[], b?: number[]) => [...new Set([...(a ?? []), ...(b ?? []).filter((x) => Number.isInteger(x) && x > 0)])].slice(-200);
    this.ctx.db
      .update(chatConversations)
      .set({ storyIds: merge(c.storyIds, refs.storyIds), testCaseIds: merge(c.testCaseIds, refs.testCaseIds), executionIds: merge(c.executionIds, refs.executionIds), adoWorkItemIds: merge(c.adoWorkItemIds, refs.adoWorkItemIds) })
      .where(eq(chatConversations.id, conversationId))
      .run();
  }

  // ---------------------------------------------------------------- actions (QA decisions)

  /**
   * Runs a proposed action on QA's explicit confirmation, as that user, with the (optionally edited) input validated
   * again. The real result (or error) is stored on the action, added to the conversation and audited.
   */
  async confirm(actionId: number, actor: string, editedInput?: unknown) {
    const a = this.action(actionId);
    if (a.kind !== 'write') throw badRequest('Only proposed actions can be confirmed.');
    const tool = getTool(a.tool);
    const input = parseToolInput(tool, editedInput ?? a.input);
    const claimed = this.ctx.db
      .update(chatActions)
      .set({ status: 'running', input, decidedBy: actor, decidedAt: nowIso() })
      .where(and(eq(chatActions.id, actionId), eq(chatActions.status, 'proposed')))
      .run();
    if (claimed.changes !== 1) throw conflict(`Action #${actionId} is ${this.action(actionId).status}, not waiting for confirmation.`);
    let result: ToolResult | null = null;
    try {
      result = await runTool(tool, input, { ctx: this.ctx, services: this.services, actor });
      this.ctx.db.update(chatActions).set({ status: 'completed', summary: result.summary, output: result.data as never, executedAt: nowIso() }).where(eq(chatActions.id, actionId)).run();
      this.addRefs(a.conversationId, result.refs);
      this.note(a.conversationId, `QA (${actor}) confirmed ${tool.name}. Result: ${result.summary}\n${clip(result.data, 1500)}`, actor);
    } catch (err) {
      const msg = redact((err as Error).message).slice(0, 2000);
      this.ctx.db.update(chatActions).set({ status: 'failed', error: msg, executedAt: nowIso() }).where(eq(chatActions.id, actionId)).run();
      this.note(a.conversationId, `QA (${actor}) confirmed ${tool.name}, but it FAILED: ${msg}`, actor);
    }
    this.ctx.audit.record(actor, 'assistant.action', 'chat_action', actionId, { conversationId: a.conversationId, tool: tool.name, status: result ? 'completed' : 'failed', summary: result?.summary ?? null, edited: editedInput !== undefined });
    return this.action(actionId);
  }

  reject(actionId: number, actor: string, reason?: string) {
    const a = this.action(actionId);
    const r = this.ctx.db
      .update(chatActions)
      .set({ status: 'rejected', decidedBy: actor, decidedAt: nowIso(), error: reason ? redact(reason).slice(0, 2000) : null })
      .where(and(eq(chatActions.id, actionId), eq(chatActions.status, 'proposed')))
      .run();
    if (r.changes !== 1) throw conflict(`Action #${actionId} is ${a.status}, not waiting for confirmation.`);
    this.note(a.conversationId, `QA (${actor}) rejected the proposed ${a.tool}${reason ? `: ${reason}` : ''}.`, actor);
    this.ctx.audit.record(actor, 'assistant.action_reject', 'chat_action', actionId, { conversationId: a.conversationId, tool: a.tool, reason });
    return this.action(actionId);
  }

  private action(id: number) {
    const a = this.ctx.db.select().from(chatActions).where(eq(chatActions.id, id)).get();
    if (!a) throw notFound(`Action ${id}`);
    this.conv(a.conversationId);
    return a;
  }

  /** An action outcome in the conversation's timeline (role "tool"), so follow-up messages have it as context. */
  private note(conversationId: number, text: string, actor: string) {
    this.ctx.db.insert(chatMessages).values({ conversationId, role: 'tool', content: redact(text), createdBy: actor }).run();
    this.ctx.db.update(chatConversations).set({ updatedAt: nowIso() }).where(eq(chatConversations.id, conversationId)).run();
  }
}

function shortInput(input: unknown) {
  const v = Object.values((input ?? {}) as Record<string, unknown>).filter((x) => typeof x === 'string' || typeof x === 'number').slice(0, 2);
  return v.length ? `(${v.join(', ')})` : '';
}

function safeJson(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return { raw: String(s).slice(0, 2000) };
  }
}
