import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/**
 * Configuration is read from environment variables only (see .env.example). Secrets (PAT, API keys, the API
 * token) are kept in a separate object that is never serialised: use `publicConfig()` for anything shown to a
 * user, logged or returned by the API.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
/** Repository root of the platform (apps/server/src -> ../../..; dist -> ../../..). */
export const PLATFORM_ROOT = path.resolve(here, '..', '..', '..');

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())));
const list = (fallback: string[] = []) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? fallback : v.split(',').map((s) => s.trim()).filter(Boolean)));
const optStr = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? null : v.trim()));
const int = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? fallback : Number.parseInt(v, 10)))
    .pipe(z.number().int().nonnegative());

const EnvSchema = z.object({
  NODE_ENV: z.string().optional().default('development'),
  PORT: int(4100),
  HOST: z.string().optional().default('127.0.0.1'),
  APP_API_TOKEN: optStr,
  DATA_DIR: optStr,
  LOG_LEVEL: z.string().optional().default('info'),

  AZURE_DEVOPS_ORG_URL: optStr,
  AZURE_DEVOPS_PROJECT: optStr,
  AZURE_DEVOPS_PAT: optStr,
  AZURE_DEVOPS_API_VERSION: z.string().optional().default('7.1'),
  AZURE_DEVOPS_WRITE_ENABLED: bool(false),
  AZURE_DEVOPS_WORK_ITEM_PREFIXES: list(['US', 'AB#', '#']),
  AZURE_DEVOPS_TEST_PLAN_ID: optStr,
  AZURE_DEVOPS_AREA_PATH: optStr,
  AZURE_DEVOPS_ITERATION_PATH: optStr,
  AZURE_DEVOPS_ATTACH_EVIDENCE: bool(true),

  AI_PROVIDER: z.enum(['auto', 'anthropic', 'claude-cli', 'mock']).optional().default('auto'),
  ANTHROPIC_API_KEY: optStr,
  AI_MODEL: z.string().optional().default('claude-opus-5-5'),
  AI_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().default('high'),
  AI_REFUSAL_FALLBACK: z.enum(['default', 'off']).optional().default('default'),
  AI_TIMEOUT_MS: int(600_000),
  AI_SEND_SCREENSHOTS: bool(false),
  AI_SEND_PAGE_SNAPSHOTS: bool(false),
  CLAUDE_CLI_PATH: optStr,

  REGRESSION_PROJECT_PATH: optStr,
  REGRESSION_GENERATED_DIR: z.string().optional().default('tests/regression/generated'),
  REGRESSION_ALLOW_PROMOTION: bool(false),
  ALLOWED_EXECUTION_ENVS: list(['uat']),
  UAT_ALLOWED_HOSTS: list([]),
  PRODUCTION_HOST_PATTERNS: list([]),
  REGRESSION_ANALYZER_PROVIDER: optStr,
  EXECUTION_TIMEOUT_MINUTES: int(120),
  EXECUTION_VIDEO: z.enum(['pack', 'on', 'retain-on-failure']).optional().default('retain-on-failure'),
  EVIDENCE_SCREENSHOT: z.enum(['pack', 'only-on-failure', 'on']).optional().default('only-on-failure'),
  EVIDENCE_TRACE: z.enum(['pack', 'on', 'retain-on-failure']).optional().default('retain-on-failure'),
  EXECUTION_RETRIES: optStr,
  /** Identity recorded as executed_by for runs the platform executes (default aqa-platform-runner@<host>). */
  EXECUTOR_ID: optStr,
  /** Comma-separated reviewer names allowed to exclude/restore results and merge test identities. Empty: nobody. */
  QA_LEADS: optStr,
  EVIDENCE_PASSED_KEEP: z.enum(['all', 'screenshots', 'none']).optional().default('all'),
  EVIDENCE_RETENTION_DAYS: int(90),
  EVIDENCE_RETENTION_DAYS_PASSED: int(30),
});

export type AiProviderName = 'anthropic' | 'claude-cli' | 'mock';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  logLevel: string;
  dataDir: string;
  dbFile: string;
  evidenceDir: string;
  /** Structured evidence store: data/executions/US-<story>/execution-<id>/TC-<case>/attempt-<n>/... */
  executionsDir: string;
  evidence: { passedKeep: 'all' | 'screenshots' | 'none'; retentionDays: number; retentionDaysPassed: number };
  history: { executorId: string; qaLeads: string[] };
  stagingDir: string;
  reportsDir: string;
  azure: {
    orgUrl: string | null;
    project: string | null;
    apiVersion: string;
    writeEnabled: boolean;
    workItemPrefixes: string[];
    defaultTestPlanId: number | null;
    areaPath: string | null;
    iterationPath: string | null;
    attachEvidence: boolean;
    configured: boolean;
    missing: string[];
  };
  ai: {
    requestedProvider: 'auto' | AiProviderName;
    provider: AiProviderName;
    model: string;
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    refusalFallback: 'default' | 'off';
    timeoutMs: number;
    sendScreenshots: boolean;
    /** Send Playwright page snapshots (error-context, redacted and trimmed) of failed runs to the AI. */
    sendPageSnapshots: boolean;
    claudeCliPath: string | null;
  };
  regression: {
    projectPath: string | null;
    generatedDir: string;
    allowPromotion: boolean;
    allowedEnvs: string[];
    uatAllowedHosts: string[];
    productionHostPatterns: string[];
    analyzerProvider: string | null;
    executionTimeoutMs: number;
    /** Evidence capture (per-run wrapper config; 'pack' keeps the pack's own setting). */
    video: 'pack' | 'on' | 'retain-on-failure';
    screenshot: 'pack' | 'only-on-failure' | 'on';
    trace: 'pack' | 'on' | 'retain-on-failure';
    /** null = the pack's own retry setting. */
    retries: number | null;
  };
}

/** Secrets: only the modules that need them read these. Never log or serialise this object. */
export interface Secrets {
  azurePat: string | null;
  anthropicApiKey: string | null;
  apiToken: string | null;
}

/** Built-in production markers; PRODUCTION_HOST_PATTERNS adds to them. */
export const BUILTIN_PRODUCTION_PATTERNS = ['prod', 'production', 'live'];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): { config: AppConfig; secrets: Secrets } {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const e = parsed.data;
  const dataDir = path.resolve(PLATFORM_ROOT, e.DATA_DIR ?? 'data');

  const missingAzure: string[] = [];
  if (!e.AZURE_DEVOPS_ORG_URL) missingAzure.push('AZURE_DEVOPS_ORG_URL');
  if (!e.AZURE_DEVOPS_PROJECT) missingAzure.push('AZURE_DEVOPS_PROJECT');
  if (!e.AZURE_DEVOPS_PAT) missingAzure.push('AZURE_DEVOPS_PAT');

  const provider: AiProviderName =
    e.AI_PROVIDER === 'auto' ? (e.ANTHROPIC_API_KEY ? 'anthropic' : 'mock') : e.AI_PROVIDER;

  const config: AppConfig = {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    logLevel: e.LOG_LEVEL,
    dataDir,
    dbFile: path.join(dataDir, 'aqa.sqlite'),
    evidenceDir: path.join(dataDir, 'evidence'),
    executionsDir: path.join(dataDir, 'executions'),
    history: {
      executorId: (e.EXECUTOR_ID ?? `aqa-platform-runner@${os.hostname()}`).slice(0, 120),
      qaLeads: (e.QA_LEADS ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    },
    evidence: { passedKeep: e.EVIDENCE_PASSED_KEEP, retentionDays: e.EVIDENCE_RETENTION_DAYS, retentionDaysPassed: e.EVIDENCE_RETENTION_DAYS_PASSED },
    stagingDir: path.join(dataDir, 'staging'),
    reportsDir: path.join(dataDir, 'reports'),
    azure: {
      orgUrl: e.AZURE_DEVOPS_ORG_URL ? e.AZURE_DEVOPS_ORG_URL.replace(/\/+$/, '') : null,
      project: e.AZURE_DEVOPS_PROJECT,
      apiVersion: e.AZURE_DEVOPS_API_VERSION,
      writeEnabled: e.AZURE_DEVOPS_WRITE_ENABLED,
      workItemPrefixes: e.AZURE_DEVOPS_WORK_ITEM_PREFIXES,
      defaultTestPlanId: e.AZURE_DEVOPS_TEST_PLAN_ID ? Number.parseInt(e.AZURE_DEVOPS_TEST_PLAN_ID, 10) || null : null,
      areaPath: e.AZURE_DEVOPS_AREA_PATH,
      iterationPath: e.AZURE_DEVOPS_ITERATION_PATH,
      attachEvidence: e.AZURE_DEVOPS_ATTACH_EVIDENCE,
      configured: missingAzure.length === 0,
      missing: missingAzure,
    },
    ai: {
      requestedProvider: e.AI_PROVIDER,
      provider,
      model: e.AI_MODEL,
      effort: e.AI_EFFORT,
      refusalFallback: e.AI_REFUSAL_FALLBACK,
      timeoutMs: e.AI_TIMEOUT_MS,
      sendScreenshots: e.AI_SEND_SCREENSHOTS,
      sendPageSnapshots: e.AI_SEND_PAGE_SNAPSHOTS,
      claudeCliPath: e.CLAUDE_CLI_PATH,
    },
    regression: {
      projectPath: e.REGRESSION_PROJECT_PATH ? path.resolve(e.REGRESSION_PROJECT_PATH) : null,
      generatedDir: e.REGRESSION_GENERATED_DIR.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''),
      allowPromotion: e.REGRESSION_ALLOW_PROMOTION,
      allowedEnvs: e.ALLOWED_EXECUTION_ENVS.map((s) => s.toLowerCase()),
      uatAllowedHosts: e.UAT_ALLOWED_HOSTS.map((s) => s.toLowerCase()),
      productionHostPatterns: [...BUILTIN_PRODUCTION_PATTERNS, ...e.PRODUCTION_HOST_PATTERNS.map((s) => s.toLowerCase())],
      analyzerProvider: e.REGRESSION_ANALYZER_PROVIDER,
      executionTimeoutMs: e.EXECUTION_TIMEOUT_MINUTES * 60_000,
      video: e.EXECUTION_VIDEO,
      screenshot: e.EVIDENCE_SCREENSHOT,
      trace: e.EVIDENCE_TRACE,
      retries: e.EXECUTION_RETRIES !== null && /^\d+$/.test(e.EXECUTION_RETRIES) ? Math.min(Number(e.EXECUTION_RETRIES), 5) : null,
    },
  };

  const secrets: Secrets = {
    azurePat: e.AZURE_DEVOPS_PAT,
    anthropicApiKey: e.ANTHROPIC_API_KEY,
    apiToken: e.APP_API_TOKEN,
  };

  return { config, secrets };
}

export function ensureDataDirs(config: AppConfig): void {
  for (const dir of [config.dataDir, config.evidenceDir, config.executionsDir, config.stagingDir, config.reportsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** Configuration that is safe to show: no secret values, only whether they are present. */
export function publicConfig(config: AppConfig, secrets: Secrets) {
  return {
    server: { host: config.host, port: config.port, apiTokenRequired: Boolean(secrets.apiToken) },
    azure: {
      orgUrl: config.azure.orgUrl,
      project: config.azure.project,
      patConfigured: Boolean(secrets.azurePat),
      writeEnabled: config.azure.writeEnabled,
      workItemPrefixes: config.azure.workItemPrefixes,
      defaultTestPlanId: config.azure.defaultTestPlanId,
      missing: config.azure.missing,
    },
    ai: {
      requestedProvider: config.ai.requestedProvider,
      provider: config.ai.provider,
      model: config.ai.model,
      effort: config.ai.effort,
      apiKeyConfigured: Boolean(secrets.anthropicApiKey),
      sendScreenshots: config.ai.sendScreenshots,
      sendPageSnapshots: config.ai.sendPageSnapshots,
    },
    regression: {
      projectPath: config.regression.projectPath,
      generatedDir: config.regression.generatedDir,
      allowPromotion: config.regression.allowPromotion,
      allowedEnvs: config.regression.allowedEnvs,
      uatAllowedHosts: config.regression.uatAllowedHosts,
    },
  };
}
