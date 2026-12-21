/**
 * In-memory fake of the Azure DevOps REST endpoints the platform uses. MOCKED: passing tests that use it prove
 * the platform's request/response handling, not connectivity to a real organisation.
 */

export const ORG = 'https://dev.azure.com/fake-org';
export const PROJECT = 'Aelius';
export const PAT = 'fake-pat-value-0123456789abcdef';

interface Wi {
  id: number;
  fields: Record<string, any>;
  relations: { rel: string; url: string; attributes?: any }[];
}

export class FakeAzureDevOps {
  workItems = new Map<number, Wi>();
  plans: { id: number; name: string; rootSuite: { id: number } }[] = [];
  suites: { id: number; planId: number; name: string; suiteType: string; requirementId?: number; parentSuite?: { id: number }; testCases: number[] }[] = [];
  runs: { id: number; planId: number; pointIds: number[]; state: string; results: any[]; attachments: any[] }[] = [];
  attachmentsUploaded: string[] = [];
  calls: { method: string; path: string; body: any; auth: string | null }[] = [];
  nextId = 5000;
  failAuth = false;

  constructor() {
    this.addWorkItem(12345, {
      'System.WorkItemType': 'User Story',
      'System.Title': 'Add character counter to case note description',
      'System.Description': '<div>As a paralegal I want to see how many characters remain when writing a <b>case note</b>.</div><div>The note form should show a counter.</div>',
      'Microsoft.VSTS.Common.AcceptanceCriteria': '<ul><li>The note form shows a character counter under the description field</li><li>The description cannot exceed 2000 characters and an error message is displayed</li><li>Saving a note with a valid description creates the note on the case</li></ul>',
      'System.AssignedTo': { displayName: 'Jane QA' },
      'System.State': 'Active',
      'Microsoft.VSTS.Common.Priority': 2,
      'System.Tags': 'Notes; UI',
      'System.AreaPath': 'Aelius\\Case',
      'System.IterationPath': 'Aelius\\Sprint 10',
    }, [
      { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${ORG}/_apis/wit/workItems/100` },
      { rel: 'System.LinkTypes.Related', url: `${ORG}/_apis/wit/workItems/200` },
      { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: `${ORG}/_apis/wit/workItems/300` },
    ]);
    this.addWorkItem(100, { 'System.WorkItemType': 'Feature', 'System.Title': 'Notes improvements', 'System.State': 'Active' }, []);
    this.addWorkItem(200, { 'System.WorkItemType': 'Bug', 'System.Title': 'Note description truncated', 'System.State': 'Closed' }, []);
    this.addWorkItem(300, {
      'System.WorkItemType': 'Test Case',
      'System.Title': 'Create case note from case dashboard',
      'System.State': 'Ready',
      'Microsoft.VSTS.TCM.Steps':
        '<steps id="0" last="3"><step id="2" type="ValidateStep"><parameterizedString isformatted="true">&lt;DIV&gt;&lt;P&gt;Open the case dashboard&lt;/P&gt;&lt;/DIV&gt;</parameterizedString><parameterizedString isformatted="true">&lt;DIV&gt;&lt;P&gt;Dashboard opens&lt;/P&gt;&lt;/DIV&gt;</parameterizedString><description/></step><step id="3" type="ValidateStep"><parameterizedString isformatted="true">&lt;P&gt;Add a note with a description and save&lt;/P&gt;</parameterizedString><parameterizedString isformatted="true">&lt;P&gt;The note is listed&lt;/P&gt;</parameterizedString><description/></step></steps>',
      'Microsoft.VSTS.TCM.AutomationStatus': 'Not Automated',
    }, [{ rel: 'Microsoft.VSTS.Common.TestedBy-Reverse', url: `${ORG}/_apis/wit/workItems/12345` }]);
  }

  addWorkItem(id: number, fields: Record<string, any>, relations: Wi['relations']) {
    this.workItems.set(id, { id, fields: { 'System.Id': id, ...fields }, relations });
  }

  private json(status: number, body: unknown) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  }

  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
    const rawBody = init?.body;
    let body: any = null;
    if (typeof rawBody === 'string') body = JSON.parse(rawBody);
    else if (rawBody instanceof Uint8Array) body = { bytes: rawBody.length };
    const p = decodeURIComponent(url.pathname).replace(/^\/fake-org/, '');
    this.calls.push({ method, path: p, body, auth });
    if (this.failAuth) return this.json(401, { message: 'TF400813: The user is not authorized to access this resource.' });
    if (auth !== `Basic ${Buffer.from(`:${PAT}`).toString('base64')}`) return this.json(401, { message: 'bad auth' });
    if (!url.searchParams.get('api-version')) return this.json(400, { message: 'api-version missing' });

    // ---- org level
    if (p === '/_apis/connectionData') return this.json(200, { authenticatedUser: { providerDisplayName: 'Automation QA' } });
    if (p === `/_apis/projects/${PROJECT}`) return this.json(200, { id: 'proj-guid', name: PROJECT });

    const proj = `/${PROJECT}`;
    if (!p.startsWith(proj)) return this.json(404, { message: 'not found' });
    const r = p.slice(proj.length);

    // ---- work item type fields: this project's process names severities like the real AeliusCase project
    const fieldMatch = r.match(/^\/_apis\/wit\/workitemtypes\/Bug\/fields\/([\w.]+)$/i);
    if (fieldMatch && method === 'GET') {
      const values: Record<string, string[]> = { 'Microsoft.VSTS.Common.Severity': ['1 - Critical', '2 - Major', '3 - Moderate', '4 - Minor'], 'Microsoft.VSTS.Common.Priority': ['1', '2', '3', '4'] };
      return this.json(200, { referenceName: fieldMatch[1], allowedValues: values[fieldMatch[1]!] ?? [] });
    }

    // ---- work items
    let m = r.match(/^\/_apis\/wit\/workitems\/(\d+)$/i);
    if (m && method === 'GET') {
      const wi = this.workItems.get(Number(m[1]));
      return wi ? this.json(200, { id: wi.id, fields: wi.fields, relations: wi.relations, _links: { html: { href: `${ORG}/${PROJECT}/_workitems/edit/${wi.id}` } } }) : this.json(404, { message: `TF401232: Work item ${m[1]} does not exist` });
    }
    if (m && method === 'PATCH') {
      const wi = this.workItems.get(Number(m[1]));
      if (!wi) return this.json(404, { message: 'nope' });
      this.applyPatch(wi, body);
      return this.json(200, wi);
    }
    if (r === '/_apis/wit/workitemsbatch' && method === 'POST') {
      const value = (body.ids as number[]).map((id) => this.workItems.get(id)).filter(Boolean).map((wi) => ({ id: wi!.id, fields: wi!.fields, relations: wi!.relations }));
      return this.json(200, { count: value.length, value });
    }
    m = r.match(/^\/_apis\/wit\/workitems\/\$(.+)$/i);
    if (m && method === 'POST') {
      const id = this.nextId++;
      const wi: Wi = { id, fields: { 'System.Id': id, 'System.WorkItemType': m[1] }, relations: [] };
      this.applyPatch(wi, body);
      this.workItems.set(id, wi);
      return this.json(200, wi);
    }
    if (r === '/_apis/wit/wiql' && method === 'POST') {
      const q: string = body.query;
      if (q.includes("WorkItemType] = 'Test Case'") && q.includes('CONTAINS WORDS')) return this.json(200, { workItems: [{ id: 300 }] });
      if (q.includes('WorkItemLinks')) {
        const title = q.match(/\[Target\]\.\[System\.Title\] = '([^']*)'/)?.[1];
        const hit = [...this.workItems.values()].find((w) => w.fields['System.WorkItemType'] === 'Test Case' && w.fields['System.Title'] === title);
        return this.json(200, { workItemRelations: [], workItems: hit ? [{ id: 12345 }, { id: hit.id }] : [{ id: 12345 }] });
      }
      if (q.includes("WorkItemType] = 'Bug'")) {
        const title = q.match(/\[System\.Title\] = '([^']*)'/)?.[1];
        const hit = [...this.workItems.values()].find((w) => w.fields['System.WorkItemType'] === 'Bug' && w.fields['System.Title'] === title && w.fields['System.State'] !== 'Closed');
        return this.json(200, { workItems: hit ? [{ id: hit.id }] : [] });
      }
      return this.json(200, { workItems: [{ id: 12345 }] });
    }
    if (r === '/_apis/wit/attachments' && method === 'POST') {
      const name = url.searchParams.get('fileName') ?? 'file';
      this.attachmentsUploaded.push(name);
      return this.json(201, { id: `att-${this.attachmentsUploaded.length}`, url: `${ORG}/_apis/wit/attachments/att-${this.attachmentsUploaded.length}?fileName=${name}` });
    }

    // ---- test plans
    if (r === '/_apis/testplan/plans' && method === 'GET') return this.json(200, { value: this.plans });
    if (r === '/_apis/testplan/plans' && method === 'POST') {
      const id = this.nextId++;
      const root = this.nextId++;
      const plan = { id, name: body.name, rootSuite: { id: root } };
      this.plans.push(plan);
      this.suites.push({ id: root, planId: id, name: body.name, suiteType: 'staticTestSuite', testCases: [] });
      return this.json(200, plan);
    }
    m = r.match(/^\/_apis\/testplan\/plans\/(\d+)$/i);
    if (m) {
      const plan = this.plans.find((x) => x.id === Number(m![1]));
      return plan ? this.json(200, plan) : this.json(404, { message: 'plan not found' });
    }
    m = r.match(/^\/_apis\/testplan\/Plans\/(\d+)\/suites$/i);
    if (m && method === 'GET') return this.json(200, { value: this.suites.filter((s) => s.planId === Number(m![1])).map(({ testCases, ...s }) => s) });
    if (m && method === 'POST') {
      const id = this.nextId++;
      const suite = { id, planId: Number(m[1]), name: `${body.requirementId} : story`, suiteType: body.suiteType, requirementId: body.requirementId, parentSuite: body.parentSuite, testCases: [] as number[] };
      this.suites.push(suite);
      return this.json(200, suite);
    }
    m = r.match(/^\/_apis\/testplan\/Plans\/(\d+)\/Suites\/(\d+)\/TestCase$/i);
    if (m) {
      const suite = this.suites.find((s) => s.id === Number(m![2]));
      if (!suite) return this.json(404, { message: 'suite' });
      if (method === 'POST') for (const x of body) if (!suite.testCases.includes(x.workItem.id)) suite.testCases.push(x.workItem.id);
      return this.json(200, { value: suite.testCases.map((id) => ({ workItem: { id } })) });
    }
    m = r.match(/^\/_apis\/testplan\/Plans\/(\d+)\/Suites\/(\d+)\/TestPoint$/i);
    if (m) {
      const suite = this.suites.find((s) => s.id === Number(m![2]));
      const tc = Number(url.searchParams.get('testCaseId'));
      return this.json(200, { value: suite?.testCases.includes(tc) ? [{ id: tc * 10, testCaseReference: { id: tc } }] : [] });
    }
    if (r === '/_apis/testplan/suites') return this.json(200, { value: [] });

    // ---- test runs
    if (r === '/_apis/test/runs' && method === 'POST') {
      const id = this.nextId++;
      const run = { id, planId: Number(body.plan.id), pointIds: body.pointIds, state: body.state, results: body.pointIds.map((pid: number, i: number) => ({ id: 100000 + i, testPoint: { id: String(pid) }, testCase: { id: String(pid / 10) } })), attachments: [] as any[] };
      this.runs.push(run);
      return this.json(200, { id, webAccessUrl: `${ORG}/${PROJECT}/_testManagement/runs?runId=${id}` });
    }
    m = r.match(/^\/_apis\/test\/Runs\/(\d+)\/results$/i);
    if (m) {
      const run = this.runs.find((x) => x.id === Number(m![1]))!;
      if (method === 'PATCH') for (const u of body) Object.assign(run.results.find((x: any) => x.id === u.id), u);
      return this.json(200, { value: run.results });
    }
    m = r.match(/^\/_apis\/test\/Runs\/(\d+)\/Results\/(\d+)\/attachments$/i);
    if (m) {
      this.runs.find((x) => x.id === Number(m![1]))!.attachments.push({ resultId: Number(m[2]), fileName: body.fileName });
      return this.json(200, { id: 1 });
    }
    m = r.match(/^\/_apis\/test\/runs\/(\d+)$/i);
    if (m && method === 'PATCH') {
      const run = this.runs.find((x) => x.id === Number(m![1]))!;
      run.state = body.state;
      return this.json(200, run);
    }
    return this.json(404, { message: `fake ADO: no route ${method} ${r}` });
  };

  private applyPatch(wi: Wi, ops: any[]) {
    for (const op of ops) {
      if (op.path === '/relations/-') wi.relations.push(op.value);
      else if (op.path.startsWith('/fields/')) wi.fields[op.path.slice(8)] = op.value;
    }
  }

  writes() {
    return this.calls.filter((c) => c.method !== 'GET' && !(c.method === 'POST' && /wiql|workitemsbatch/i.test(c.path)));
  }
}
