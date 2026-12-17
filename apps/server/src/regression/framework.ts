import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type { AppConfig } from '../config.js';
import { buildCatalog, type FrameworkCatalog, walk } from './catalog.js';
import { resolveInside, assertSafeRelative, toRelative } from '../security/paths.js';
import { registerSecret, redact } from '../security/redact.js';

/**
 * Integration interface to the separate Regression Automation Framework (REGRESSION_PROJECT_PATH).
 *
 * The platform never imports or edits the framework's code. It talks to it through:
 *   1. read-only inspection (catalogue, BASE_URL host of .env.<ENV> for the environment guard);
 *   2. controlled promotion of an approved, validated script into REGRESSION_GENERATED_DIR (only when
 *      REGRESSION_ALLOW_PROMOTION=true, never overwriting a file the platform did not write);
 *   3. the framework's own CLI: `playwright test --list` and `tools/ai-failure-analyzer/run-local.js`, with
 *      every report and artifact redirected to the platform's per-execution folder.
 */

export const GENERATED_MARKER = '@generated-by aeliuscase-ai-qa-platform';

export class RegressionError extends Error {
  constructor(
    message: string,
    readonly code: 'NOT_CONFIGURED' | 'NOT_FOUND' | 'ENV_BLOCKED' | 'PROMOTION_DISABLED' | 'OVERWRITE_REFUSED' | 'INVALID' | 'BUSY' | 'FAILED',
  ) {
    super(message);
    this.name = 'RegressionError';
  }
}

export interface FrameworkStatus {
  configured: boolean;
  path: string | null;
  exists: boolean;
  isPlaywrightProject: boolean;
  hasRunner: boolean;
  hasAnalyzer: boolean;
  playwrightInstalled: boolean;
  playwrightVersion: string | null;
  environments: string[];
  generatedDir: string;
  promotionEnabled: boolean;
  problems: string[];
}

export interface ExecuteOptions {
  env: string;
  specFiles: string[];
  grep?: string | null;
  /** Run with a visible browser (--headed). */
  headed?: boolean;
  runDir: string;
  timeoutMs: number;
  onOutput?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface ExecuteOutcome {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  junitFile: string;
  jsonFile: string;
  analysisFile: string;
  lastRunFile: string;
  outputDir: string;
  command: string;
}

export class RegressionFramework {
  private catalogCache: { at: number; catalog: FrameworkCatalog } | null = null;

  constructor(private readonly cfg: AppConfig['regression']) {}

  get root(): string {
    if (!this.cfg.projectPath) throw new RegressionError('REGRESSION_PROJECT_PATH is not set.', 'NOT_CONFIGURED');
    if (!fs.existsSync(this.cfg.projectPath)) throw new RegressionError(`REGRESSION_PROJECT_PATH does not exist: ${this.cfg.projectPath}`, 'NOT_FOUND');
    return this.cfg.projectPath;
  }

  status(): FrameworkStatus {
    const p = this.cfg.projectPath;
    const problems: string[] = [];
    const exists = Boolean(p && fs.existsSync(p));
    const has = (rel: string) => exists && fs.existsSync(path.join(p!, rel));
    if (!p) problems.push('REGRESSION_PROJECT_PATH is not set.');
    else if (!exists) problems.push(`REGRESSION_PROJECT_PATH does not exist: ${p}`);
    const isPlaywrightProject = has('playwright.config.js') || has('playwright.config.ts');
    if (exists && !isPlaywrightProject) problems.push('No playwright.config.js/ts found in the regression project.');
    const playwrightInstalled = has('node_modules/@playwright/test/package.json');
    if (exists && !playwrightInstalled) problems.push('@playwright/test is not installed in the regression project (run npm ci there).');
    let playwrightVersion: string | null = null;
    if (playwrightInstalled) {
      try {
        playwrightVersion = JSON.parse(fs.readFileSync(path.join(p!, 'node_modules/@playwright/test/package.json'), 'utf8')).version;
      } catch {
        /* unknown */
      }
    }
    const environments = exists
      ? fs.readdirSync(p!).map((f) => f.match(/^\.env\.([a-z0-9_-]+)$/i)?.[1]).filter((e): e is string => Boolean(e))
      : [];
    return {
      configured: Boolean(p),
      path: p,
      exists,
      isPlaywrightProject,
      hasRunner: has('tools/ai-failure-analyzer/run-local.js'),
      hasAnalyzer: has('tools/ai-failure-analyzer/cli.js'),
      playwrightInstalled,
      playwrightVersion,
      environments,
      generatedDir: this.cfg.generatedDir,
      promotionEnabled: this.cfg.allowPromotion,
      problems,
    };
  }

  /** Catalogue of the framework, cached for 60 seconds. */
  catalog(force = false): FrameworkCatalog {
    if (!force && this.catalogCache && Date.now() - this.catalogCache.at < 60_000) return this.catalogCache.catalog;
    const catalog = buildCatalog(this.root);
    this.catalogCache = { at: Date.now(), catalog };
    return catalog;
  }

  /** Reads a source file of the framework (pages/, tests/, config/ only) for prompts and validation. */
  readSource(rel: string): string {
    assertSafeRelative(rel);
    if (!/^(pages|tests|config)\//.test(rel.replace(/\\/g, '/')) || !/\.(js|ts|cjs|mjs)$/.test(rel)) {
      throw new RegressionError(`Source reads are limited to pages/, tests/ and config/ code files: ${rel}`, 'INVALID');
    }
    return fs.readFileSync(resolveInside(this.root, rel), 'utf8');
  }

  // ------------------------------------------------------------------ environment safety

  /**
   * Reads only BASE_URL from the framework's .env.<env> (never returned or logged in full) and registers the
   * framework's TEST_USERNAME / TEST_PASSWORD values with the redactor so they can never appear in output.
   */
  private readEnvFile(env: string): { baseUrlHost: string | null } {
    if (!/^[a-z0-9_-]{1,20}$/i.test(env)) throw new RegressionError(`Invalid environment name: ${env}`, 'ENV_BLOCKED');
    const file = path.join(this.root, `.env.${env}`);
    if (!fs.existsSync(file)) return { baseUrlHost: null };
    let baseUrlHost: string | null = null;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const value = m[2]!.replace(/^['"]|['"]$/g, '');
      if (m[1] === 'BASE_URL') {
        try {
          baseUrlHost = new URL(value).hostname.toLowerCase();
        } catch {
          baseUrlHost = null;
        }
      } else if (m[1] === 'TEST_USERNAME' || m[1] === 'TEST_PASSWORD') registerSecret(value);
    }
    return { baseUrlHost };
  }

  /**
   * Execution is allowed only when: the environment is in ALLOWED_EXECUTION_ENVS, its name does not look like
   * production, the framework has a .env.<env> with a BASE_URL, that host is listed in UAT_ALLOWED_HOSTS, and the
   * host matches no production pattern. Anything else blocks the run.
   */
  assertEnvironmentAllowed(env: string): { env: string; host: string } {
    const e = env.toLowerCase();
    if (!this.cfg.allowedEnvs.includes(e)) {
      throw new RegressionError(`Environment "${env}" is not in ALLOWED_EXECUTION_ENVS (${this.cfg.allowedEnvs.join(', ')}).`, 'ENV_BLOCKED');
    }
    if (this.cfg.productionHostPatterns.some((p) => e.includes(p))) {
      throw new RegressionError(`Environment "${env}" looks like production; execution refused.`, 'ENV_BLOCKED');
    }
    const { baseUrlHost } = this.readEnvFile(e);
    if (!baseUrlHost) throw new RegressionError(`The regression project has no usable BASE_URL in .env.${e}.`, 'ENV_BLOCKED');
    if (this.cfg.productionHostPatterns.some((p) => baseUrlHost.split(/[.-]/).includes(p))) {
      throw new RegressionError(`The BASE_URL host for "${e}" matches a production pattern; execution refused.`, 'ENV_BLOCKED');
    }
    if (this.cfg.uatAllowedHosts.length === 0) {
      throw new RegressionError('UAT_ALLOWED_HOSTS is empty: list the UAT host name(s) explicitly before any execution is allowed.', 'ENV_BLOCKED');
    }
    if (!this.cfg.uatAllowedHosts.includes(baseUrlHost)) {
      throw new RegressionError(`The BASE_URL host for "${e}" is not listed in UAT_ALLOWED_HOSTS; execution refused.`, 'ENV_BLOCKED');
    }
    return { env: e, host: baseUrlHost };
  }

  // ------------------------------------------------------------------ script promotion

  targetRelPath(storyId: number, fileName: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.spec\.js$/.test(fileName)) throw new RegressionError(`Invalid script file name: ${fileName}`, 'INVALID');
    const rel = `${this.cfg.generatedDir}/US${storyId}/${fileName}`;
    assertSafeRelative(rel);
    if (!rel.startsWith('tests/')) throw new RegressionError('REGRESSION_GENERATED_DIR must be inside tests/ (Playwright testDir).', 'INVALID');
    return rel;
  }

  /**
   * Writes an approved script into the framework. Refuses when promotion is disabled, or when the target exists
   * and was not written by the platform (no marker) or was edited since (hash mismatch with `previousHash`).
   */
  promote(relPath: string, code: string, previousHash: string | null): { absPath: string; overwritten: boolean } {
    if (!this.cfg.allowPromotion) {
      throw new RegressionError('Script promotion is disabled (REGRESSION_ALLOW_PROMOTION is not true). The script stays in staging.', 'PROMOTION_DISABLED');
    }
    if (!code.includes(GENERATED_MARKER)) throw new RegressionError('Only platform-generated scripts (with the generation marker) can be promoted.', 'INVALID');
    const abs = resolveInside(this.root, relPath);
    let overwritten = false;
    if (fs.existsSync(abs)) {
      const current = fs.readFileSync(abs, 'utf8');
      if (!current.includes(GENERATED_MARKER)) {
        throw new RegressionError(`Refusing to overwrite ${relPath}: it was not generated by the platform.`, 'OVERWRITE_REFUSED');
      }
      if (previousHash && sha256(current) !== previousHash) {
        throw new RegressionError(`Refusing to overwrite ${relPath}: it was changed in the regression project since it was promoted.`, 'OVERWRITE_REFUSED');
      }
      overwritten = true;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, code, 'utf8');
    return { absPath: abs, overwritten };
  }

  // ------------------------------------------------------------------ CLI: list and execute

  private playwrightCli(): string {
    const cli = path.join(this.root, 'node_modules', '@playwright', 'test', 'cli.js');
    if (!fs.existsSync(cli)) throw new RegressionError('@playwright/test is not installed in the regression project.', 'NOT_FOUND');
    return cli;
  }

  /** Environment for child processes: the platform's own secrets are never passed to the framework. */
  private childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    const blocked = /^(AZURE_DEVOPS_|ANTHROPIC_|APP_API_TOKEN|AI_|CLAUDE_CLI_PATH|UAT_ALLOWED_HOSTS|ALLOWED_EXECUTION_ENVS|REGRESSION_)/;
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !blocked.test(k)) env[k] = v;
    // Playwright reporter variables of the parent must not leak into the run.
    for (const k of Object.keys(env)) if (k.startsWith('PLAYWRIGHT_') || k === 'TEST_LOCAL_RESULTS' || k === 'TEST_LOCAL_OUT') delete env[k];
    return { ...env, ...extra };
  }

  /**
   * `playwright test --list --reporter=json` for the given spec files: proves Playwright can load them and
   * returns the resolved test titles. Global setup does not run when listing, so nothing reaches UAT.
   */
  async listTests(specFiles: string[], env: string): Promise<{ ok: boolean; titles: string[]; error: string | null }> {
    for (const f of specFiles) assertSafeRelative(f);
    const args = [this.playwrightCli(), 'test', '--list', '--reporter=json', ...specFiles.map(toPosix)];
    const res = await runProcess(process.execPath, args, { cwd: this.root, env: this.childEnv({ ENV: env }), timeoutMs: 120_000 });
    const titles: string[] = [];
    try {
      // Other output (e.g. dotenv's start-up tip, which can itself contain "{ ... }") may precede the report:
      // the JSON report is the first line that starts with "{".
      const start = res.stdout.search(/^\{/m);
      const json = JSON.parse(res.stdout.slice(start < 0 ? 0 : start));
      const visit = (suite: any, prefix: string[]) => {
        for (const spec of suite.specs ?? []) titles.push([...prefix, spec.title].filter(Boolean).join(' › '));
        for (const child of suite.suites ?? []) visit(child, [...prefix, child.title && !/\.spec\.(js|ts)$/.test(child.title) ? child.title : ''].filter(Boolean));
      };
      for (const s of json.suites ?? []) visit(s, []);
      const errors = (json.errors ?? []).map((e: any) => e.message ?? String(e));
      if (errors.length) return { ok: false, titles, error: redact(errors.join('\n')).slice(0, 4000) };
    } catch {
      return { ok: false, titles, error: redact(`${res.stderr}\n${res.stdout}`).slice(0, 4000) || `exit ${res.code}` };
    }
    return { ok: res.code === 0 && titles.length > 0, titles, error: res.code === 0 ? null : redact(res.stderr).slice(0, 4000) };
  }

  /** Runs the selected specs through the framework's own runner (Playwright + its AI failure analyzer). */
  async execute(opts: ExecuteOptions): Promise<ExecuteOutcome> {
    this.assertEnvironmentAllowed(opts.env);
    for (const f of opts.specFiles) {
      assertSafeRelative(f);
      if (!toPosix(f).startsWith('tests/')) throw new RegressionError(`Spec outside tests/: ${f}`, 'INVALID');
      if (!fs.existsSync(resolveInside(this.root, f))) throw new RegressionError(`Spec not found in the regression project: ${f}`, 'NOT_FOUND');
    }
    if (opts.specFiles.length === 0 && !opts.grep) throw new RegressionError('An execution needs spec files or a grep filter.', 'INVALID');
    fs.mkdirSync(opts.runDir, { recursive: true });
    const outputDir = path.join(opts.runDir, 'test-results');
    const junitFile = path.join(opts.runDir, 'results.xml');
    const jsonFile = path.join(opts.runDir, 'results.json');
    const analysisDir = path.join(opts.runDir, 'ai-analysis');

    const runner = path.join(this.root, 'tools', 'ai-failure-analyzer', 'run-local.js');
    const useRunner = fs.existsSync(runner);
    const wrapper = this.writeEvidenceConfig(opts.runDir);
    const pwArgs = [
      ...(wrapper ? [`--config=${wrapper}`] : []),
      ...opts.specFiles.map(toPosix),
      ...(opts.grep ? ['--grep', opts.grep] : []),
      ...(opts.headed ? ['--headed'] : []),
      ...(this.cfg.retries !== null ? [`--retries=${this.cfg.retries}`] : []),
      '--reporter=list,junit,json,html',
      `--output=${outputDir}`,
    ];
    const command = useRunner ? runner : this.playwrightCli();
    const args = useRunner ? [runner, ...pwArgs] : [this.playwrightCli(), 'test', ...pwArgs];
    const env = this.childEnv({
      ENV: opts.env,
      // CI is deliberately not set: the pack turns on 2 retries under CI, which would repeat every failing test on UAT.
      PLAYWRIGHT_JUNIT_OUTPUT_FILE: junitFile,
      PLAYWRIGHT_JSON_OUTPUT_FILE: jsonFile,
      PLAYWRIGHT_HTML_OUTPUT_DIR: path.join(opts.runDir, 'html-report'),
      PLAYWRIGHT_HTML_OPEN: 'never',
      TEST_LOCAL_RESULTS: junitFile,
      TEST_LOCAL_OUT: analysisDir,
      ...(this.cfg.analyzerProvider ? { AI_PROVIDER: this.cfg.analyzerProvider } : {}),
    });
    const res = await runProcess(process.execPath, args, {
      cwd: this.root,
      env,
      timeoutMs: opts.timeoutMs,
      onOutput: (c) => opts.onOutput?.(redact(c)),
      signal: opts.signal,
    });
    return {
      exitCode: res.code,
      timedOut: res.timedOut,
      cancelled: res.cancelled,
      junitFile,
      jsonFile,
      analysisFile: path.join(analysisDir, 'analysis.json'),
      lastRunFile: path.join(analysisDir, 'last-run.json'),
      outputDir,
      command: `node ${toRelative(this.root, command)} ${pwArgs.map((a) => (a.includes(opts.runDir) ? a.replace(opts.runDir, '<run-dir>') : a)).join(' ')}`,
    };
  }

  /**
   * Writes a Playwright config into the run directory that loads the pack's own config unchanged and only sets the
   * evidence options (video, screenshot, trace). Relative paths of the pack config are made absolute because they are
   * resolved against the directory of the config file Playwright is given. The pack itself is never modified.
   * Returns null when every option is 'pack' (the pack's config is then used directly).
   */
  writeEvidenceConfig(runDir: string): string | null {
    const { video, screenshot, trace } = this.cfg;
    if (video === 'pack' && screenshot === 'pack' && trace === 'pack') return null;
    const root = this.root;
    const packConfig = ['playwright.config.js', 'playwright.config.ts', 'playwright.config.mjs', 'playwright.config.cjs'].map((f) => path.join(root, f)).find((f) => fs.existsSync(f));
    if (!packConfig) throw new RegressionError('The regression project has no playwright.config file.', 'NOT_FOUND');
    const overrides: Record<string, unknown> = {};
    if (video !== 'pack') overrides.video = video;
    // Full-page screenshot of every failed attempt (the viewport is taken from the trace's screencast frames).
    if (screenshot !== 'pack') overrides.screenshot = { mode: screenshot, fullPage: true };
    // retain-on-failure keeps the trace of EVERY failed attempt (the pack keeps only the first); screenshots: true
    // records screencast frames so the viewport at the failure can be extracted.
    if (trace !== 'pack') overrides.trace = { mode: trace, screenshots: true, snapshots: true, sources: true };
    const file = path.join(runDir, 'playwright.aqa-evidence.config.cjs');
    const src = `// Generated by AeliusCase AI QA Platform for one execution: the pack config plus evidence options.
const path = require('path');
const loaded = require(${JSON.stringify(packConfig)});
const base = loaded && loaded.default ? loaded.default : loaded;
const root = ${JSON.stringify(root)};
const overrides = ${JSON.stringify(overrides)};
const abs = (p) => (typeof p === 'string' && !path.isAbsolute(p) ? path.resolve(root, p) : p);
const use = (u) => ({ ...(u || {}), ...overrides, ...(u && typeof u.storageState === 'string' ? { storageState: abs(u.storageState) } : {}) });
module.exports = {
  ...base,
  testDir: abs(base.testDir || '.'),
  globalSetup: abs(base.globalSetup),
  globalTeardown: abs(base.globalTeardown),
  use: use(base.use),
  projects: (base.projects || []).map((p) => ({ ...p, testDir: abs(p.testDir), use: use(p.use) })),
};
`;
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(file, src, 'utf8');
    return file;
  }

  /** Generated spec files currently present in the framework (for the automation registry). */
  listGeneratedSpecs(): string[] {
    const dir = path.join(this.root, ...this.cfg.generatedDir.split('/'));
    return walk(dir, (f) => f.endsWith('.spec.js')).map((f) => toRelative(this.root, f));
  }
}

export function sha256(s: string): string {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

function toPosix(p: string) {
  return p.replace(/\\/g, '/');
}

interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
}

export function runProcess(
  command: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; onOutput?: (c: string) => void; signal?: AbortSignal },
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: opts.cwd, env: opts.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    const cap = (s: string) => (s.length > 4_000_000 ? s.slice(-4_000_000) : s);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, opts.timeoutMs);
    const onAbort = () => {
      cancelled = true;
      child.kill();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d: Buffer) => {
      const s = d.toString('utf8');
      stdout = cap(stdout + s);
      opts.onOutput?.(s);
    });
    child.stderr.on('data', (d: Buffer) => {
      const s = d.toString('utf8');
      stderr = cap(stderr + s);
      opts.onOutput?.(s);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr + String(err.message), timedOut, cancelled });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, timedOut, cancelled });
    });
  });
}
