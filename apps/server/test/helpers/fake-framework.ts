import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';

/** A small trace.zip in Playwright's format: test steps, console, a failed request and one screencast frame. */
export function buildFakeTrace(): Buffer {
  const zip = new AdmZip();
  const t = (o: unknown) => JSON.stringify(o);
  zip.addFile('test.trace', Buffer.from([
    t({ type: 'before', callId: 'pw:api@1', startTime: 1000, class: 'Test', method: 'pw:api', title: 'Navigate to "/dashboard"', params: { url: '/dashboard' } }),
    t({ type: 'after', callId: 'pw:api@1', endTime: 1500 }),
    t({ type: 'before', callId: 'pw:api@2', startTime: 1600, class: 'Test', method: 'pw:api', title: "Click getByRole('menuitem', { name: 'Recent Cases' })", params: { selector: 'internal:role=menuitem[name="Recent Cases"i]' } }),
    t({ type: 'after', callId: 'pw:api@2', endTime: 1900 }),
    t({ type: 'before', callId: 'expect@3', startTime: 2000, class: 'Test', method: 'expect', title: 'Expect "toHaveText"', params: {} }),
    t({ type: 'after', callId: 'expect@3', endTime: 7000, error: { message: 'Error: expect(locator).toHaveText(expected) failed' } }),
    t({ type: 'error', message: 'Error: expect(locator).toHaveText(expected) failed' }),
  ].join('\n')));
  zip.addFile('0-trace.trace', Buffer.from([
    t({ type: 'console', messageType: 'error', text: "WebSocket connection to 'wss://uatapi.example/api/hubs/chat?id=1&access_token=SECRETTOKEN123' failed", time: 1700 }),
    t({ type: 'console', messageType: 'log', text: 'app started', time: 1100 }),
    t({ type: 'screencast-frame', pageId: 'p1', sha1: 'frame-1.jpeg', width: 1280, height: 720, timestamp: 6900 }),
  ].join('\n')));
  zip.addFile('0-trace.network', Buffer.from([
    t({ type: 'resource-snapshot', snapshot: { request: { method: 'GET', url: 'https://uatapi.example/api/MailInbox/X?token=abc' }, response: { status: 500, statusText: 'Internal Server Error' }, _monotonicTime: 1.8 } }),
    t({ type: 'resource-snapshot', snapshot: { request: { method: 'GET', url: 'https://uatapi.example/api/ok' }, response: { status: 200, statusText: 'OK' } } }),
  ].join('\n')));
  zip.addFile('resources/frame-1.jpeg', Buffer.from('ffd8ffe000104a464946', 'hex'));
  return zip.toBuffer();
}

/**
 * Creates a throw-away regression framework on disk that looks like the real AeliusCase pack (CommonJS page
 * objects, tests/utils, data, .env.uat) and has a stand-in `@playwright/test/cli.js`. The stand-in answers
 * `test --list --reporter=json` and, for a run, writes a Playwright-format JSON report (one pass, one fail with a
 * screenshot) to PLAYWRIGHT_JSON_OUTPUT_FILE. It records its arguments and environment for assertions.
 */
export function createFakeFramework(opts: { baseUrl?: string } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aqa-fake-fw-'));
  const w = (rel: string, content: string) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  };
  w('package.json', JSON.stringify({ name: 'fake-regression', devDependencies: { '@playwright/test': '^1.57.0' } }));
  w('playwright.config.js', 'module.exports = { testDir: "./tests" };');
  w('.env.uat', `BASE_URL=${opts.baseUrl ?? 'https://uat.aeliuscase.example'}\nTEST_USERNAME=automation.user@example.com\nTEST_PASSWORD=SuperSecret!Pass123\n`);
  w('.env.prod', 'BASE_URL=https://app.aeliuscase.example\n');
  w('pages/BasePage.js', 'class BasePage {\n    constructor(page) { this.page = page; }\n    async waitForAPIResponse(apiUrl) {\n    }\n}\nmodule.exports = { BasePage };\n');
  w('pages/Menu.js', "class Menu {\n    constructor(page) { this.page = page; }\n    async navigate(menu, subMenu) {\n    }\n    async searchForCase(caseNo) {\n    }\n}\nmodule.exports = { Menu };\n");
  w('pages/components/NoteForm.js', 'class NoteForm {\n    constructor(page) { this.page = page; }\n    async fillNoteForm(text) {\n    }\n    async saveNewNote() {\n    }\n    async verifyNoteListed(text) {\n    }\n}\nmodule.exports = { NoteForm };\n');
  w('config/caseTypeProfiles.js', "const caseTypeProfiles = {\n    wcab: {\n        key: 'wcab',\n        tag: 'WCAB',\n        label: 'WCAB',\n    },\n};\nmodule.exports = { caseTypeProfiles };\n");
  w('config/routes.js', "module.exports = {\n    dashboard: '/dashboard',\n};\n");
  w('data/noteData.json', JSON.stringify({ caseNo: 'AE00147', Description: 'Automation note' }));
  w('tests/utils/noteSetup.js', '// Removes, after each test, exactly the notes that test saved\nconst noteTracker = () => ({});\nmodule.exports = { noteTracker };\n');
  w('tests/case/notes/createNote.spec.js', "const { test } = require('@playwright/test');\ntest.describe('Create Note', () => {\n    test('Create Note From Case Dashboard', async ({ page }) => {});\n});\n");
  w('node_modules/@playwright/test/package.json', JSON.stringify({ name: '@playwright/test', version: '1.57.0' }));
  w('node_modules/@playwright/test/cli.js', FAKE_CLI);
  fs.mkdirSync(path.join(root, 'fixtures'), { recursive: true });
  fs.writeFileSync(path.join(root, 'fixtures', 'trace.zip'), buildFakeTrace());
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const FAKE_CLI = String.raw`
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(process.cwd(), 'fake-cli-calls.jsonl'), JSON.stringify({ args, env: { ENV: process.env.ENV, CI: process.env.CI ?? null, hasPat: Object.keys(process.env).some((k) => k.startsWith('AZURE_DEVOPS_')), hasAnthropic: Object.keys(process.env).some((k) => k.startsWith('ANTHROPIC_')) } }) + '\n');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.spec.js') ? [path.relative(process.cwd(), path.join(d, e.name)).split(path.sep).join('/')] : []));
const named = args.filter((a) => a.endsWith('.spec.js'));
// Like Playwright: without spec arguments, every spec under tests/ is considered (then filtered by --grep).
const files = named.length ? named : walk(path.join(process.cwd(), 'tests'));
const tests = [];
for (const f of files) {
  const src = fs.readFileSync(path.join(process.cwd(), f), 'utf8');
  const re = /test\(\s*'(\[AQA-(\d+)\][^']*)'/g;
  let m;
  while ((m = re.exec(src))) tests.push({ file: f, title: m[1], id: m[2] });
}
const rel = (f) => f.replace(/^tests\//, '');
if (args.includes('--list')) {
  const suites = files.map((f) => ({ title: rel(f), file: rel(f), specs: tests.filter((t) => t.file === f).map((t) => ({ title: t.title, file: rel(f), id: 'id-' + t.id, tests: [] })), suites: [] }));
  // Like the real pack: dotenv prints a start-up tip (which can contain braces) before the JSON report.
  process.stdout.write("[dotenv@17.2.3] injecting env (3) from .env.uat -- tip: enable debug logging with { debug: true }\n");
  process.stdout.write(JSON.stringify({ suites, errors: [] }, null, 2));
  process.exit(0);
}
// Optional test control (fake-outcomes.json in the pack root): {"crash": true} ends the run without a report (Blocked);
// {"outcomes": {"<AQA id>": "passed" | "failed" | "timedOut" | "skipped" | "omit"}} sets one attempt's outcome per test
// ("omit": not in the report, i.e. Not Run).
const controlFile = path.join(process.cwd(), 'fake-outcomes.json');
const control = fs.existsSync(controlFile) ? JSON.parse(fs.readFileSync(controlFile, 'utf8')) : null;
if (control && control.crash) {
  console.log('Error: global setup failed: login page did not load');
  process.exit(1);
}
const outArg = args.find((a) => a.startsWith('--output='));
const outDir = outArg ? outArg.slice('--output='.length) : path.join(process.cwd(), 'test-results');
fs.mkdirSync(outDir, { recursive: true });
// Retries requested (--retries=N): the FIRST test fails once and passes on retry (flaky); otherwise the last test
// fails (when there is more than one). Every attempt gets real-format evidence: video, a trace zip (copied from the
// fixture), and for failed attempts a full-page screenshot and the error-context page snapshot.
const retriesArg = args.find((a) => a.startsWith('--retries='));
const retries = retriesArg ? Number(retriesArg.split('=')[1]) : 0;
const fixtureTrace = path.join(process.cwd(), 'fixtures', 'trace.zip');
const evidence = (dir, failed) => {
  fs.mkdirSync(dir, { recursive: true });
  const list = [];
  const video = path.join(dir, 'video.webm');
  fs.writeFileSync(video, Buffer.alloc(4096, 1));
  list.push({ name: 'video', contentType: 'video/webm', path: video });
  if (fs.existsSync(fixtureTrace)) {
    const trace = path.join(dir, 'trace.zip');
    fs.copyFileSync(fixtureTrace, trace);
    list.push({ name: 'trace', contentType: 'application/zip', path: trace });
  }
  if (failed) {
    const shot = path.join(dir, 'test-failed-1.png');
    fs.writeFileSync(shot, Buffer.from('89504e470d0a1a0a', 'hex'));
    list.push({ name: 'screenshot', contentType: 'image/png', path: shot });
    const ec = path.join(dir, 'error-context.md');
    fs.writeFileSync(ec, '# Page snapshot\n- table:\n  - columnheader "Case"\n  - cell "(last view: 12/16/2026 07:10 AM)"\n');
    list.push({ name: 'error-context', contentType: 'text/markdown', path: ec });
  }
  return list;
};
const FAIL_MSG = "Error: expect(locator).toHaveText(expected) failed\n\nExpected: \"Character limit exceeded\"\nReceived: \"\"\nTimeout: 5000ms\n  - waiting for getByText('Character limit exceeded')";
const forced = (t) => (control && control.outcomes ? control.outcomes[t.id] : undefined);
const specs = tests.filter((t) => forced(t) !== 'omit').map((t, i) => {
  const f = forced(t);
  if (f) {
    const bad = f === 'failed' || f === 'timedOut';
    const dir = path.join(outDir, 'test-' + t.id + '-' + f);
    console.log((bad ? '  x ' : '  ok ') + t.title + ' (' + f + ')');
    return {
      title: t.title, file: rel(t.file), line: 5, id: 'id-' + t.id, tags: ['@aqa'],
      tests: [{ status: bad ? 'unexpected' : f === 'skipped' ? 'skipped' : 'expected', projectName: 'chromium', annotations: [{ type: 'aqa-test-case', description: t.id }], results: [{
        status: f, duration: 900, retry: 0, startTime: new Date().toISOString(), stdout: [], stderr: [], attachments: f === 'skipped' ? [] : evidence(dir, bad),
        error: bad ? { message: f === 'timedOut' ? 'Test timeout of 100000ms exceeded.' : FAIL_MSG, stack: 'at us.spec.js:20:5' } : undefined,
      }] }],
    };
  }
  const flaky = retries > 0 && i === 0;
  const failed = !flaky && i === tests.length - 1 && tests.length > 1;
  const attemptsCount = flaky ? 2 : failed ? 1 + retries : 1;
  const results = [];
  for (let k = 0; k < attemptsCount; k++) {
    const attemptFailed = flaky ? k === 0 : failed;
    const dir = path.join(outDir, 'test-' + t.id + (k ? '-retry' + k : ''));
    results.push({
      status: attemptFailed ? 'failed' : 'passed', duration: 1200, retry: k, startTime: new Date(Date.now() - (attemptsCount - k) * 2000).toISOString(),
      stdout: [{ text: 'attempt ' + (k + 1) + ' of ' + t.title + '\n' }], stderr: [], attachments: evidence(dir, attemptFailed),
      error: attemptFailed ? { message: FAIL_MSG, stack: 'at us.spec.js:20:5' } : undefined,
      errorLocation: attemptFailed ? { file: path.join(process.cwd(), t.file), line: 20, column: 5 } : undefined,
    });
  }
  console.log((failed ? '  x ' : flaky ? '  ~ ' : '  ok ') + t.title);
  return {
    title: t.title, file: rel(t.file), line: 5, id: 'id-' + t.id, tags: ['@aqa'],
    tests: [{ status: flaky ? 'flaky' : failed ? 'unexpected' : 'expected', projectName: 'chromium', annotations: [{ type: 'aqa-test-case', description: t.id }], results }],
  };
});
const report = { config: {}, suites: [{ title: 'Describe', file: 'x', specs: [], suites: [{ title: '[US12345] story', specs, suites: [] }] }], errors: [], stats: { expected: specs.length - 1, unexpected: 1, flaky: 0, skipped: 0, duration: 2400 } };
fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
fs.writeFileSync(process.env.PLAYWRIGHT_JUNIT_OUTPUT_FILE, '<testsuites/>');
console.log('done; password is ' + (process.env.TEST_PASSWORD || 'SuperSecret!Pass123'));
process.exit(1);
`;
