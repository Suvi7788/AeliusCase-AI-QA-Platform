import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { z, ZodError } from 'zod';
import {
  BugEditInput,
  BugFromResultInput,
  ConversationInput,
  AssistantMessageInput,
  ActionConfirmInput,
  ActionRejectInput,
  BugPublishInput,
  BulkApproveInput,
  ExecutionApproveInput,
  ExecutionBulkInput,
  ExecutionCreateInput,
  ExclusionInput,
  AnalysisFilters,
  BulkReviewInput,
  ReopenInput,
  RunRecordInput,
  TestMergeInput,
  FailureReviewInput,
  GenerateScriptsInput,
  PublishTestCasesInput,
  ReviewActionInput,
  ScriptDecisionInput,
  StoryIdInput,
  TestCaseEditInput,
} from '@aqa/shared';
import { PLATFORM_ROOT, publicConfig, type AppConfig, type Secrets } from './config.js';
import type { AppContext } from './context.js';
import { AppError, badRequest } from './services/errors.js';
import { StoryService } from './services/stories.js';
import { TestCaseService } from './services/test-cases.js';
import { ProgressTracker } from './services/progress.js';
import { AutomationService } from './services/automation.js';
import { ExecutionService } from './services/executions.js';
import { FailureService } from './services/failures.js';
import { ReportService } from './services/reports.js';
import { integrationStatus } from './services/status.js';
import { ResultService } from './services/results.js';
import { RetentionService } from './services/retention.js';
import { HistoryService, type HistoryFilters } from './services/history.js';
import { AssistantService } from './assistant/service.js';
import { AiProviderError } from './ai/provider.js';
import { redact } from './security/redact.js';

export interface Services {
  stories: StoryService;
  cases: TestCaseService;
  automation: AutomationService;
  executions: ExecutionService;
  failures: FailureService;
  reports: ReportService;
  results: ResultService;
  retention: RetentionService;
  history: HistoryService;
  assistant: AssistantService;
}

export function createServices(ctx: AppContext): Services {
  const stories = new StoryService(ctx);
  const cases = new TestCaseService(ctx);
  const automation = new AutomationService(ctx, cases, stories);
  const executions = new ExecutionService(ctx, cases);
  const failures = new FailureService(ctx, cases);
  const history = new HistoryService(ctx);
  const reports = new ReportService(ctx, stories, executions, automation, history);
  const results = new ResultService(ctx);
  const retention = new RetentionService(ctx);
  // Failure analysis (read-only) starts automatically when a run finishes; nothing is published.
  executions.setFinishedHook(async (id) => {
    await failures.analyzeExecution(id, 'system');
  });
  const services = { stories, cases, automation, executions, failures, reports, results, retention, history } as Services;
  services.assistant = new AssistantService(ctx, services);
  return services;
}

const ACTOR_RE = /^[\p{L}\p{N} ._@'-]{2,60}$/u;
const IdParam = z.object({ id: z.coerce.number().int().positive() });
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Execution Centre filters (all optional, combinable). */
const HistoryQuery = z.object({
  from: dateStr.optional(),
  to: dateStr.optional(),
  status: z.string().max(30).optional(),
  executedBy: z.string().max(120).optional(),
  requestedBy: z.string().max(120).optional(),
  runId: z.string().max(20).optional(),
  executionType: z.string().max(20).optional(),
  environment: z.string().max(20).optional(),
  storyId: z.coerce.number().int().positive().optional(),
  suiteId: z.coerce.number().int().positive().optional(),
  testCaseId: z.coerce.number().int().positive().optional(),
  testId: z.coerce.number().int().positive().optional(),
  category: z.string().max(60).optional(),
  flaky: z.enum(['true', 'false']).optional(),
  excluded: z.enum(['include', 'only', 'hide']).optional(),
  limit: z.coerce.number().int().positive().max(20000).optional(),
});
const historyFilters = (q: unknown): HistoryFilters => {
  const v = parse(HistoryQuery, q);
  return { ...v, flaky: v.flaky === undefined ? undefined : v.flaky === 'true' };
};

function actorOf(req: FastifyRequest, required: boolean): string {
  const raw = req.headers['x-qa-user'];
  const v = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (v && ACTOR_RE.test(v)) return v;
  if (required) throw badRequest('Set your reviewer name (top right of the UI, sent as the X-QA-User header): approvals and changes are recorded against it.');
  return 'anonymous';
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  return schema.parse(value ?? {});
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export async function buildApp(ctx: AppContext, services = createServices(ctx)): Promise<FastifyInstance> {
  const generationProgress = new ProgressTracker();
  const app = Fastify({
    logger: {
      level: ctx.config.logLevel,
      redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'], censor: '[REDACTED]' },
      ...(ctx.config.nodeEnv === 'test' ? { level: 'silent' } : {}),
    },
    bodyLimit: 2 * 1024 * 1024,
  });

  // Accept an empty JSON body (action buttons POST without one).
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = String(body ?? '').trim();
    if (!text) return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch {
      const err = new Error('Invalid JSON body') as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  await app.register(cors, { origin: [/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/] });

  // API token (required whenever the server listens beyond loopback; enforced at start-up in index.ts).
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/') || req.url === '/api/health') return;
    const token = ctx.secrets.apiToken;
    if (!token) return;
    const header = req.headers.authorization ?? '';
    const given = header.startsWith('Bearer ') ? header.slice(7) : (req.query as any)?.token;
    if (!given || !safeEqual(String(given), token)) {
      reply.code(401).send({ error: 'UNAUTHORIZED', message: 'API token required.' });
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: err.code, message: err.message, details: err.details });
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: 'VALIDATION', message: 'Invalid request', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    if (err instanceof AiProviderError) return reply.code(502).send({ error: `AI_${err.code}`, message: err.message });
    const status = (err as any).statusCode && (err as any).statusCode < 500 ? (err as any).statusCode : 500;
    if (status >= 500) req.log.error({ err: redact(String((err as Error).stack ?? err)) }, 'request failed');
    return reply.code(status).send({ error: status >= 500 ? 'INTERNAL' : 'REQUEST', message: redact((err as Error).message) });
  });

  const { stories, cases, automation, executions, failures, reports, results, retention, history } = services;

  // ------------------------------------------------------------ system
  app.get('/api/health', async () => ({ ok: true, time: new Date().toISOString() }));
  app.get('/api/config', async () => publicConfig(ctx.config, ctx.secrets));
  app.get('/api/status', async (req) => integrationStatus(ctx, { live: (req.query as any)?.live === '1' }));
  app.get('/api/dashboard', async (req) => ({ ...reports.dashboard(), execution: history.stats(historyFilters(req.query)) }));
  app.get('/api/audit', async (req) => {
    const q = req.query as any;
    return ctx.audit.list({ entityType: q.entityType, entityId: q.entityId, limit: Number(q.limit) || 200 });
  });
  app.get('/api/ai-activity', async (req) => ctx.audit.listAi(Number((req.query as any).limit) || 200));

  // ------------------------------------------------------------ user stories
  app.get('/api/stories', async () => stories.listStories());
  app.post('/api/stories/retrieve', async (req) => {
    const { storyId } = parse(StoryIdInput, req.body);
    return stories.retrieve(storyId, actorOf(req, false));
  });
  app.post('/api/stories/manual', async (req) => {
    const body = parse(
      z.object({ id: z.number().int().positive(), title: z.string().min(3).max(255), description: z.string().max(20000).default(''), acceptanceCriteria: z.string().max(20000).default('') }),
      req.body,
    );
    return stories.importManual(body, actorOf(req, true));
  });
  app.get('/api/stories/:id', async (req) => stories.detail(parse(IdParam, req.params).id));
  app.post('/api/stories/:id/analyze', async (req) => stories.analyze(parse(IdParam, req.params).id, actorOf(req, false)));
  app.post('/api/stories/:id/generate', async (req) => {
    const { maxCases } = parse(z.object({ maxCases: z.number().int().min(1).max(60).optional() }), req.body);
    return stories.generate(parse(IdParam, req.params).id, actorOf(req, false), maxCases);
  });

  // ------------------------------------------------------------ test cases (review & approval)
  app.get('/api/test-cases', async (req) => {
    const q = parse(
      z.object({ storyId: z.coerce.number().int().optional(), reviewStatus: z.string().optional(), automationStatus: z.string().optional(), search: z.string().max(100).optional() }),
      req.query,
    );
    return cases.list(q);
  });
  app.get('/api/test-cases/:id', async (req) => {
    const id = parse(IdParam, req.params).id;
    return { ...cases.get(id), history: cases.history(id) };
  });
  app.patch('/api/test-cases/:id', async (req) => cases.edit(parse(IdParam, req.params).id, parse(TestCaseEditInput, req.body), actorOf(req, true)));
  app.post('/api/test-cases/:id/approve', async (req) => cases.approve(parse(IdParam, req.params).id, actorOf(req, true), parse(ReviewActionInput, req.body).comment));
  app.post('/api/test-cases/:id/reject', async (req) => cases.reject(parse(IdParam, req.params).id, actorOf(req, true), parse(ReviewActionInput, req.body).comment));
  app.post('/api/test-cases/:id/reopen', async (req) => cases.reopen(parse(IdParam, req.params).id, actorOf(req, true), parse(ReviewActionInput, req.body).comment));
  app.delete('/api/test-cases/:id', async (req) => cases.remove(parse(IdParam, req.params).id, actorOf(req, true)));
  app.post('/api/test-cases/approve', async (req) => {
    const b = parse(BulkApproveInput, req.body);
    return cases.approveMany(b.testCaseIds, actorOf(req, true), b.comment);
  });
  app.post('/api/test-cases/publish', async (req) => {
    const b = parse(PublishTestCasesInput, req.body);
    return cases.publish(b, actorOf(req, true));
  });

  // ------------------------------------------------------------ automation
  app.get('/api/automation/framework', async () => {
    const status = ctx.framework.status();
    let catalog = null;
    if (status.exists) {
      try {
        const c = ctx.framework.catalog();
        catalog = {
          moduleSystem: c.moduleSystem,
          playwrightVersion: c.playwrightVersion,
          pageObjects: c.pageObjects.length,
          utilities: c.utilities.length,
          specs: c.specs.length,
          tests: c.specs.reduce((n, s) => n + s.tests.length, 0),
          caseTypeProfiles: c.caseTypeProfiles,
          modules: c.modules,
          generatedSpecs: ctx.framework.listGeneratedSpecs(),
        };
      } catch (err) {
        catalog = { error: (err as Error).message };
      }
    }
    return { status, catalog };
  });
  app.get('/api/automation/accepted-fixes', async (req) => automation.acceptedFixStatus(Number((req.query as any).storyId) || undefined));
  app.get('/api/automation/scripts', async (req) => automation.list(Number((req.query as any).storyId) || undefined));
  app.get('/api/automation/scripts/:id', async (req) => {
    const row = automation.get(parse(IdParam, req.params).id);
    return { ...(await import('./services/mappers.js')).toScriptDto(row), notes: row.generationNotes };
  });
  app.post('/api/automation/generate', async (req) => {
    const b = parse(GenerateScriptsInput, req.body);
    const actor = actorOf(req, true);
    const progress = generationProgress.reporter(b.progressKey, 6);
    try {
      const r = await automation.generate(b.testCaseIds, actor, { useExecutionFeedback: b.useExecutionFeedback, progress: progress.step });
      progress.finish();
      return r;
    } catch (e) {
      progress.finish(e instanceof Error ? e.message : 'Generation failed');
      throw e;
    }
  });
  app.get('/api/automation/generate/progress/:key', async (req) => {
    const { key } = parse(z.object({ key: z.string().regex(/^[A-Za-z0-9-]{8,64}$/) }), req.params);
    return { progress: generationProgress.get(key) };
  });
  app.post('/api/automation/scripts/:id/validate', async (req) => automation.revalidate(parse(IdParam, req.params).id, actorOf(req, false)));
  app.post('/api/automation/scripts/:id/promote', async (req) => automation.promote(parse(IdParam, req.params).id, actorOf(req, true), parse(ScriptDecisionInput, req.body).comment));
  app.post('/api/automation/scripts/:id/revise', async (req) => {
    const b = parse(z.object({ code: z.string().min(1).max(500_000), comment: z.string().max(2000).optional(), confirm: z.literal(true) }), req.body);
    return automation.revise(parse(IdParam, req.params).id, b.code, actorOf(req, true), b.comment);
  });
  app.post('/api/automation/scripts/:id/reject', async (req) => automation.reject(parse(IdParam, req.params).id, actorOf(req, true), parse(ReviewActionInput, req.body).comment));
  app.post('/api/automation/scripts/:id/associate', async (req) => {
    parse(ScriptDecisionInput, req.body);
    return automation.associate(parse(IdParam, req.params).id, actorOf(req, true));
  });
  app.get('/api/automation/registry', async (req) => automation.registry(Number((req.query as any).storyId) || undefined));

  // ------------------------------------------------------------ executions
  app.get('/api/executions', async (req) => executions.list(Number((req.query as any).storyId) || undefined));
  app.post('/api/executions', async (req) => executions.create(parse(ExecutionCreateInput, req.body), actorOf(req, true)));
  app.get('/api/executions/:id', async (req) => executions.get(parse(IdParam, req.params).id));
  app.post('/api/executions/:id/approve', async (req) => {
    const b = parse(ExecutionApproveInput, req.body);
    return executions.approve(parse(IdParam, req.params).id, actorOf(req, true), b.comment);
  });
  app.post('/api/executions/bulk', async (req) => executions.bulk(parse(ExecutionBulkInput, req.body), actorOf(req, true)));
  app.post('/api/executions/:id/cancel', async (req) => executions.cancel(parse(IdParam, req.params).id, actorOf(req, true)));
  app.post('/api/executions/:id/publish', async (req) => {
    parse(z.object({ confirm: z.literal(true) }), req.body);
    return executions.publishResults(parse(IdParam, req.params).id, actorOf(req, true));
  });
  app.get('/api/attachments/:id', async (req, reply) => {
    const { row, size } = executions.attachment(parse(IdParam, req.params).id);
    const key = row.relPath;
    const ext = path.extname(key).toLowerCase();
    const type =
      row.contentType ??
      ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webm': 'video/webm', '.zip': 'application/zip', '.md': 'text/markdown; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json' } as Record<string, string>)[ext] ??
      'application/octet-stream';
    const download = (req.query as any)?.download === '1';
    const inline = !download && (type.startsWith('image/') || type.startsWith('video/') || type.startsWith('text/') || type === 'application/json');
    reply.header('Content-Type', type);
    reply.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${path.basename(key).replace(/[^\w.-]/g, '_')}"`);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Cache-Control', 'private, max-age=3600');
    // Byte ranges let the browser's video player seek without downloading the whole recording.
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range && size > 0) {
      let start = range[1] ? Number(range[1]) : size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : size - 1;
      if (!range[1] && !range[2]) {
        start = 0;
        end = size - 1;
      }
      if (start < 0 || start >= size || end < start) {
        reply.header('Content-Range', `bytes */${size}`);
        return reply.code(416).send();
      }
      end = Math.min(end, size - 1);
      reply.code(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${size}`);
      reply.header('Content-Length', String(end - start + 1));
      return reply.send(ctx.evidence.read(key, { start, end }));
    }
    reply.header('Content-Length', String(size));
    return reply.send(ctx.evidence.read(key));
  });

  // ------------------------------------------------------------ executed tests: list, details, evidence policy
  app.get('/api/results', async (req) => {
    const q = parse(
      z.object({
        storyId: z.coerce.number().int().optional(),
        testCaseId: z.coerce.number().int().optional(),
        executionId: z.coerce.number().int().optional(),
        module: z.string().max(100).optional(),
        caseType: z.string().max(40).optional(),
        environment: z.string().max(20).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        category: z.string().max(60).optional(),
        status: z.string().max(20).optional(),
        flaky: z.enum(['true', 'false']).optional(),
        awaiting: z.enum(['true', 'false']).optional(),
      }),
      req.query,
    );
    return results.list({ ...q, flaky: q.flaky === undefined ? undefined : q.flaky === 'true', awaiting: q.awaiting === 'true' });
  });
  app.get('/api/results/:id', async (req) => {
    const id = parse(IdParam, req.params).id;
    return { ...results.detail(id), record: history.forResult(id) };
  });
  // ------------------------------------------------------------ execution history: runs, latest, all executions
  app.get('/api/history/latest', async (req) => history.latest(historyFilters(req.query)));
  app.get('/api/history/executions', async (req) => history.executions(historyFilters(req.query)));
  app.get('/api/history/stats', async (req) => history.stats(historyFilters(req.query)));
  app.get('/api/runs', async (req) => history.runs(historyFilters(req.query)));
  app.get('/api/runs/:id', async (req) => history.run(parse(IdParam, req.params).id));
  /** Records a Manual or CI/CD run (results only; the platform executes nothing). CI uses APP_API_TOKEN. */
  app.post('/api/runs/record', async (req) => history.record(parse(RunRecordInput, req.body), actorOf(req, true)));
  app.get('/api/history/tests', async (req) => history.tests(parse(z.object({ search: z.string().max(200).optional() }), req.query).search));
  app.get('/api/history/tests/:id', async (req) => history.testHistory(parse(IdParam, req.params).id));
  app.get('/api/history/test-case/:id', async (req) => history.testHistory(history.resolveTestRef({ testCaseId: parse(IdParam, req.params).id })));
  app.post('/api/history/tests/:id/merge', async (req) => {
    const b = parse(TestMergeInput, req.body);
    return history.merge(parse(IdParam, req.params).id, b.intoId, b.reason, actorOf(req, true));
  });
  app.get('/api/history/permissions', async (req) => {
    const actor = actorOf(req, false);
    return { actor, canManage: actor !== 'anonymous' && history.canManage(actor), qaLeadsConfigured: ctx.config.history.qaLeads.length > 0 };
  });
  app.get('/api/history/exclusions', async () => history.listExclusions());
  app.get('/api/results/:id/exclusions', async (req) => history.exclusionHistory(parse(IdParam, req.params).id));
  app.post('/api/results/:id/exclude', async (req) => {
    const b = parse(ExclusionInput, req.body);
    return history.exclude(parse(IdParam, req.params).id, b.reason, actorOf(req, true));
  });
  app.post('/api/results/:id/restore', async (req) => {
    const b = parse(ExclusionInput, req.body);
    return history.restore(parse(IdParam, req.params).id, b.reason, actorOf(req, true));
  });

  app.get('/api/evidence/policy', async () => retention.policy());
  app.post('/api/evidence/cleanup', async (req) => {
    const b = parse(z.object({ dryRun: z.boolean().default(true) }), req.body);
    const actor = actorOf(req, !b.dryRun);
    const out = retention.run({ dryRun: b.dryRun });
    if (!b.dryRun) ctx.audit.record(actor, 'evidence.cleanup', 'attachments', null, { removed: out.removed, bytes: out.bytes });
    return out;
  });

  // ------------------------------------------------------------ failure analysis & bugs
  // AI analysis review queue: default Pending, priority first; combinable filters.
  app.get('/api/failures', async (req) => failures.list(parse(AnalysisFilters, req.query)));
  app.get('/api/failures/counts', async (req) => failures.counts(parse(AnalysisFilters, req.query)));
  app.post('/api/failures/bulk-review', async (req) => failures.bulkReview(parse(BulkReviewInput, req.body), actorOf(req, true)));
  app.get('/api/failures/:id/reviews', async (req) => failures.reviewHistory(parse(IdParam, req.params).id));
  app.post('/api/failures/:id/reopen', async (req) => failures.reopen(parse(IdParam, req.params).id, parse(ReopenInput, req.body).reason, actorOf(req, true)));
  app.post('/api/results/:id/analyze', async (req) => failures.analyzeResult(parse(IdParam, req.params).id, actorOf(req, false)));
  app.post('/api/failures/:id/review', async (req) => {
    const b = parse(FailureReviewInput, req.body);
    return failures.review(parse(IdParam, req.params).id, b.decision, actorOf(req, true), b.comment, b.expectedVersion);
  });
  app.get('/api/bugs', async () => failures.listBugs());
  app.patch('/api/bugs/:id', async (req) => failures.editBug(parse(IdParam, req.params).id, parse(BugEditInput, req.body), actorOf(req, true)));
  app.post('/api/bugs/:id/approve', async (req) => failures.approveBug(parse(IdParam, req.params).id, actorOf(req, true)));
  app.post('/api/bugs/:id/reject', async (req) => failures.rejectBug(parse(IdParam, req.params).id, actorOf(req, true), parse(ReviewActionInput, req.body).comment));
  app.post('/api/bugs/:id/publish', async (req) => {
    const b = parse(BugPublishInput, req.body);
    return failures.publishBug(parse(IdParam, req.params).id, actorOf(req, true), b.attachmentIds);
  });
  app.get('/api/azure/bug-fields', async () => failures.bugFieldOptions());
  app.get('/api/results/:id/bug', async (req) => failures.bugProposal(parse(IdParam, req.params).id, Number((req.query as any).failedStep) || undefined));
  app.post('/api/results/:id/bug', async (req) => failures.saveBugFromResult(parse(IdParam, req.params).id, parse(BugFromResultInput, req.body), actorOf(req, true)));

  // ------------------------------------------------------------ AI QA Assistant
  const assistant = services.assistant;
  app.get('/api/assistant/tools', async () => assistant.tools());
  app.get('/api/assistant/conversations', async () => assistant.list());
  app.post('/api/assistant/conversations', async (req) => assistant.create(actorOf(req, true), parse(ConversationInput, req.body ?? {}).title));
  app.get('/api/assistant/conversations/:id', async (req) => assistant.get(parse(IdParam, req.params).id));
  app.patch('/api/assistant/conversations/:id', async (req) => assistant.rename(parse(IdParam, req.params).id, parse(ConversationInput.required(), req.body).title, actorOf(req, true)));
  app.delete('/api/assistant/conversations/:id', async (req) => assistant.remove(parse(IdParam, req.params).id, actorOf(req, true)));
  app.post('/api/assistant/conversations/:id/messages', async (req, reply) => {
    const r = assistant.send(parse(IdParam, req.params).id, parse(AssistantMessageInput, req.body).text, actorOf(req, true));
    return reply.code(202).send(r);
  });
  app.post('/api/assistant/actions/:id/confirm', async (req) => {
    const b = parse(ActionConfirmInput, req.body);
    return assistant.confirm(parse(IdParam, req.params).id, actorOf(req, true), b.input);
  });
  app.post('/api/assistant/actions/:id/reject', async (req) => assistant.reject(parse(IdParam, req.params).id, actorOf(req, true), parse(ActionRejectInput, req.body ?? {}).reason));

  // ------------------------------------------------------------ reports
  app.get('/api/reports', async () => ({ files: reports.listReports(), stories: reports.storiesWithActivity() }));
  app.get('/api/reports/story/:id', async (req, reply) => {
    const id = parse(IdParam, req.params).id;
    const format = (req.query as any).format;
    const r = reports.storyReport(id);
    if (format === 'md') return reply.type('text/markdown; charset=utf-8').send(reports.toMarkdown(r));
    if (format === 'html') return reply.type('text/html; charset=utf-8').send(reports.toHtml(r));
    return r;
  });
  app.post('/api/reports/story/:id', async (req) => reports.saveStoryReport(parse(IdParam, req.params).id, actorOf(req, false)));
  app.get('/api/reports/files/:name', async (req, reply) => {
    const name = (req.params as any).name as string;
    let file: string;
    try {
      file = reports.reportFile(name);
    } catch {
      throw badRequest('Invalid report name');
    }
    if (!fs.existsSync(file)) throw new AppError('Report not found', 404, 'NOT_FOUND');
    const type = name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'application/json';
    return reply.type(type).header('Content-Disposition', `${name.endsWith('.html') ? 'inline' : 'attachment'}; filename="${name}"`).send(fs.readFileSync(file));
  });

  // ------------------------------------------------------------ Playwright Trace Viewer (self-hosted)
  // Served from the regression pack's own Playwright installation, so it always matches the version that wrote the
  // traces. The viewer runs in the browser and loads the trace from /api/attachments/<id>; nothing is uploaded.
  const traceViewerDir = ctx.config.regression.projectPath ? path.join(ctx.config.regression.projectPath, 'node_modules', 'playwright-core', 'lib', 'vite', 'traceViewer') : null;
  if (traceViewerDir && fs.existsSync(path.join(traceViewerDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: traceViewerDir, prefix: '/trace-viewer/', decorateReply: false });
  }
  app.get('/api/trace-viewer', async () => ({ available: Boolean(traceViewerDir && fs.existsSync(path.join(traceViewerDir, 'index.html'))), path: '/trace-viewer/index.html' }));

  // ------------------------------------------------------------ web UI (production build)
  const webDist = path.join(PLATFORM_ROOT, 'apps', 'web', 'dist');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/' });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'NOT_FOUND', message: 'Unknown API route' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}

export type { AppConfig, Secrets };
