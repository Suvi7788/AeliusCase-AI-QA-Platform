import type { ExistingTestCase, TestStep, UserStory, WorkItemRef } from '@aqa/shared';
import { AzureDevOpsClient, AzureDevOpsError } from './client.js';
import { buildStepsXml, escapeHtml, htmlToText, parseStepsXml, textToHtml } from './format.js';

/**
 * High-level Azure DevOps operations used by the platform. Read operations are always allowed; every write
 * goes through `assertWritable()` which checks AZURE_DEVOPS_WRITE_ENABLED. Approval gates are enforced by the
 * calling workflow services before these methods are reached.
 */

export const LINK = {
  parent: 'System.LinkTypes.Hierarchy-Reverse',
  child: 'System.LinkTypes.Hierarchy-Forward',
  related: 'System.LinkTypes.Related',
  /** On a requirement/bug: "Tested By" -> test case. */
  testedBy: 'Microsoft.VSTS.Common.TestedBy-Forward',
  /** On a test case: "Tests" -> requirement. */
  tests: 'Microsoft.VSTS.Common.TestedBy-Reverse',
  attachedFile: 'AttachedFile',
} as const;

const RELATION_NAMES: Record<string, string> = {
  [LINK.parent]: 'Parent',
  [LINK.child]: 'Child',
  [LINK.related]: 'Related',
  [LINK.testedBy]: 'Tested By',
  [LINK.tests]: 'Tests',
};

interface WorkItem {
  id: number;
  rev?: number;
  fields: Record<string, any>;
  relations?: { rel: string; url: string; attributes?: Record<string, any> }[];
  _links?: { html?: { href?: string } };
  url?: string;
}

type JsonPatchOp = { op: 'add' | 'replace' | 'remove' | 'test'; path: string; value?: unknown };

export interface TestPlan {
  id: number;
  name: string;
  rootSuite?: { id: number };
  areaPath?: string;
  iteration?: string;
}
export interface TestSuite {
  id: number;
  name: string;
  suiteType: string;
  requirementId?: number;
  parentSuite?: { id: number };
}

export interface AutomationAssociation {
  automatedTestName: string;
  automatedTestStorage: string;
  automatedTestId: string;
  automatedTestType: string;
}

export interface WriteOptions {
  writeEnabled: boolean;
  areaPath: string | null;
  iterationPath: string | null;
}

const STORY_FIELDS = [
  'System.Id',
  'System.WorkItemType',
  'System.Title',
  'System.Description',
  'Microsoft.VSTS.Common.AcceptanceCriteria',
  'System.AssignedTo',
  'System.State',
  'Microsoft.VSTS.Common.Priority',
  'System.Tags',
  'System.AreaPath',
  'System.IterationPath',
];

export class AzureDevOpsService {
  constructor(
    readonly client: AzureDevOpsClient,
    private readonly write: WriteOptions,
  ) {}

  // ---------------------------------------------------------------- connection

  /** Verifies the organisation, project and PAT with read-only calls. */
  async checkConnection(): Promise<{ project: string; projectId: string; authenticatedUser: string | null; canReadWorkItems: boolean }> {
    const conn = await this.client.request<{ authenticatedUser?: { providerDisplayName?: string } }>('_apis/connectionData', {
      orgLevel: true,
      apiVersion: `${this.client.apiVersion}-preview`,
    });
    const project = await this.client.request<{ id: string; name: string }>(`_apis/projects/${encodeURIComponent(this.client.project)}`, {
      orgLevel: true,
    });
    let canReadWorkItems = true;
    try {
      await this.client.request('_apis/wit/wiql', {
        method: 'POST',
        body: { query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project ORDER BY [System.Id] DESC` },
        query: { $top: 1 },
      });
    } catch (err) {
      if (err instanceof AzureDevOpsError && (err.code === 'FORBIDDEN' || err.code === 'UNAUTHORIZED')) canReadWorkItems = false;
      else throw err;
    }
    return { project: project.name, projectId: project.id, authenticatedUser: conn.authenticatedUser?.providerDisplayName ?? null, canReadWorkItems };
  }

  // ---------------------------------------------------------------- work items

  async getWorkItem(id: number): Promise<WorkItem> {
    return this.client.request<WorkItem>(`_apis/wit/workitems/${id}`, { query: { $expand: 'relations' } });
  }

  async getWorkItemsBatch(ids: number[], fields?: string[]): Promise<WorkItem[]> {
    const out: WorkItem[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const res = await this.client.request<{ value: WorkItem[] }>('_apis/wit/workitemsbatch', {
        method: 'POST',
        body: fields ? { ids: chunk, fields, errorPolicy: 'Omit' } : { ids: chunk, $expand: 'Relations', errorPolicy: 'Omit' },
      });
      out.push(...res.value.filter(Boolean));
    }
    return out;
  }

  async wiql(query: string, top = 100): Promise<number[]> {
    const res = await this.client.request<{ workItems?: { id: number }[] }>('_apis/wit/wiql', { method: 'POST', body: { query }, query: { $top: top } });
    return (res.workItems ?? []).map((w) => w.id);
  }

  /** Retrieves a user story with its parent/children/related items, linked bugs and linked test cases. */
  async getUserStory(id: number): Promise<UserStory> {
    const wi = await this.getWorkItem(id);
    const f = wi.fields;
    const rels = (wi.relations ?? []).filter((r) => /\/workItems\/\d+$/i.test(r.url));
    const relIds = [...new Set(rels.map((r) => idFromUrl(r.url)).filter((n): n is number => n !== null))];
    const related = relIds.length
      ? await this.getWorkItemsBatch(relIds, ['System.Id', 'System.Title', 'System.WorkItemType', 'System.State'])
      : [];
    const byId = new Map(related.map((r) => [r.id, r]));
    const ref = (r: { rel: string; url: string; attributes?: Record<string, any> }): WorkItemRef | null => {
      const rid = idFromUrl(r.url);
      if (rid === null) return null;
      const item = byId.get(rid);
      return {
        id: rid,
        title: item?.fields['System.Title'],
        type: item?.fields['System.WorkItemType'],
        state: item?.fields['System.State'],
        relation: RELATION_NAMES[r.rel] ?? r.attributes?.name ?? r.rel,
      };
    };
    const refs = rels.map((r) => ({ r, ref: ref(r) })).filter((x): x is { r: typeof rels[number]; ref: WorkItemRef } => x.ref !== null);

    const assigned = f['System.AssignedTo'];
    return {
      id: wi.id,
      type: f['System.WorkItemType'] ?? 'User Story',
      title: f['System.Title'] ?? '',
      description: htmlToText(f['System.Description']),
      acceptanceCriteria: htmlToText(f['Microsoft.VSTS.Common.AcceptanceCriteria']),
      assignedTo: typeof assigned === 'object' && assigned ? (assigned.displayName ?? null) : (assigned ?? null),
      state: f['System.State'] ?? null,
      priority: typeof f['Microsoft.VSTS.Common.Priority'] === 'number' ? f['Microsoft.VSTS.Common.Priority'] : null,
      tags: String(f['System.Tags'] ?? '')
        .split(';')
        .map((t) => t.trim())
        .filter(Boolean),
      areaPath: f['System.AreaPath'] ?? null,
      iterationPath: f['System.IterationPath'] ?? null,
      url: wi._links?.html?.href ?? `${this.client.orgUrl}/${encodeURIComponent(this.client.project)}/_workitems/edit/${wi.id}`,
      parent: refs.find((x) => x.r.rel === LINK.parent)?.ref ?? null,
      children: refs.filter((x) => x.r.rel === LINK.child).map((x) => x.ref),
      related: refs.filter((x) => x.r.rel !== LINK.parent && x.r.rel !== LINK.child && x.ref.type !== 'Bug' && x.ref.type !== 'Test Case').map((x) => x.ref),
      bugs: refs.filter((x) => x.ref.type === 'Bug').map((x) => x.ref),
      testCases: refs.filter((x) => x.ref.type === 'Test Case' || x.r.rel === LINK.testedBy).map((x) => x.ref),
    };
  }

  /**
   * Existing test coverage: test cases linked to the story ("Tested By") plus test cases found by a title
   * keyword search in the same area path (so similar coverage written for other stories is also found).
   */
  async getExistingTestCases(story: UserStory, opts: { searchKeywords?: string[]; maxSearch?: number } = {}): Promise<ExistingTestCase[]> {
    const linkedIds = story.testCases.map((t) => t.id);
    const found = new Map<number, ExistingTestCase['source']>();
    for (const id of linkedIds) found.set(id, 'linked');

    const keywords = (opts.searchKeywords ?? []).filter((k) => /^[\p{L}\p{N} -]{3,40}$/u.test(k)).slice(0, 4);
    if (keywords.length) {
      const words = keywords.map((k) => `[System.Title] CONTAINS WORDS '${k.replace(/'/g, "''")}'`).join(' OR ');
      const area = story.areaPath ? ` AND [System.AreaPath] UNDER '${story.areaPath.replace(/'/g, "''")}'` : '';
      const ids = await this.wiql(
        `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] = 'Test Case' AND [System.State] <> 'Closed'${area} AND (${words}) ORDER BY [System.ChangedDate] DESC`,
        opts.maxSearch ?? 50,
      );
      for (const id of ids) if (!found.has(id)) found.set(id, 'search');
    }
    if (found.size === 0) return [];
    const items = await this.getWorkItemsBatch(
      [...found.keys()],
      ['System.Id', 'System.Title', 'System.State', 'System.AreaPath', 'Microsoft.VSTS.TCM.Steps', 'Microsoft.VSTS.TCM.AutomationStatus', 'Microsoft.VSTS.TCM.AutomatedTestName', 'System.WorkItemType'],
    );
    return items
      .filter((i) => i.fields['System.WorkItemType'] === 'Test Case')
      .map((i) => ({
        id: i.id,
        title: i.fields['System.Title'] ?? '',
        state: i.fields['System.State'] ?? null,
        steps: parseStepsXml(i.fields['Microsoft.VSTS.TCM.Steps']),
        automationStatus: i.fields['Microsoft.VSTS.TCM.AutomationStatus'] ?? null,
        automatedTestName: i.fields['Microsoft.VSTS.TCM.AutomatedTestName'] ?? null,
        areaPath: i.fields['System.AreaPath'] ?? null,
        source: found.get(i.id) ?? 'search',
      }));
  }

  /** Test suites (in any plan) that contain a test case. */
  async getSuitesForTestCase(testCaseId: number): Promise<{ id: number; name: string; planId: number | null }[]> {
    try {
      const res = await this.client.request<{ value: { id: number; name: string; plan?: { id: number } }[] }>('_apis/testplan/suites', {
        query: { testCaseId },
      });
      return res.value.map((s) => ({ id: s.id, name: s.name, planId: s.plan?.id ?? null }));
    } catch (err) {
      if (err instanceof AzureDevOpsError && err.code === 'NOT_FOUND') return [];
      throw err;
    }
  }

  // ---------------------------------------------------------------- writes: guard

  private assertWritable(operation: string) {
    if (!this.write.writeEnabled) {
      throw new AzureDevOpsError(
        `Azure DevOps is read-only (AZURE_DEVOPS_WRITE_ENABLED is not true); "${operation}" was not performed.`,
        null,
        'WRITE_DISABLED',
      );
    }
  }

  // ---------------------------------------------------------------- test plans and suites

  async listTestPlans(): Promise<TestPlan[]> {
    const out: TestPlan[] = [];
    let token: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = await this.client.request<{ value: TestPlan[]; continuationToken?: string }>('_apis/testplan/plans', {
        query: { filterActivePlans: true, continuationToken: token },
      });
      out.push(...res.value);
      token = res.continuationToken;
      if (!token) break;
    }
    return out;
  }

  async getTestPlan(planId: number): Promise<TestPlan> {
    return this.client.request<TestPlan>(`_apis/testplan/plans/${planId}`);
  }

  async createTestPlan(name: string): Promise<TestPlan> {
    this.assertWritable('create test plan');
    return this.client.request<TestPlan>('_apis/testplan/plans', {
      method: 'POST',
      body: {
        name,
        areaPath: this.write.areaPath ?? undefined,
        iteration: this.write.iterationPath ?? undefined,
        description: 'Created by AeliusCase AI QA Platform',
      },
    });
  }

  async listSuites(planId: number): Promise<TestSuite[]> {
    const res = await this.client.request<{ value: TestSuite[] }>(`_apis/testplan/Plans/${planId}/suites`);
    return res.value;
  }

  /** Finds the requirement-based suite for the story in the plan, or creates it under the plan's root suite. */
  async getOrCreateRequirementSuite(plan: TestPlan, storyId: number): Promise<{ suite: TestSuite; created: boolean }> {
    const suites = await this.listSuites(plan.id);
    const existing = suites.find((s) => s.suiteType?.toLowerCase() === 'requirementtestsuite' && s.requirementId === storyId);
    if (existing) return { suite: existing, created: false };
    this.assertWritable('create requirement test suite');
    const rootId = plan.rootSuite?.id ?? suites.find((s) => !s.parentSuite)?.id;
    if (!rootId) throw new AzureDevOpsError(`Test plan ${plan.id} has no root suite`, null, 'BAD_REQUEST');
    const suite = await this.client.request<TestSuite>(`_apis/testplan/Plans/${plan.id}/suites`, {
      method: 'POST',
      body: { suiteType: 'requirementTestSuite', requirementId: storyId, parentSuite: { id: rootId } },
    });
    return { suite, created: true };
  }

  async listSuiteTestCaseIds(planId: number, suiteId: number): Promise<number[]> {
    const res = await this.client.request<{ value: { workItem: { id: number } }[] }>(`_apis/testplan/Plans/${planId}/Suites/${suiteId}/TestCase`);
    return res.value.map((v) => v.workItem.id);
  }

  /** Adds test cases to a suite explicitly (creating a test case never adds it to a plan by itself). */
  async addTestCasesToSuite(planId: number, suiteId: number, testCaseIds: number[]): Promise<number[]> {
    const present = new Set(await this.listSuiteTestCaseIds(planId, suiteId));
    const toAdd = testCaseIds.filter((id) => !present.has(id));
    if (toAdd.length === 0) return [];
    this.assertWritable('add test cases to suite');
    await this.client.request(`_apis/testplan/Plans/${planId}/Suites/${suiteId}/TestCase`, {
      method: 'POST',
      body: toAdd.map((id) => ({ workItem: { id } })),
    });
    return toAdd;
  }

  // ---------------------------------------------------------------- test cases

  /** Looks for an existing test case with exactly this title tested-by the story (duplicate prevention). */
  async findTestCaseByTitle(storyId: number, title: string): Promise<number | null> {
    const ids = await this.wiql(
      `SELECT [System.Id] FROM WorkItemLinks WHERE ([Source].[System.Id] = ${storyId}) AND ([System.Links.LinkType] = '${LINK.testedBy}') AND ([Target].[System.WorkItemType] = 'Test Case') AND ([Target].[System.Title] = '${title.replace(/'/g, "''")}') MODE (MustContain)`,
      20,
    ).catch(() => [] as number[]);
    return ids.find((id) => id !== storyId) ?? null;
  }

  async createTestCase(input: {
    storyId: number;
    title: string;
    description: string;
    preconditions: string[];
    testData: string[];
    steps: TestStep[];
    priority: number;
    tags: string[];
  }): Promise<number> {
    this.assertWritable('create test case');
    const descriptionHtml = [
      input.description ? `<div>${escapeHtml(input.description)}</div>` : '',
      input.preconditions.length ? `<div><b>Preconditions</b></div><ul>${input.preconditions.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>` : '',
      input.testData.length ? `<div><b>Test data</b></div><ul>${input.testData.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>` : '',
      '<div><i>Generated by AeliusCase AI QA Platform and approved by QA.</i></div>',
    ].join('');
    const ops: JsonPatchOp[] = [
      { op: 'add', path: '/fields/System.Title', value: input.title.slice(0, 255) },
      { op: 'add', path: '/fields/System.Description', value: descriptionHtml },
      { op: 'add', path: '/fields/Microsoft.VSTS.TCM.Steps', value: buildStepsXml(input.steps) },
      { op: 'add', path: '/fields/Microsoft.VSTS.Common.Priority', value: input.priority },
      { op: 'add', path: '/fields/System.Tags', value: input.tags.join('; ') },
      { op: 'add', path: '/relations/-', value: { rel: LINK.tests, url: this.client.workItemApiUrl(input.storyId), attributes: { comment: 'Generated regression coverage' } } },
    ];
    if (this.write.areaPath) ops.push({ op: 'add', path: '/fields/System.AreaPath', value: this.write.areaPath });
    if (this.write.iterationPath) ops.push({ op: 'add', path: '/fields/System.IterationPath', value: this.write.iterationPath });
    const wi = await this.client.request<WorkItem>(`_apis/wit/workitems/${encodeURIComponent('$Test Case')}`, {
      method: 'POST',
      body: ops,
      contentType: 'application/json-patch+json',
    });
    return wi.id;
  }

  /** Ensures a "Tests" link from the test case to the story exists (keeps existing relations untouched). */
  async ensureTestsLink(testCaseId: number, storyId: number): Promise<boolean> {
    const wi = await this.getWorkItem(testCaseId);
    const has = (wi.relations ?? []).some((r) => r.rel === LINK.tests && idFromUrl(r.url) === storyId);
    if (has) return false;
    this.assertWritable('link test case to user story');
    await this.client.request(`_apis/wit/workitems/${testCaseId}`, {
      method: 'PATCH',
      body: [{ op: 'add', path: '/relations/-', value: { rel: LINK.tests, url: this.client.workItemApiUrl(storyId) } }],
      contentType: 'application/json-patch+json',
    });
    return true;
  }

  /**
   * Associates an automated test with a test case (the "Associated Automation" tab). This is separate from
   * publishing results: it sets the AutomatedTest* fields, which makes Azure DevOps report the case as Automated.
   */
  async associateAutomation(testCaseId: number, a: AutomationAssociation): Promise<void> {
    this.assertWritable('associate automation');
    const ops: JsonPatchOp[] = [
      { op: 'add', path: '/fields/Microsoft.VSTS.TCM.AutomatedTestName', value: a.automatedTestName.slice(0, 255) },
      { op: 'add', path: '/fields/Microsoft.VSTS.TCM.AutomatedTestStorage', value: a.automatedTestStorage.slice(0, 255) },
      { op: 'add', path: '/fields/Microsoft.VSTS.TCM.AutomatedTestId', value: a.automatedTestId },
      { op: 'add', path: '/fields/Microsoft.VSTS.TCM.AutomatedTestType', value: a.automatedTestType },
    ];
    await this.client.request(`_apis/wit/workitems/${testCaseId}`, { method: 'PATCH', body: ops, contentType: 'application/json-patch+json' });
  }

  // ---------------------------------------------------------------- test runs (results publishing)

  async getTestPoints(planId: number, suiteId: number, testCaseId: number): Promise<{ id: number }[]> {
    const res = await this.client.request<{ value: { id: number; testCaseReference?: { id: number } }[] }>(
      `_apis/testplan/Plans/${planId}/Suites/${suiteId}/TestPoint`,
      { query: { testCaseId } },
    );
    return res.value.filter((p) => !p.testCaseReference || p.testCaseReference.id === testCaseId);
  }

  async createTestRun(input: { name: string; planId: number; pointIds: number[] }): Promise<{ id: number; webAccessUrl?: string }> {
    this.assertWritable('create test run');
    return this.client.request('_apis/test/runs', {
      method: 'POST',
      body: { name: input.name, plan: { id: String(input.planId) }, pointIds: input.pointIds, automated: true, state: 'InProgress' },
    });
  }

  async getRunResults(runId: number): Promise<{ id: number; testCase?: { id: string }; testPoint?: { id: string } }[]> {
    const res = await this.client.request<{ value: any[] }>(`_apis/test/Runs/${runId}/results`, { query: { $top: 1000 } });
    return res.value;
  }

  async updateRunResults(
    runId: number,
    results: { id: number; outcome: 'Passed' | 'Failed' | 'NotExecuted' | 'Blocked'; durationInMs: number; errorMessage?: string; comment?: string; automatedTestName?: string }[],
  ): Promise<void> {
    this.assertWritable('update test results');
    await this.client.request(`_apis/test/Runs/${runId}/results`, {
      method: 'PATCH',
      body: results.map((r) => ({ ...r, state: 'Completed' })),
    });
  }

  async completeTestRun(runId: number, comment: string): Promise<void> {
    this.assertWritable('complete test run');
    await this.client.request(`_apis/test/runs/${runId}`, { method: 'PATCH', body: { state: 'Completed', comment } });
  }

  async attachToTestResult(runId: number, resultId: number, fileName: string, content: Buffer, comment: string): Promise<void> {
    this.assertWritable('attach evidence to test result');
    await this.client.request(`_apis/test/Runs/${runId}/Results/${resultId}/attachments`, {
      method: 'POST',
      body: { stream: content.toString('base64'), fileName, comment, attachmentType: 'GeneralAttachment' },
    });
  }

  // ---------------------------------------------------------------- bugs

  async uploadAttachment(fileName: string, content: Buffer): Promise<string> {
    this.assertWritable('upload attachment');
    const res = await this.client.request<{ url: string }>('_apis/wit/attachments', {
      method: 'POST',
      rawBody: content,
      contentType: 'application/octet-stream',
      query: { fileName },
    });
    return res.url;
  }

  private bugFieldCache: { at: number; value: { severity: string[]; priority: string[] } } | null = null;

  /** Allowed Severity and Priority values of the project's Bug type (they differ by process). Cached for 10 minutes. */
  async bugFieldOptions(): Promise<{ severity: string[]; priority: string[] }> {
    if (this.bugFieldCache && Date.now() - this.bugFieldCache.at < 600_000) return this.bugFieldCache.value;
    const allowed = async (ref: string) =>
      (await this.client.request<{ allowedValues?: string[] }>(`_apis/wit/workitemtypes/Bug/fields/${ref}`, { query: { $expand: 'allowedValues' } })).allowedValues ?? [];
    const value = { severity: await allowed('Microsoft.VSTS.Common.Severity'), priority: await allowed('Microsoft.VSTS.Common.Priority') };
    this.bugFieldCache = { at: Date.now(), value };
    return value;
  }

  /**
   * Bugs in the project whose title contains ALL the given words (read-only; newest first), to spot duplicates before a
   * new bug is drafted. Words are limited to letters, digits and dashes so they cannot change the WIQL query.
   */
  async searchBugs(words: string[], top = 10): Promise<{ id: number; title: string; state: string; createdDate: string | null }[]> {
    const clean = [...new Set(words.map((w) => w.replace(/[^\p{L}\p{N}-]/gu, '')).filter((w) => w.length >= 3))].slice(0, 6);
    if (!clean.length) return [];
    const where = clean.map((w) => `[System.Title] CONTAINS '${w}'`).join(' AND ');
    const ids = await this.wiql(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] = 'Bug' AND ${where} ORDER BY [System.CreatedDate] DESC`, top);
    if (!ids.length) return [];
    const items = await this.getWorkItemsBatch(ids, ['System.Id', 'System.Title', 'System.State', 'System.CreatedDate']);
    return items.map((w) => ({ id: w.id, title: String(w.fields['System.Title'] ?? ''), state: String(w.fields['System.State'] ?? ''), createdDate: (w.fields['System.CreatedDate'] as string | undefined) ?? null }));
  }

  async findOpenBugByTitle(title: string): Promise<number | null> {
    const ids = await this.wiql(
      `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.WorkItemType] = 'Bug' AND [System.State] NOT IN ('Closed','Done','Removed','Resolved') AND [System.Title] = '${title.replace(/'/g, "''")}'`,
      5,
    );
    return ids[0] ?? null;
  }

  async createBug(input: {
    title: string;
    reproSteps: string[];
    expectedResult: string;
    actualResult: string;
    severity: string;
    priority: number;
    environment: string;
    storyId: number | null;
    testCaseAdoId: number | null;
    attachmentUrls: { url: string; name: string }[];
    extraInfo?: string;
  }): Promise<number> {
    this.assertWritable('create bug');
    // "Precondition: …" lines become their own list; the failed action ("<-- fails here") is shown in red.
    const pre = input.reproSteps.filter((x) => /^precondition:\s*/i.test(x)).map((x) => x.replace(/^precondition:\s*/i, ''));
    const desc = input.reproSteps.filter((x) => /^description:\s*/i.test(x)).map((x) => x.replace(/^description:\s*/i, ''));
    const act = input.reproSteps.filter((x) => !/^(precondition|description):\s*/i.test(x));
    const stepHtml = (x: string) => {
      const failed = x.includes('<-- fails here');
      const text = escapeHtml(x.replace(/\s*<-- fails here.*$/, ''));
      return failed ? `<li><span style="color:#c00"><b>${text}</b> &larr; fails here</span></li>` : `<li>${text}</li>`;
    };
    const repro = [
      desc.length ? `<div><b>Description</b></div>${desc.map((x) => textToHtml(x)).join('')}` : '',
      pre.length ? `<div><b>Preconditions</b></div><ul>${pre.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : '',
      '<div><b>Steps to reproduce</b></div>',
      `<ol>${act.map(stepHtml).join('')}</ol>`,
      `<div><b>Expected result</b></div>${textToHtml(input.expectedResult)}`,
      `<div><b>Actual result</b></div>${textToHtml(input.actualResult)}`,
      `<div><b>Environment</b>: ${escapeHtml(input.environment)}</div>`,
      input.extraInfo ? `<div>${textToHtml(input.extraInfo)}</div>` : '',
      '<div><i>Drafted by AeliusCase AI QA Platform (AI failure analysis) and verified by QA before publishing.</i></div>',
    ].join('');
    const ops: JsonPatchOp[] = [
      { op: 'add', path: '/fields/System.Title', value: input.title.slice(0, 255) },
      { op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: repro },
      { op: 'add', path: '/fields/Microsoft.VSTS.Common.Severity', value: input.severity },
      { op: 'add', path: '/fields/Microsoft.VSTS.Common.Priority', value: input.priority },
      { op: 'add', path: '/fields/System.Tags', value: 'AQA; AI-Detected; Regression' },
    ];
    if (this.write.areaPath) ops.push({ op: 'add', path: '/fields/System.AreaPath', value: this.write.areaPath });
    if (this.write.iterationPath) ops.push({ op: 'add', path: '/fields/System.IterationPath', value: this.write.iterationPath });
    // The bug is created as a CHILD of the user story it was found in (the story is its parent).
    if (input.storyId) ops.push({ op: 'add', path: '/relations/-', value: { rel: LINK.parent, url: this.client.workItemApiUrl(input.storyId), attributes: { comment: 'Defect found by AeliusCase AI QA regression' } } });
    if (input.testCaseAdoId) ops.push({ op: 'add', path: '/relations/-', value: { rel: LINK.testedBy, url: this.client.workItemApiUrl(input.testCaseAdoId) } });
    for (const a of input.attachmentUrls) {
      ops.push({ op: 'add', path: '/relations/-', value: { rel: LINK.attachedFile, url: a.url, attributes: { comment: a.name } } });
    }
    const wi = await this.client.request<WorkItem>(`_apis/wit/workitems/${encodeURIComponent('$Bug')}`, {
      method: 'POST',
      body: ops,
      contentType: 'application/json-patch+json',
    });
    return wi.id;
  }
}

export function idFromUrl(url: string): number | null {
  const m = url.match(/\/workItems\/(\d+)$/i);
  return m ? Number.parseInt(m[1]!, 10) : null;
}
