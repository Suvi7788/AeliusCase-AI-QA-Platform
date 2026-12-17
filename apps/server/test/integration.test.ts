/**
 * INTEGRATION TESTS — MOCKED. Azure DevOps is the in-memory fake (helpers/fake-ado.ts), the AI provider is the
 * rule-based MockProvider (or a mocked HTTP layer for the Anthropic provider), and the regression framework is a
 * throw-away fake with a stand-in Playwright CLI. Passing tests here do NOT prove live connectivity to Azure
 * DevOps, the Anthropic API or the real UAT environment.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { createContext } from '../src/bootstrap.js';
import { schema } from '../src/db/client.js';
import { buildApp, createServices, type Services } from '../src/app.js';
import { AzureDevOpsClient, AzureDevOpsError } from '../src/azure-devops/client.js';
import { AzureDevOpsService } from '../src/azure-devops/service.js';
import { AnthropicProvider } from '../src/ai/anthropic-provider.js';
import { AiProviderError } from '../src/ai/provider.js';
import { FakeAzureDevOps, ORG, PAT, PROJECT } from './helpers/fake-ado.js';
import { createFakeFramework } from './helpers/fake-framework.js';

const USER = { 'x-qa-user': 'Jane QA', 'content-type': 'application/json' };

describe('Azure DevOps service (mocked REST)', () => {
  const fake = new FakeAzureDevOps();
  const client = new AzureDevOpsClient({ orgUrl: ORG, project: PROJECT, pat: PAT, apiVersion: '7.1', fetchImpl: fake.fetch, maxRetries: 0 });

  it('checks the connection read-only', async () => {
    const svc = new AzureDevOpsService(client, { writeEnabled: false, areaPath: null, iterationPath: null });
    const c = await svc.checkConnection();
    expect(c).toMatchObject({ project: PROJECT, authenticatedUser: 'Automation QA', canReadWorkItems: true });
    expect(fake.writes()).toEqual([]);
  });

  it('retrieves a user story with relationships, linked bugs and test cases', async () => {
    const svc = new AzureDevOpsService(client, { writeEnabled: false, areaPath: null, iterationPath: null });
    const s = await svc.getUserStory(12345);
    expect(s.title).toBe('Add character counter to case note description');
    expect(s.description).toContain('case note');
    expect(s.acceptanceCriteria.split('\n')).toHaveLength(3);
    expect(s.assignedTo).toBe('Jane QA');
    expect(s.tags).toEqual(['Notes', 'UI']);
    expect(s.parent).toMatchObject({ id: 100, type: 'Feature' });
    expect(s.bugs.map((b) => b.id)).toEqual([200]);
    expect(s.testCases.map((t) => t.id)).toEqual([300]);
    const existing = await svc.getExistingTestCases(s, { searchKeywords: ['note'] });
    expect(existing[0]).toMatchObject({ id: 300, source: 'linked' });
    expect(existing[0]!.steps[1]).toEqual({ action: 'Add a note with a description and save', expected: 'The note is listed' });
  });

  it('refuses writes while read-only, and never leaks the PAT in errors', async () => {
    const svc = new AzureDevOpsService(client, { writeEnabled: false, areaPath: null, iterationPath: null });
    await expect(svc.createBug({ title: 'x', reproSteps: [], expectedResult: '', actualResult: '', severity: '3 - Medium', priority: 2, environment: 'uat', storyId: null, testCaseAdoId: null, attachmentUrls: [] })).rejects.toMatchObject({ code: 'WRITE_DISABLED' });
    const bad = new AzureDevOpsClient({ orgUrl: ORG, project: PROJECT, pat: PAT, apiVersion: '7.1', fetchImpl: async () => new Response(JSON.stringify({ message: `bad token ${PAT}` }), { status: 401, headers: { 'content-type': 'application/json' } }), maxRetries: 0 });
    const err = await new AzureDevOpsService(bad, { writeEnabled: false, areaPath: null, iterationPath: null }).getWorkItem(1).catch((e) => e);
    expect(err).toBeInstanceOf(AzureDevOpsError);
    expect(err.code).toBe('UNAUTHORIZED');
    const { registerSecret } = await import('../src/security/redact.js');
    registerSecret(PAT);
    const err2 = await new AzureDevOpsService(bad, { writeEnabled: false, areaPath: null, iterationPath: null }).getWorkItem(1).catch((e) => e);
    expect(err2.message).not.toContain(PAT);
  });

  it('treats a sign-in redirect as an authentication failure', async () => {
    const c = new AzureDevOpsClient({ orgUrl: ORG, project: PROJECT, pat: PAT, apiVersion: '7.1', fetchImpl: async () => new Response('', { status: 203 }), maxRetries: 0 });
    await expect(c.request('_apis/x')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('Anthropic provider request shape (mocked HTTP)', () => {
  it('sends structured-output, adaptive thinking and refusal fallback, and validates the answer', async () => {
    let sent: any = null;
    let headers: Headers | null = null;
    const fetchMock = (async (url: any, init: any) => {
      sent = JSON.parse(init.body);
      headers = new Headers(init.headers);
      return new Response(
        JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ answer: 'ok', n: 2 }) }], usage: { input_tokens: 10, output_tokens: 5 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    const p = new AnthropicProvider('sk-ant-test-key-000000', 'claude-opus-5-5', { effort: 'high', refusalFallback: 'default', timeoutMs: 10_000, fetch: fetchMock });
    const res = await p.generate({ agent: 't', system: 'sys', user: 'hello', schema: z.object({ answer: z.string(), n: z.number() }), fallback: () => ({ answer: '', n: 0 }) });
    expect(res.output).toEqual({ answer: 'ok', n: 2 });
    expect(res.isMock).toBe(false);
    expect(sent.model).toBe('claude-opus-5-5');
    expect(sent.thinking).toEqual({ type: 'adaptive' });
    expect(sent.output_config.effort).toBe('high');
    expect(sent.output_config.format.type).toBe('json_schema');
    expect(sent.fallbacks).toBe('default');
    expect(headers!.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(sent.system[0].cache_control).toEqual({ type: 'ephemeral' });
  });

  it('reports a refusal instead of an empty result', async () => {
    const fetchMock = (async () =>
      new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' }, content: [], usage: { input_tokens: 1, output_tokens: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const p = new AnthropicProvider('sk-ant-test-key-000000', 'claude-opus-5-5', { effort: 'high', refusalFallback: 'off', timeoutMs: 10_000, fetch: fetchMock });
    const err = await p.generate({ agent: 't', system: 's', user: 'u', schema: z.object({ a: z.string() }), fallback: () => ({ a: '' }) }).catch((e) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.code).toBe('REFUSAL');
  });
});

describe('end-to-end workflow through the REST API (mocked ADO, mock AI, fake framework)', () => {
  const fake = new FakeAzureDevOps();
  const fw = createFakeFramework();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqa-data-'));
  let app: FastifyInstance;
  let services: Services;
  let ctx: ReturnType<typeof createContext>;
  const env = {
    NODE_ENV: 'test',
    DATA_DIR: dataDir,
    AZURE_DEVOPS_ORG_URL: ORG,
    AZURE_DEVOPS_PROJECT: PROJECT,
    AZURE_DEVOPS_PAT: PAT,
    AZURE_DEVOPS_WRITE_ENABLED: 'true',
    AI_PROVIDER: 'mock',
    REGRESSION_PROJECT_PATH: fw.root,
    REGRESSION_ALLOW_PROMOTION: 'true',
    UAT_ALLOWED_HOSTS: 'uat.aeliuscase.example',
  };

  beforeAll(async () => {
    ctx = createContext({ env, dbFile: ':memory:', fetchImpl: fake.fetch });
    services = createServices(ctx);
    app = await buildApp(ctx, services);
  });
  afterAll(async () => {
    await app.close();
    ctx.close();
  });

  const api = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = USER) => {
    const r = await app.inject({ method, url, headers, payload: payload === undefined ? undefined : JSON.stringify(payload) });
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };

  let caseIds: number[] = [];
  let scriptId = 0;
  let executionId = 0;

  it('rejects invalid identifiers and requires a reviewer name for approvals', async () => {
    expect((await api('POST', '/api/stories/retrieve', { storyId: 'TASK-1' })).status).toBe(400);
    expect((await api('POST', '/api/stories/retrieve', { storyId: '999999' })).status).toBe(404);
    expect((await api('POST', '/api/test-cases/1/approve', {}, { 'content-type': 'application/json' })).body.message).toMatch(/reviewer name/);
  });

  it('1. retrieves the story from Azure DevOps (read-only)', async () => {
    const writesBefore = fake.writes().length;
    const r = await api('POST', '/api/stories/retrieve', { storyId: 'US12345' });
    expect(r.status).toBe(200);
    expect(r.body.story.id).toBe(12345);
    expect(r.body.existingTestCases.map((t: any) => t.id)).toEqual([300]);
    expect(fake.writes().length).toBe(writesBefore);
  });

  it('2-3. analyses the story and generates test cases with duplicate detection', async () => {
    const a = await api('POST', '/api/stories/12345/analyze');
    expect(a.status).toBe(200);
    expect(a.body.analysis.isMock).toBe(true);
    expect(a.body.analysis.data.acceptanceCriteria).toHaveLength(3);
    const g = await api('POST', '/api/stories/12345/generate', {});
    expect(g.status).toBe(200);
    expect(g.body.testCases.length).toBeGreaterThan(0);
    expect(g.body.testCases.every((t: any) => t.reviewStatus === 'draft')).toBe(true);
    expect(g.body.coverage.rows).toHaveLength(3);
    caseIds = g.body.testCases.filter((t: any) => t.duplicateStatus !== 'duplicate').slice(0, 2).map((t: any) => t.id);
    // a second analysis is kept as a new version
    const a2 = await api('POST', '/api/stories/12345/analyze');
    expect(a2.body.analysisVersions.map((v: any) => v.version)).toEqual([2, 1]);
  });

  it('4. blocks unapproved cases from publishing, automation and execution', async () => {
    expect((await api('POST', '/api/test-cases/publish', { testCaseIds: caseIds, confirm: true })).status).toBe(400);
    expect((await api('POST', '/api/automation/generate', { testCaseIds: caseIds })).status).toBe(400);
    expect((await api('POST', '/api/executions', { storyId: 12345, environment: 'uat', scope: 'story', testCaseIds: caseIds })).status).toBe(400);
  });

  it('5. QA edits and approves; editing an approved case returns it to draft', async () => {
    const e = await api('PATCH', `/api/test-cases/${caseIds[0]}`, { title: 'Character counter is shown under the note description field' });
    expect(e.body.title).toMatch(/Character counter/);
    const ok = await api('POST', '/api/test-cases/approve', { testCaseIds: caseIds });
    expect(ok.body.every((x: any) => x.ok)).toBe(true);
    const e2 = await api('PATCH', `/api/test-cases/${caseIds[0]}`, { priority: 1 });
    expect(e2.body.reviewStatus).toBe('draft');
    await api('POST', `/api/test-cases/${caseIds[0]}/approve`, { comment: 'Priority raised' });
    const hist = await api('GET', `/api/test-cases/${caseIds[0]}`);
    expect(hist.body.history.map((h: any) => h.action)).toEqual(['approve', 'edit', 'approve', 'edit']);
    expect(hist.body.history[0].actor).toBe('Jane QA');
  });

  it('6. publishes approved cases to an Azure DevOps test plan and suite, without duplicates', async () => {
    const r = await api('POST', '/api/test-cases/publish', { testCaseIds: caseIds, confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.planCreated).toBe(true);
    expect(r.body.suiteCreated).toBe(true);
    expect(r.body.testCases.every((t: any) => t.action === 'created')).toBe(true);
    const suite = fake.suites.find((s) => s.id === r.body.suiteId)!;
    expect(suite.suiteType).toBe('requirementTestSuite');
    expect(suite.requirementId).toBe(12345);
    expect(suite.testCases.sort()).toEqual(r.body.testCases.map((t: any) => t.adoTestCaseId).sort());
    const created = fake.workItems.get(r.body.testCases[0].adoTestCaseId)!;
    expect(created.fields['System.WorkItemType']).toBe('Test Case');
    expect(created.fields['Microsoft.VSTS.TCM.Steps']).toContain('<steps');
    expect(created.relations).toEqual([expect.objectContaining({ rel: 'Microsoft.VSTS.Common.TestedBy-Reverse' })]);
    // Publishing again creates nothing new.
    const before = fake.workItems.size;
    const again = await api('POST', '/api/test-cases/publish', { testCaseIds: caseIds, confirm: true });
    expect(again.body.planCreated).toBe(false);
    expect(again.body.testCases.every((t: any) => t.action === 'already-published')).toBe(true);
    expect(fake.workItems.size).toBe(before);
  });

  it('7. generates, stages and validates a Playwright script for approved cases', async () => {
    const r = await api('POST', '/api/automation/generate', { testCaseIds: caseIds });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('validated');
    expect(r.body.isMock).toBe(true);
    expect(r.body.targetPath).toBe('tests/regression/generated/US12345/us12345-regression.spec.js');
    expect(fs.existsSync(path.join(dataDir, 'staging', r.body.stagedPath))).toBe(true);
    expect(fs.existsSync(path.join(fw.root, r.body.targetPath))).toBe(false); // nothing written to the framework yet
    scriptId = r.body.id;
  });

  it('8. promotes the script only on approval, lists it with Playwright and records the mapping', async () => {
    expect((await api('POST', `/api/automation/scripts/${scriptId}/promote`, {})).status).toBe(400); // confirm required
    const r = await api('POST', `/api/automation/scripts/${scriptId}/promote`, { confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.listOk).toBe(true);
    expect(fs.existsSync(path.join(fw.root, 'tests/regression/generated/US12345/us12345-regression.spec.js'))).toBe(true);
    const reg = await api('GET', '/api/automation/registry?storyId=12345');
    expect(reg.body).toHaveLength(2);
    expect(reg.body[0].playwrightTest).toContain(`[AQA-${reg.body[0].testCaseId}]`);
    expect(reg.body[0].automationStatus).toBe('Automated');
    expect(reg.body[0].adoTestCaseId).toBeGreaterThan(0);
  });

  it('8b. QA can revise a script: new validated version, header kept once, promotion still required', async () => {
    const base = (await api('GET', `/api/automation/scripts/${scriptId}`)).body;
    const code = base.code.replace("await page.goto('/dashboard');", "await page.goto('/dashboard'); // QA fix");
    expect((await api('POST', `/api/automation/scripts/${scriptId}/revise`, { code })).status).toBe(400); // confirm required
    const r = await api('POST', `/api/automation/scripts/${scriptId}/revise`, { code, comment: 'test edit', confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.id).not.toBe(scriptId);
    expect(r.body.status).toBe('validated');
    expect(r.body.provider).toBe('qa-revision');
    expect(r.body.code.split('@generated-by').length - 1).toBe(1);
    expect(r.body.code.split('// User Story:').length - 1).toBe(1);
    expect(r.body.code).toContain('// QA fix');
    expect(r.body.code).toMatch(/Generator: QA revision of script #\d+ by Jane QA/);
    // the promoted version is untouched until the revision is promoted
    expect((await api('GET', `/api/automation/scripts/${scriptId}`)).body.status).toBe('promoted');
    expect((await api('POST', `/api/automation/scripts/${scriptId}/revise`, { code: base.code, confirm: true })).status).toBe(400); // identical
  });

  it('9. associates the automation with the Azure test cases (separately from results)', async () => {
    const r = await api('POST', `/api/automation/scripts/${scriptId}/associate`, { confirm: true });
    expect(r.body.every((x: any) => x.associated)).toBe(true);
    const tc = fake.workItems.get(r.body[0].adoTestCaseId)!;
    expect(tc.fields['Microsoft.VSTS.TCM.AutomatedTestType']).toBe('Playwright');
    expect(tc.fields['Microsoft.VSTS.TCM.AutomatedTestStorage']).toBe('tests/regression/generated/US12345/us12345-regression.spec.js');
    expect(tc.fields['Microsoft.VSTS.TCM.AutomatedTestId']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('10. refuses production and non-allow-listed environments', async () => {
    expect((await api('POST', '/api/executions', { environment: 'prod', scope: 'regression', grep: '@smoke' })).status).toBe(403);
    expect((await api('POST', '/api/executions', { environment: 'qa', scope: 'regression', grep: '@smoke' })).status).toBe(403);
  });

  it('11. executes only after approval, collects results and evidence, and analyses the failure', async () => {
    const c = await api('POST', '/api/executions', { storyId: 12345, environment: 'uat', scope: 'story', testCaseIds: caseIds });
    expect(c.status).toBe(200);
    expect(c.body.state).toBe('pending_approval');
    executionId = c.body.id;
    expect(fs.existsSync(path.join(fw.root, 'fake-cli-calls.jsonl')) ? fs.readFileSync(path.join(fw.root, 'fake-cli-calls.jsonl'), 'utf8') : '').not.toContain('"--reporter=list,junit,json,html"');
    const a = await api('POST', `/api/executions/${executionId}/approve`, { confirm: true });
    expect(a.body.state).toMatch(/queued|running/);
    await services.executions.idle(30_000);
    await new Promise((r) => setTimeout(r, 200)); // finished hook (failure analysis)
    const e = await api('GET', `/api/executions/${executionId}`);
    expect(e.body.state).toBe('completed');
    expect(e.body.summary).toMatchObject({ total: 2, passed: 1, failed: 1 });
    expect(e.body.logTail).not.toContain('SuperSecret!Pass123'); // framework credentials are redacted
    const failed = e.body.results.find((r: any) => r.status === 'Failed');
    expect(failed.attachments.map((a: any) => a.kind).sort()).toEqual(expect.arrayContaining(['log', 'page-snapshot', 'screenshot', 'screenshot', 'trace', 'video']));
    expect(failed.analysis).not.toBeNull();
    expect(failed.analysis.isMock).toBe(true);
    expect(failed.analysis.category).toBe('Locator Failure');
    // The child process got ENV=uat, per-run output paths and none of the platform's secrets.
    const calls = fs.readFileSync(path.join(fw.root, 'fake-cli-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const run = calls.find((x) => !x.args.includes('--list'))!;
    expect(run.env).toEqual({ ENV: 'uat', CI: null, hasPat: false, hasAnthropic: false });
    expect(run.args).toContain('--reporter=list,junit,json,html');
    expect(run.args).not.toContain('--headed');
    expect(run.args.join(' ')).toMatch(/--grep \\\[AQA-\(\?:\d+\|\d+\)\\\]/);
    const shot = await app.inject({ method: 'GET', url: `/api/attachments/${failed.attachments.find((a: any) => a.kind === 'screenshot' && a.name.startsWith('Failure')).id}` });
    expect(shot.statusCode).toBe(200);
    expect(shot.headers['content-type']).toBe('image/png');
  });

  it('11b. passes --headed to Playwright when requested', async () => {
    const c = await api('POST', '/api/executions', { storyId: 12345, environment: 'uat', scope: 'story', testCaseIds: [caseIds[0]], headed: true });
    expect(c.body.headed).toBe(true);
    await api('POST', `/api/executions/${c.body.id}/approve`, { confirm: true });
    await services.executions.idle(30_000);
    const calls = fs.readFileSync(path.join(fw.root, 'fake-cli-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => !x.args.includes('--list'));
    expect(calls[calls.length - 1].args).toContain('--headed');
  });

  it('11d. approves and cancels requested executions in bulk; each is checked on its own and failures are reported', async () => {
    const req = async () => (await api('POST', '/api/executions', { storyId: 12345, environment: 'uat', scope: 'story', testCaseIds: [caseIds[0]] })).body.id as number;
    const [r1, r2, r3, r4, r5] = [await req(), await req(), await req(), await req(), await req()];
    await api('POST', `/api/executions/${r1}/approve`, { confirm: true }); // r1 is no longer awaiting approval
    expect((await api('POST', '/api/executions/bulk', { action: 'approve', ids: [r2, r3] })).status).toBe(400); // confirmation required

    const a = await api('POST', '/api/executions/bulk', { confirm: true, action: 'approve', ids: [r3, r1, r2, r2] });
    expect(a.status).toBe(200);
    expect(a.body.requested).toBe(3); // duplicates collapsed
    expect(a.body.succeeded).toEqual([r2, r3]);
    expect(a.body.failed).toEqual([{ id: r1, error: expect.stringMatching(/not awaiting approval/) }]);

    const c = await api('POST', '/api/executions/bulk', { confirm: true, action: 'cancel', ids: [r4, r5, 999999] });
    expect(c.body.succeeded).toEqual([r4, r5]);
    expect(c.body.failed.map((f: any) => f.id)).toEqual([999999]);

    await services.executions.idle(60_000);
    const state = async (id: number) => (await api('GET', `/api/executions/${id}`)).body;
    for (const id of [r1, r2, r3]) expect((await state(id)).state).toBe('completed');
    for (const id of [r4, r5]) expect((await state(id)).state).toBe('cancelled');
    expect((await state(r2)).approvedBy).toBeTruthy();
    // a second bulk approval changes nothing
    const again = await api('POST', '/api/executions/bulk', { confirm: true, action: 'approve', ids: [r2, r3] });
    expect(again.body.succeeded).toEqual([]);
    expect(again.body.failed).toHaveLength(2);
  });

  it('11c. regenerates a script from the failed UAT run (feedback)', async () => {
    const failedCase = (await api('GET', `/api/executions/${executionId}`)).body.results.find((r: any) => r.status === 'Failed').testCaseId;
    const r = await api('POST', '/api/automation/generate', { testCaseIds: [failedCase], useExecutionFeedback: true });
    expect(r.status).toBe(200);
    const log = (await api('GET', '/api/ai-activity')).body.find((l: any) => l.agent === 'playwright-generator');
    expect(log.inputSummary).toMatch(/UAT feedback: 1 failure\(s\), page snapshot not included/);
    const none = await api('POST', '/api/automation/generate', { testCaseIds: [caseIds.find((id) => id !== failedCase)], useExecutionFeedback: true });
    expect(none.status).toBe(400);
  });

  it('12. publishes execution results to an Azure DevOps test run', async () => {
    const r = await api('POST', `/api/executions/${executionId}/publish`, { confirm: true });
    expect(r.status).toBe(200);
    const run = fake.runs.find((x) => x.id === r.body.runId)!;
    expect(run.state).toBe('Completed');
    expect(run.results.map((x: any) => x.outcome).sort()).toEqual(['Failed', 'Passed']);
    expect(run.attachments).toHaveLength(2); // full-page failure screenshot + viewport frame from the trace
    expect((await api('POST', `/api/executions/${executionId}/publish`, { confirm: true })).status).toBe(409);
  });

  it('13. bug creation needs confirmation, approval and an explicit publish', async () => {
    const list = await api('GET', '/api/failures');
    const fa = list.body[0];
    expect(fa.reviewStatus).toBe('pending');
    expect((await api('GET', '/api/bugs')).body).toHaveLength(0); // nothing created automatically
    const rev = await api('POST', `/api/failures/${fa.id}/review`, { decision: 'confirm_defect', comment: 'Reproduced manually' });
    expect(rev.body.bugId).toBeGreaterThan(0);
    const bugId = rev.body.bugId;
    expect((await api('POST', `/api/bugs/${bugId}/publish`, { confirm: true })).status).toBe(400); // not approved yet
    await api('POST', `/api/bugs/${bugId}/approve`);
    const pub = await api('POST', `/api/bugs/${bugId}/publish`, { confirm: true });
    expect(pub.status).toBe(200);
    const bug = fake.workItems.get(pub.body.adoBugId)!;
    expect(bug.fields['System.WorkItemType']).toBe('Bug');
    expect(bug.relations.map((x) => x.rel)).toEqual(expect.arrayContaining(['System.LinkTypes.Related', 'Microsoft.VSTS.Common.TestedBy-Forward', 'AttachedFile']));
    // Reviewing again is refused (already approved) and does not create a second bug for the same failure.
    const again = await api('POST', `/api/failures/${fa.id}/review`, { decision: 'confirm_defect' });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/already approved by Jane QA/);
    expect((await api('GET', '/api/bugs')).body).toHaveLength(1);
  });

  it('15. files evidence per test case and attempt, with result.json, logs and the viewport frame', async () => {
    const list = (await api('GET', `/api/results?executionId=${executionId}`)).body;
    const failedRow = list.find((r: any) => r.status === 'Failed');
    const d = (await api('GET', `/api/results/${failedRow.id}`)).body;
    expect(d.summary.storageDir).toMatch(new RegExp(`^executions/US-12345/execution-\\d{3}/TC-AQA-${d.summary.testCaseId}$`));
    expect(fs.existsSync(path.join(dataDir, d.summary.storageDir, 'result.json'))).toBe(true);
    const a1 = d.attempts[0];
    expect(a1.attachments.every((x: any) => x.path.startsWith(`${d.summary.storageDir}/attempt-1/`))).toBe(true);
    const folders = a1.attachments.map((x: any) => x.path.split('/')[5]);
    expect(new Set(folders)).toEqual(new Set(['videos', 'traces', 'screenshots', 'logs']));
    expect(a1.attachments.find((x: any) => x.name.startsWith('Viewport at failure'))).toBeTruthy();
    // trace parsed: timeline with the failing assertion, console error (token removed), failed request
    expect(a1.timeline.map((t: any) => t.title)).toEqual(['Navigate to "/dashboard"', "Click getByRole('menuitem', { name: 'Recent Cases' })", 'Expect "toHaveText"']);
    expect(a1.timeline[2].error).toMatch(/toHaveText/);
    expect(JSON.stringify(a1.console)).not.toContain('SECRETTOKEN123');
    expect(a1.network.failed).toEqual([expect.objectContaining({ method: 'GET', status: 500, url: 'https://uatapi.example/api/MailInbox/X?…' })]);
    expect(a1.errorLocation).toMatch(/^tests\/regression\/generated\/US12345\/.+:20:5$/);
    // the analysis answered the questions and was written next to the evidence
    expect(d.analysis.details).toMatchObject({ whatHappened: expect.any(String), expectedBehaviour: expect.any(String), actualBehaviour: expect.any(String), inconclusive: expect.any(Boolean) });
    expect(d.analysis.details.evidenceSent.trace).toBe(true);
    expect(fs.existsSync(path.join(dataDir, d.summary.storageDir, 'analysis.json'))).toBe(true);
    // raw Playwright output no longer holds the moved files
    expect(fs.existsSync(path.join(dataDir, 'evidence', `exec-${executionId}`, 'test-results'))).toBe(true);
  });

  it('16. streams videos with byte ranges and offers downloads', async () => {
    const list = (await api('GET', `/api/results?executionId=${executionId}`)).body;
    const d = (await api('GET', `/api/results/${list[0].id}`)).body;
    const video = d.attempts[0].attachments.find((x: any) => x.kind === 'video');
    const partial = await app.inject({ method: 'GET', url: `/api/attachments/${video.id}`, headers: { range: 'bytes=100-199' } });
    expect(partial.statusCode).toBe(206);
    expect(partial.headers['content-range']).toBe('bytes 100-199/4096');
    expect(partial.rawPayload.length).toBe(100);
    const full = await app.inject({ method: 'GET', url: `/api/attachments/${video.id}?download=1` });
    expect(full.headers['content-type']).toBe('video/webm');
    expect(String(full.headers['content-disposition'])).toMatch(/^attachment/);
    expect((await app.inject({ method: 'GET', url: `/api/attachments/${video.id}`, headers: { range: 'bytes=5000-6000' } })).statusCode).toBe(416);
  });

  it('17. keeps the failed attempt when a retry passes (flaky) and shows both attempts', async () => {
    const c2 = createContext({ env: { ...env, EXECUTION_RETRIES: '1' }, dbFile: ':memory:', fetchImpl: fake.fetch });
    const s2 = createServices(c2);
    const a2 = await buildApp(c2, s2);
    const call = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
      const r = await a2.inject({ method, url, headers: USER, payload: payload === undefined ? undefined : JSON.stringify(payload) });
      return r.json();
    };
    // a story-less broader regression run over the promoted generated spec
    const ex = await call('POST', '/api/executions', { environment: 'uat', scope: 'regression', grep: 'AQA' });
    await call('POST', `/api/executions/${ex.id}/approve`, { confirm: true });
    await s2.executions.idle(30_000);
    const rows = await call('GET', `/api/results?executionId=${ex.id}`);
    const flaky = rows.find((r: any) => r.flaky);
    expect(flaky).toBeTruthy();
    expect(flaky.status).toBe('Passed');
    expect(flaky.attempts).toBe(2);
    const d = await call('GET', `/api/results/${flaky.id}`);
    expect(d.attempts.map((x: any) => x.status)).toEqual(['Failed', 'Passed']);
    expect(d.attempts[0].attachments.map((x: any) => x.kind)).toEqual(expect.arrayContaining(['screenshot', 'video', 'trace']));
    expect(d.attempts[1].attachments.map((x: any) => x.kind)).toEqual(expect.arrayContaining(['video', 'trace']));
    expect(d.attempts[0].attachments[0].path).toMatch(/^executions\/regression\/execution-\d{3}\/TC-AQA-\d+\/attempt-1\//);
    expect(d.attempts[1].attachments[0].path).toMatch(/\/attempt-2\//);
    const stats = (await call('GET', '/api/dashboard')).execution;
    expect(stats.flaky).toBe(1);
    expect(stats.historical.failureRate).toBeGreaterThan(0);
    expect(stats.failingNow.length).toBe(stats.current.failed + stats.current.timedOut);
    await a2.close();
    c2.close();
  });

  it('18. applies the retention policy to files only, keeping the records', async () => {
    const c3 = createContext({ env: { ...env, EVIDENCE_RETENTION_DAYS: '90', EVIDENCE_RETENTION_DAYS_PASSED: '30' }, dbFile: ':memory:', fetchImpl: fake.fetch });
    const s3 = createServices(c3);
    const a3 = await buildApp(c3, s3);
    const call = async (method: 'GET' | 'POST', url: string, payload?: unknown) => (await a3.inject({ method, url, headers: USER, payload: payload === undefined ? undefined : JSON.stringify(payload) })).json();
    const ex = await call('POST', '/api/executions', { environment: 'uat', scope: 'regression', grep: 'AQA' });
    await call('POST', `/api/executions/${ex.id}/approve`, { confirm: true });
    await s3.executions.idle(30_000);
    const in45days = new Date(Date.now() + 45 * 86_400_000);
    const dry = s3.retention.run({ dryRun: true, now: in45days });
    expect(dry.candidates).toBeGreaterThan(0);
    const res = s3.retention.run({ now: in45days });
    expect(res.removed).toBe(dry.candidates);
    const rows = await call('GET', `/api/results?executionId=${ex.id}`);
    const passed = await call('GET', `/api/results/${rows.find((r: any) => r.status === 'Passed').id}`);
    const failed = await call('GET', `/api/results/${rows.find((r: any) => r.status === 'Failed').id}`);
    expect(passed.attempts[0].attachments.every((x: any) => x.deletedAt && !x.available)).toBe(true); // 30-day policy
    expect(failed.attempts[0].attachments.every((x: any) => !x.deletedAt && x.available)).toBe(true); // 90-day policy
    const gone = await a3.inject({ method: 'GET', url: `/api/attachments/${passed.attempts[0].attachments[0].id}` });
    expect(gone.statusCode).toBe(410);
    await a3.close();
    c3.close();
  });

  it('14. produces the QA report and dashboard without secrets', async () => {
    const r = await api('GET', '/api/reports/story/12345');
    expect(r.body.testCases.approved).toBe(2);
    expect(r.body.automation.automated).toBe(2);
    expect(r.body.execution.summary.failed).toBe(1);
    expect(r.body.defects[0].adoBugId).toBeGreaterThan(0);
    const saved = await api('POST', '/api/reports/story/12345');
    expect(saved.body.files).toHaveLength(3);
    const html = await app.inject({ method: 'GET', url: `/api/reports/files/${saved.body.files[2]}` });
    expect(html.body).toContain('<table>');
    const everything = JSON.stringify([r.body, (await api('GET', '/api/dashboard')).body, (await api('GET', '/api/config')).body, (await api('GET', '/api/audit')).body]);
    expect(everything).not.toContain(PAT);
    expect(everything).not.toContain('SuperSecret!Pass123');
    expect((await api('GET', '/api/dashboard')).body.approvedTestCases).toBe(2);
  });

  it('enforces the API token when one is configured', async () => {
    const c2 = createContext({ env: { ...env, APP_API_TOKEN: 'tok-1234567890' }, dbFile: ':memory:', fetchImpl: fake.fetch });
    const a2 = await buildApp(c2);
    expect((await a2.inject({ method: 'GET', url: '/api/dashboard' })).statusCode).toBe(401);
    expect((await a2.inject({ method: 'GET', url: '/api/dashboard', headers: { authorization: 'Bearer tok-1234567890' } })).statusCode).toBe(200);
    expect((await a2.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    await a2.close();
    c2.close();
  });

  // ---------------------------------------------------------------- execution history (runs, latest, exclusions)

  const LEAD = { 'x-qa-user': 'Lead Lucy', 'content-type': 'application/json' };
  const OTHER = { 'x-qa-user': 'Someone Else', 'content-type': 'application/json' };
  const APPROVER = { 'x-qa-user': 'Approver Two', 'content-type': 'application/json' };
  const outcomes = (o: unknown) => fs.writeFileSync(path.join(fw.root, 'fake-outcomes.json'), JSON.stringify(o));
  const runWith = async (o: unknown, testCaseIds = caseIds) => {
    outcomes(o);
    const c = await api('POST', '/api/executions', { storyId: 12345, environment: 'uat', scope: 'story', testCaseIds });
    expect(c.status).toBe(200);
    await api('POST', `/api/executions/${c.body.id}/approve`, { confirm: true }, APPROVER);
    await services.executions.idle(30_000);
    await new Promise((r) => setTimeout(r, 150)); // failure-analysis hook
    return c.body.id as number;
  };
  const execs = async (q: string) => (await api('GET', `/api/history/executions?${q}`)).body as any[];
  const latestOf = async (tc: number) => ((await api('GET', `/api/history/latest?testCaseId=${tc}`)).body as any[]);
  const stats = async () => (await api('GET', '/api/history/stats')).body;
  const H: { runs: number[]; before?: any } = { runs: [] };

  it('H1. repeated executions: fail, time-out, pass -> three records, latest Passed, history keeps both failures', async () => {
    (ctx.config.history as any).qaLeads = ['Lead Lucy'];
    const [A, B] = caseIds as [number, number];
    const beforeA = (await execs(`testCaseId=${A}`)).length;
    H.before = await stats();
    H.runs.push(await runWith({ outcomes: { [A]: 'failed', [B]: 'passed' } }));
    H.runs.push(await runWith({ outcomes: { [A]: 'timedOut', [B]: 'passed' } }, [A]));
    H.runs.push(await runWith({ outcomes: { [A]: 'passed', [B]: 'passed' } }));
    const [r1, r2, r3] = H.runs as [number, number, number];

    // 1. three separate historical records, in three runs
    const all = await execs(`testCaseId=${A}`);
    expect(all.length).toBe(beforeA + 3);
    const mine = all.filter((x) => H.runs.includes(x.executionId)).sort((a, b) => a.resultId - b.resultId);
    expect(mine.map((x) => [x.runId, x.outcome])).toEqual([[`RUN-${String(r1).padStart(6, '0')}`, 'Failed'], [`RUN-${String(r2).padStart(6, '0')}`, 'Timed Out'], [`RUN-${String(r3).padStart(6, '0')}`, 'Passed']]);
    expect(mine[1].status).toBe('Failed'); // stored status is unchanged; the time-out is a flag
    // the failures show they were resolved by the retest; they are not changed
    expect(mine[0].resolvedBy.executionId).toBe(r3);
    expect(mine[1].resolvedBy.executionId).toBe(r3);
    // 2 + 4. latest result: one row for A, Passed, with the failures counted
    const latest = await latestOf(A);
    expect(latest).toHaveLength(1);
    expect(latest[0].latest).toMatchObject({ executionId: r3, outcome: 'Passed' });
    expect(latest[0].lastValid).toMatchObject({ executionId: r3, outcome: 'Passed' });
    expect(latest[0].failures).toBeGreaterThanOrEqual(2);
    expect(latest[0].resolved).toBe(true);
    // 3 + 10. historical statistics still contain both failures; current status does not
    const s = await stats();
    expect(s.historical.failures - H.before.historical.failures).toBe(1);
    expect(s.historical.timedOut - H.before.historical.timedOut).toBe(1);
    expect(s.historical.passes - H.before.historical.passes).toBe(4);
    expect(s.historical.executionAttempts - H.before.historical.executionAttempts).toBe(6);
    expect(s.historical.testRuns - H.before.historical.testRuns).toBe(3);
    expect(s.current).toMatchObject({ tests: 2, passed: 2, failed: 0, timedOut: 0, passPercent: 100 });
    expect(s.failingNow).toEqual([]);
    // 6. test runs: each record under its run, with run-level counts and status
    const runs = (await api('GET', `/api/runs?testCaseId=${A}`)).body as any[];
    const byId = new Map(runs.map((r) => [r.id, r]));
    expect(byId.get(r1)).toMatchObject({ status: 'Failed', counts: { passed: 1, failed: 1, timedOut: 0 } });
    expect(byId.get(r2)).toMatchObject({ status: 'Failed', executionType: 'Retest', counts: { timedOut: 1 } });
    expect(byId.get(r3)).toMatchObject({ status: 'Passed', counts: { passed: 2 } });
    // requested, approved and executed by are three separate identities
    expect(byId.get(r3)).toMatchObject({ requestedBy: 'Jane QA', approvedBy: 'Approver Two', executedBy: ctx.config.history.executorId });
    expect(ctx.config.history.executorId).toMatch(/^aqa-platform-runner@/);
    // 7. combinable filters: executed by + run + status
    expect((await execs(`runId=${r2}&status=Timed%20Out&executedBy=aqa-platform`)).map((x) => x.testCaseId)).toEqual([A]);
    expect(await execs(`runId=${r2}&executedBy=Jane`)).toEqual([]);
    expect((await execs(`requestedBy=Jane&runId=RUN-${String(r1).padStart(6, '0')}`)).length).toBe(2);
    // 8 + 7 (retest). the earlier failure keeps its screenshots, video, trace and AI analysis
    const d = (await api('GET', `/api/results/${mine[0].resultId}`)).body;
    expect(d.analysis).not.toBeNull();
    expect(d.record.resolvedBy.executionId).toBe(r3);
    expect(d.record.isLatest).toBe(false);
    const kinds = d.attempts[0].attachments.filter((x: any) => x.available).map((x: any) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(['screenshot', 'video', 'trace']));
    expect((await app.inject({ method: 'GET', url: `/api/attachments/${d.attempts[0].attachments[0].id}` })).statusCode).toBe(200);
    // the test's chronological history, with evidence per execution
    const h = (await api('GET', `/api/history/test-case/${A}`)).body;
    const ours = h.executions.filter((x: any) => H.runs.includes(x.executionId));
    expect(ours.map((x: any) => x.outcome)).toEqual(['Failed', 'Timed Out', 'Passed']);
    expect(ours[0].evidence.screenshots.length).toBeGreaterThan(0);
    expect(ours[0].evidence.videos.length).toBeGreaterThan(0);
    expect(ours[0].evidence.traces.length).toBeGreaterThan(0);
    expect(ours[0].analysis).not.toBeNull();
  });

  it('H2. Blocked and Not Run: latest execution vs last valid execution', async () => {
    const [A, B] = caseIds as [number, number];
    const before = await stats();
    const rb = await runWith({ crash: true });
    let l = (await latestOf(A))[0];
    expect(l.latest).toMatchObject({ executionId: rb, outcome: 'Blocked' });
    expect(l.lastValid).toMatchObject({ executionId: H.runs[2], outcome: 'Passed' });
    let s = await stats();
    expect(s.current).toMatchObject({ blocked: 2, passed: 0 });
    expect(s.current.lastValid.passed).toBe(2);
    expect(s.historical.blocked - before.historical.blocked).toBe(2);
    expect(s.historical.failures).toBe(before.historical.failures); // Blocked is not a failure
    expect((await api('GET', `/api/runs?runId=${rb}`)).body[0].status).toBe('Blocked');
    const rn = await runWith({ outcomes: { [A]: 'omit', [B]: 'passed' } });
    l = (await latestOf(A))[0];
    expect(l.latest).toMatchObject({ executionId: rn, outcome: 'Not Run' });
    expect(l.lastValid).toMatchObject({ executionId: H.runs[2], outcome: 'Passed' });
    expect((await latestOf(B))[0].latest).toMatchObject({ executionId: rn, outcome: 'Passed' });
    s = await stats();
    expect(s.current).toMatchObject({ notRun: 1, passed: 1, blocked: 0 });
    expect(s.historical.notRun - before.historical.notRun).toBe(1);
    expect(s.historical.executionAttempts - before.historical.executionAttempts).toBe(3); // 2 blocked + 1 passed; Not Run is not an attempt
    // test case status follows the latest execution
    expect((await api('GET', `/api/test-cases/${A}`)).body.lastExecutionStatus).toBe('Not Run');
  });

  it('H3. exclusions: QA lead only, reason required, reversible, audited, never hidden, history unchanged', async () => {
    const [A] = caseIds as [number, number];
    const recs = (await execs(`testCaseId=${A}`)).filter((x) => H.runs.includes(x.executionId)).sort((a, b) => a.resultId - b.resultId);
    const [failed, timedOut, passed] = recs;
    const snapshot = () => JSON.stringify([
      ctx.db.select().from(schema.executionResults).all(),
      ctx.db.select().from(schema.executionAttempts).all(),
      ctx.db.select().from(schema.attachments).all(),
      ctx.db.select().from(schema.failureAnalyses).all(),
    ]);
    const history0 = snapshot();
    const before = await stats();

    expect((await api('POST', `/api/results/${passed.resultId}/exclude`, { confirm: true, reason: 'Ran against stale test data in UAT' }, OTHER)).status).toBe(403);
    expect((await api('POST', `/api/results/${passed.resultId}/exclude`, { confirm: true, reason: 'short' }, LEAD)).status).toBe(400);
    expect((await api('POST', `/api/results/${passed.resultId}/exclude`, { reason: 'Ran against stale test data in UAT' }, LEAD)).status).toBe(400);
    expect((await api('GET', '/api/history/permissions', undefined, LEAD)).body.canManage).toBe(true);
    expect((await api('GET', '/api/history/permissions', undefined, OTHER)).body.canManage).toBe(false);

    // exclude the retest pass and the time-out: the last valid result goes back to the first failure
    expect((await api('POST', `/api/results/${passed.resultId}/exclude`, { confirm: true, reason: 'Ran against stale test data in UAT' }, LEAD)).status).toBe(200);
    expect((await api('POST', `/api/results/${timedOut.resultId}/exclude`, { confirm: true, reason: 'UAT was down for maintenance (time-out)' }, LEAD)).status).toBe(200);
    expect((await api('POST', `/api/results/${passed.resultId}/exclude`, { confirm: true, reason: 'Ran against stale test data in UAT' }, LEAD)).status).toBe(409);
    let l = (await latestOf(A))[0];
    expect(l.lastValid).toMatchObject({ resultId: failed.resultId, outcome: 'Failed' });
    expect(l.excluded).toBe(2);
    let s = await stats();
    expect(s.excluded.inScope - before.excluded.inScope).toBe(2);
    expect(s.excluded.active).toBe(2);
    expect(s.historical.passes).toBe(before.historical.passes - 1);
    expect(s.historical.timedOut).toBe(before.historical.timedOut - 1);
    // never hidden: flagged in All Executions and in the test's history; filterable
    const flagged = (await execs(`testCaseId=${A}`)).find((x) => x.resultId === passed.resultId);
    expect(flagged.excluded).toMatchObject({ reason: 'Ran against stale test data in UAT', excludedBy: 'Lead Lucy' });
    expect((await execs('excluded=only')).map((x) => x.resultId).sort()).toEqual([passed.resultId, timedOut.resultId].sort());
    expect((await execs(`excluded=hide&testCaseId=${A}`)).some((x) => x.resultId === passed.resultId)).toBe(false);
    expect((await api('GET', `/api/runs/${passed.executionId}`)).body.run.counts).toMatchObject({ excluded: 1, passed: 1 });

    // revoke: back to the previous position; the exclusion stays on record
    expect((await api('POST', `/api/results/${passed.resultId}/restore`, { confirm: true, reason: 'Data verified; result is valid' }, OTHER)).status).toBe(403);
    expect((await api('POST', `/api/results/${passed.resultId}/restore`, { confirm: true, reason: 'Data verified; result is valid' }, LEAD)).status).toBe(200);
    expect((await api('POST', `/api/results/${passed.resultId}/restore`, { confirm: true, reason: 'Data verified; result is valid' }, LEAD)).status).toBe(409);
    l = (await latestOf(A))[0];
    expect(l.lastValid).toMatchObject({ resultId: passed.resultId, outcome: 'Passed' });
    const ex = (await api('GET', `/api/results/${passed.resultId}/exclusions`)).body;
    expect(ex).toHaveLength(1);
    expect(ex[0]).toMatchObject({ excludedBy: 'Lead Lucy', revokedBy: 'Lead Lucy', revokeReason: 'Data verified; result is valid' });
    s = await stats();
    expect(s.excluded).toMatchObject({ active: 1, everMade: 2, restored: 1 });
    const audit = (await api('GET', '/api/audit?entityType=execution_result')).body as any[];
    expect(audit.filter((a) => a.entityId === String(passed.resultId)).map((a) => a.action).sort()).toEqual(['result.exclude', 'result.restore']);
    expect(audit.find((a) => a.action === 'result.exclude').details.reason).toBeTruthy();
    // 9. no execution record, attempt, evidence file record or AI analysis was changed or deleted
    expect(snapshot()).toBe(history0);
    // tidy: restore the time-out too
    expect((await api('POST', `/api/results/${timedOut.resultId}/restore`, { confirm: true, reason: 'Exclusion test finished' }, LEAD)).status).toBe(200);
  });

  it('H4. recorded CI/CD and Manual runs: executor named, stable identities across renames, merges', async () => {
    const [A] = caseIds as [number, number];
    const rec = (body: Record<string, unknown>, headers = USER) => api('POST', '/api/runs/record', { confirm: true, environment: 'uat', ...body }, headers);
    expect((await rec({ name: 'Nightly', executionType: 'CI/CD', results: [{ title: 't', status: 'Passed' }] })).status).toBe(400); // executedBy required
    const ci = await rec({
      name: 'Nightly regression #812',
      executionType: 'CI/CD',
      executedBy: 'azure-pipelines (svc-aqa-ci)',
      externalRef: 'https://dev.azure.com/org/proj/_build/results?buildId=812',
      results: [
        { testCaseId: A, title: `[AQA-${A}] renamed in CI`, status: 'Failed', errorMessage: 'boom' },
        { automationId: 'TID-note-delete', title: 'Delete note', file: 'tests/case/notes/deleteNote.spec.js', status: 'Failed', timedOut: true },
        { title: 'Legacy smoke', file: 'tests/smoke.spec.js', status: 'Passed' },
      ],
    });
    expect(ci.status).toBe(200);
    expect(ci.body.run).toMatchObject({ executionType: 'CI/CD', source: 'recorded', executedBy: 'azure-pipelines (svc-aqa-ci)', approvedBy: null, requestedBy: 'Jane QA', status: 'Failed' });
    expect(ci.body.run.counts).toMatchObject({ failed: 1, timedOut: 1, passed: 1 });
    const manual = await rec({
      name: 'Manual exploratory pass',
      executionType: 'Manual',
      executedBy: 'Tester Tom',
      results: [
        { testCaseId: A, title: 'anything', status: 'Passed' },
        // renamed and moved, same persistent automation id -> same test
        { automationId: 'TID-note-delete', title: 'Delete a case note (renamed)', file: 'tests/notes/delete.spec.js', status: 'Passed' },
        // renamed without any id -> a new identity until merged
        { title: 'Legacy smoke (renamed)', file: 'tests/smoke.spec.js', status: 'Passed' },
      ],
    });
    expect(manual.status).toBe(200);
    const ciRows = ci.body.results as any[];
    const mRows = manual.body.results as any[];
    expect(mRows[0].testId).toBe(ciRows[0].testId); // AQA id
    expect(mRows[1].testId).toBe(ciRows[1].testId); // persistent automation id across rename + move
    expect(mRows[2].testId).not.toBe(ciRows[2].testId); // title-only identity changed
    const tid = (await api('GET', `/api/history/tests/${mRows[1].testId}`)).body;
    expect(tid.test).toMatchObject({ automationId: 'TID-note-delete', title: 'Delete a case note (renamed)', file: 'tests/notes/delete.spec.js' });
    expect(tid.executions.map((x: any) => x.outcome)).toEqual(['Timed Out', 'Passed']);
    expect(tid.position.latest.outcome).toBe('Passed');
    // AQA-A: the CI failure was resolved by the manual pass; latest is the manual run
    expect((await latestOf(A))[0].latest.executionId).toBe(manual.body.run.id);
    // executed-by filter finds the pipeline's runs
    expect((await api('GET', '/api/runs?executedBy=svc-aqa-ci')).body.map((r: any) => r.id)).toEqual([ci.body.run.id]);
    expect((await api('GET', '/api/runs?executionType=Manual')).body.map((r: any) => r.id)).toEqual([manual.body.run.id]);
    // merge the renamed legacy test into its earlier identity (QA lead, reason, audited); records are not re-keyed
    const mergeBody = { confirm: true, intoId: ciRows[2].testId, reason: 'Test renamed in commit abc123' };
    expect((await api('POST', `/api/history/tests/${mRows[2].testId}/merge`, mergeBody, OTHER)).status).toBe(403);
    const merged = await api('POST', `/api/history/tests/${mRows[2].testId}/merge`, mergeBody, LEAD);
    expect(merged.status).toBe(200);
    expect(merged.body.executions.map((x: any) => x.resultId)).toEqual([ciRows[2].resultId, mRows[2].resultId]);
    expect(merged.body.test.mergedIdentities[0]).toMatchObject({ id: mRows[2].testId, mergedBy: 'Lead Lucy' });
    expect(ctx.db.select().from(schema.executionResults).where(eq(schema.executionResults.id, mRows[2].resultId)).get()!.automationTestId).toBe(mRows[2].testId);
    expect((await api('GET', `/api/history/latest?testId=${ciRows[2].testId}`)).body[0].executions).toBe(2);
    // different AQA test cases cannot be merged
    const other = (await api('GET', `/api/history/test-case/${caseIds[1]}`)).body.test.id;
    expect((await api('POST', `/api/history/tests/${other}/merge`, { ...mergeBody, intoId: ciRows[0].testId }, LEAD)).status).toBe(409);
    expect((await api('GET', '/api/audit?entityType=automation_test')).body[0].action).toBe('test.merge');
  });

  it('H5. dashboard separates current status, historical statistics and excluded results', async () => {
    const d = (await api('GET', '/api/dashboard')).body.execution;
    expect(d.current).toHaveProperty('passPercent');
    expect(d.historical).toHaveProperty('failureRate');
    expect(d.excluded).toMatchObject({ active: 0, everMade: 2, restored: 2 });
    expect(d.perspective.current).toMatch(/Latest execution per test/);
    expect(d.recentRuns.length).toBeGreaterThan(0);
    // latest-view rows = tests; all-executions rows = records
    const tests = (await api('GET', '/api/history/latest')).body.length;
    const records = (await api('GET', '/api/history/executions')).body.length;
    expect(records).toBeGreaterThan(tests);
    expect(d.current.tests + d.current.onlyExcluded).toBe(tests);
    fs.rmSync(path.join(fw.root, 'fake-outcomes.json'), { force: true });
  });

  // ---------------------------------------------------------------- AI analysis review queue

  const q = async (qs = '') => (await api('GET', `/api/failures${qs ? `?${qs}` : ''}`)).body as any[];
  const counts = async (qs = '') => (await api('GET', `/api/failures/counts${qs ? `?${qs}` : ''}`)).body;
  const R: { total?: number; results?: number; p1?: any; p2?: any; approvedByBug?: number } = {};
  const aiFields = (x: any) => JSON.stringify([x.category, x.confidence, x.rootCause, x.evidence, x.recommendedAction, x.proposedScriptFix, x.source]);

  it('R1. Pending is the default view, sorted by priority (critical/high first), then oldest first', async () => {
    const [A, B] = caseIds as [number, number];
    // more queue items: analyse every failed / timed-out record of both test cases again (mock AI)
    for (const tc of [A, B]) {
      for (const x of (await execs(`testCaseId=${tc}`)).filter((y) => y.outcome === 'Failed' || y.outcome === 'Timed Out')) {
        expect((await api('POST', `/api/results/${x.resultId}/analyze`)).status).toBe(200);
      }
    }
    R.total = ctx.db.select().from(schema.failureAnalyses).all().length;
    R.results = ctx.db.select().from(schema.executionResults).all().length;
    // test data: A is High priority, B is Low; one analysis of B has an AI bug draft of severity Critical
    ctx.db.update(schema.testCases).set({ priority: 1 }).where(eq(schema.testCases.id, A)).run();
    ctx.db.update(schema.testCases).set({ priority: 3 }).where(eq(schema.testCases.id, B)).run();
    const pendingB = (await q(`testCaseId=${B}`))[0];
    expect(pendingB).toBeTruthy();
    ctx.db.update(schema.failureAnalyses).set({ bugDraft: { title: 'x', reproSteps: [], expectedResult: '', actualResult: '', severity: '1 - Critical', priority: 1 } }).where(eq(schema.failureAnalyses.id, pendingB.id)).run();
    const list = await q();
    expect(list.length).toBeGreaterThan(3);
    expect(list.every((x) => x.reviewStatus === 'pending')).toBe(true);
    expect(list[0]).toMatchObject({ id: pendingB.id, priority: 'Critical' });
    for (let i = 1; i < list.length; i++) {
      const [a, b] = [list[i - 1], list[i]];
      expect(a.priorityRank <= b.priorityRank).toBe(true);
      if (a.priorityRank === b.priorityRank) expect(a.createdAt <= b.createdAt).toBe(true);
    }
    expect(list.filter((x) => x.priority === 'High').every((x) => x.result.testCaseId === A)).toBe(true);
    expect(list.filter((x) => x.result.testCaseId === B && x.id !== pendingB.id).every((x) => x.priority === 'Low')).toBe(true);
    // the analysis approved in test 13 is not in the Pending view
    const c = await counts();
    expect(c.pending).toBe(list.length);
    expect(c.approved).toBe(1);
    expect(list.length + c.approved + c.dismissed).toBe(R.total);
  });

  it('R2. individual approval and dismissal change the review status only, never twice, never on stale data', async () => {
    const list = await q();
    const [p1, p2] = [list[list.length - 1], list[list.length - 2]];
    R.p1 = p1;
    R.p2 = p2;
    const ap = await api('POST', `/api/failures/${p1.id}/review`, { decision: 'approve', comment: 'Script issue, agreed', expectedVersion: p1.reviewVersion });
    expect(ap.status).toBe(200);
    expect(ap.body).toMatchObject({ reviewStatus: 'approved', reviewDecision: 'approved', bugId: null });
    const again = await api('POST', `/api/failures/${p1.id}/review`, { decision: 'dismiss' }, OTHER);
    expect(again.status).toBe(409); // a second reviewer cannot overwrite the decision
    expect(again.body.message).toMatch(/already approved by Jane QA/);
    const approved = (await q('status=approved')).find((x) => x.id === p1.id);
    expect(approved).toMatchObject({ reviewStatus: 'approved', reviewedBy: 'Jane QA', reviewComment: 'Script issue, agreed', reviewVersion: p1.reviewVersion + 1 });
    expect(approved.reviewedAt).toBeTruthy();
    expect(aiFields(approved)).toBe(aiFields(p1)); // the AI outcome is untouched
    // stale version (someone changed it after this reviewer loaded the page) -> refused
    expect((await api('POST', `/api/failures/${p2.id}/review`, { decision: 'dismiss', expectedVersion: p2.reviewVersion + 1 })).status).toBe(409);
    const dis = await api('POST', `/api/failures/${p2.id}/review`, { decision: 'dismiss', comment: 'Known UAT outage', expectedVersion: p2.reviewVersion });
    expect(dis.body.reviewStatus).toBe('dismissed');
    expect((await q()).some((x) => x.id === p1.id || x.id === p2.id)).toBe(false); // not in the Pending view
    expect((await q('status=dismissed')).map((x) => x.id)).toContain(p2.id);
  });

  it('R3. bulk approve selected: only Pending ones are updated, failures are reported, and a repeated request changes nothing', async () => {
    const pending = (await q()).slice(0, 3);
    const ids = [...pending.map((x) => ({ id: x.id, version: x.reviewVersion })), { id: R.p1.id, version: R.p1.reviewVersion }];
    const body = { confirm: true, requestKey: 'bulk-approve-0001', action: 'approve', comment: 'Batch triage', ids };
    const r = await api('POST', '/api/failures/bulk-review', body);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ requested: 4, replayed: false });
    expect(r.body.updated.sort()).toEqual(pending.map((x) => x.id).sort());
    expect(r.body.failed).toEqual([{ id: R.p1.id, reason: expect.stringMatching(/already approved/) }]);
    const historyRows = ctx.db.select().from(schema.failureAnalysisReviews).all().length;
    const replay = await api('POST', '/api/failures/bulk-review', body);
    expect(replay.body).toMatchObject({ replayed: true, batchId: r.body.batchId, updated: r.body.updated, failed: r.body.failed });
    expect(ctx.db.select().from(schema.failureAnalysisReviews).all().length).toBe(historyRows);
    const h = (await api('GET', `/api/failures/${pending[0].id}/reviews`)).body;
    expect(h[h.length - 1]).toMatchObject({ action: 'approve', previousStatus: 'pending', newStatus: 'approved', actor: 'Jane QA', actionType: 'bulk', batchId: r.body.batchId, comment: 'Batch triage' });
    expect((await api('POST', '/api/failures/bulk-review', { ...body, requestKey: 'bulk-approve-0002', confirm: false })).status).toBe(400);
  });

  it('R4. dismiss all in the filtered scope: only that scope, only Pending, refused if the scope changed', async () => {
    const [c1, c2] = caseIds as [number, number];
    const [A, B] = (await counts(`testCaseId=${c1}`)).pending >= (await counts(`testCaseId=${c2}`)).pending ? [c1, c2] : [c2, c1];
    const before = await counts(`testCaseId=${A}`);
    const otherPending = (await counts(`testCaseId=${B}`)).pending;
    expect(before.pending).toBeGreaterThan(0);
    // "select all under filters": the list returns exactly the filtered scope
    const visible = await q(`testCaseId=${A}`);
    expect(visible).toHaveLength(before.pending);
    expect(visible.every((x) => x.result.testCaseId === A && x.reviewStatus === 'pending')).toBe(true);
    const req = { confirm: true, requestKey: 'bulk-dismiss-all-0001', action: 'dismiss', comment: 'Superseded by the passing retest', filters: { testCaseId: A } };
    const stale = await api('POST', '/api/failures/bulk-review', { ...req, expectedCount: before.pending + 1 });
    expect(stale.status).toBe(409);
    expect((await counts(`testCaseId=${A}`)).pending).toBe(before.pending); // nothing changed
    const r = await api('POST', '/api/failures/bulk-review', { ...req, requestKey: 'bulk-dismiss-all-0002', expectedCount: before.pending });
    expect(r.body).toMatchObject({ requested: before.pending, failed: [] });
    expect(r.body.updated).toHaveLength(before.pending);
    const after = await counts(`testCaseId=${A}`);
    expect(after).toMatchObject({ pending: 0, dismissed: before.dismissed + before.pending, approved: before.approved });
    expect((await counts(`testCaseId=${B}`)).pending).toBe(otherPending); // outside the scope: untouched
  });

  it('R5. filters combine; Approved and Dismissed views sort by review date or analysis date; All puts Pending first', async () => {
    const dismissed = await q('status=dismissed');
    for (let i = 1; i < dismissed.length; i++) expect(dismissed[i - 1].reviewedAt >= dismissed[i].reviewedAt).toBe(true);
    const byCreated = await q('status=dismissed&sort=createdAt');
    for (let i = 1; i < byCreated.length; i++) expect(byCreated[i - 1].createdAt >= byCreated[i].createdAt).toBe(true);
    const all = await q('status=all');
    const firstReviewed = all.findIndex((x) => x.reviewStatus !== 'pending');
    expect(all.slice(firstReviewed).every((x) => x.reviewStatus !== 'pending')).toBe(true);
    expect(all.length).toBe(R.total);
    expect((await q('status=all&reviewedBy=jane')).every((x) => x.reviewedBy === 'Jane QA')).toBe(true);
    const runId = R.p2.runId;
    expect((await q(`status=all&runId=${runId}`)).every((x) => x.runId === runId)).toBe(true);
    expect((await q(`status=dismissed&q=${encodeURIComponent('Known UAT outage')}`)).map((x) => x.id)).toEqual([R.p2.id]);
    const cat = R.p2.category;
    expect((await q(`status=all&category=${encodeURIComponent(cat)}&storyId=12345&from=2000-01-01`)).every((x) => x.category === cat && x.storyId === 12345)).toBe(true);
    expect(await q('status=all&from=2999-01-01')).toEqual([]);
    expect((await q('status=all&priority=Critical')).every((x) => x.priority === 'Critical')).toBe(true);
    expect((await api('GET', '/api/failures?status=bogus')).status).toBe(400);
  });

  it('R6. audit history and reopening: QA lead, reason, never for analyses with a bug; records are never deleted', async () => {
    const p2 = R.p2;
    expect((await api('POST', `/api/failures/${p2.id}/reopen`, { confirm: true, reason: 'Outage was not the cause' }, OTHER)).status).toBe(403);
    expect((await api('POST', `/api/failures/${p2.id}/reopen`, { confirm: true, reason: 'short' }, LEAD)).status).toBe(400);
    const re = await api('POST', `/api/failures/${p2.id}/reopen`, { confirm: true, reason: 'Outage was not the cause' }, LEAD);
    expect(re.status).toBe(200);
    expect((await q()).find((x) => x.id === p2.id)).toMatchObject({ reviewStatus: 'pending', reviewedBy: null, reviewDecision: null });
    expect((await api('POST', `/api/failures/${p2.id}/reopen`, { confirm: true, reason: 'Outage was not the cause' }, LEAD)).status).toBe(409); // already pending
    const h = (await api('GET', `/api/failures/${p2.id}/reviews`)).body;
    expect(h.map((x: any) => [x.action, x.previousStatus, x.newStatus, x.actor, x.actionType])).toEqual([
      ['dismiss', 'pending', 'dismissed', 'Jane QA', 'individual'],
      ['reopen', 'dismissed', 'pending', 'Lead Lucy', 'individual'],
    ]);
    expect(h[1].comment).toBe('Outage was not the cause');
    // the analysis confirmed as a defect (bug draft) cannot be reopened
    const withBug = (await q('status=approved')).find((x) => x.bugId);
    expect((await api('POST', `/api/failures/${withBug.id}/reopen`, { confirm: true, reason: 'Trying to reopen it' }, LEAD)).status).toBe(409);
    // audit trail
    const audit = (await api('GET', '/api/audit?limit=500')).body as any[];
    expect(audit.some((a) => a.action === 'failure.reopen' && a.entityId === String(p2.id) && a.details.previousStatus === 'dismissed')).toBe(true);
    expect(audit.some((a) => a.action === 'failure.bulk_approve' && a.entityType === 'review_batch')).toBe(true);
    expect(audit.some((a) => a.action === 'failure.dismiss' && a.details.actionType === 'individual')).toBe(true);
    // dashboard counts are the actual statuses
    const d = (await api('GET', '/api/dashboard')).body.analysisReview;
    const c = await counts();
    expect(d).toEqual({ pending: c.pending, approved: c.approved, dismissed: c.dismissed });
    // nothing was deleted
    expect(ctx.db.select().from(schema.failureAnalyses).all().length).toBe(R.total);
    expect(ctx.db.select().from(schema.executionResults).all().length).toBe(R.results);
  });
});
