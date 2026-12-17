import { loadConfig, ensureDataDirs, type AppConfig, type Secrets } from './config.js';
import { openDatabase } from './db/client.js';
import { AuditService } from './services/audit.js';
import { AzureDevOpsClient, type FetchLike } from './azure-devops/client.js';
import { AzureDevOpsService } from './azure-devops/service.js';
import { MockProvider, type AiProvider } from './ai/provider.js';
import { AnthropicProvider } from './ai/anthropic-provider.js';
import { ClaudeCliProvider } from './ai/claude-cli-provider.js';
import { AgentRunner } from './agents/runner.js';
import { RegressionFramework } from './regression/framework.js';
import { registerSecret } from './security/redact.js';
import type { AppContext } from './context.js';
import { LocalEvidenceStore } from './evidence/store.js';

export function createProvider(config: AppConfig, secrets: Secrets): AiProvider {
  switch (config.ai.provider) {
    case 'anthropic':
      if (!secrets.anthropicApiKey) throw new Error('AI_PROVIDER=anthropic requires ANTHROPIC_API_KEY.');
      return new AnthropicProvider(secrets.anthropicApiKey, config.ai.model, { effort: config.ai.effort, refusalFallback: config.ai.refusalFallback, timeoutMs: config.ai.timeoutMs });
    case 'claude-cli':
      return new ClaudeCliProvider(config.ai.model, { effort: config.ai.effort, timeoutMs: config.ai.timeoutMs, cliPath: config.ai.claudeCliPath });
    default:
      return new MockProvider();
  }
}

/** Builds the application context. Tests pass overrides (in-memory DB, mocked fetch/provider). */
export function createContext(
  overrides: { env?: NodeJS.ProcessEnv; dbFile?: string; fetchImpl?: FetchLike; provider?: AiProvider } = {},
): AppContext & { close: () => void } {
  const { config, secrets } = loadConfig(overrides.env ?? process.env);
  ensureDataDirs(config);
  registerSecret(secrets.azurePat);
  registerSecret(secrets.anthropicApiKey);
  registerSecret(secrets.apiToken);
  const { db, sqlite } = openDatabase(overrides.dbFile ?? config.dbFile);
  const audit = new AuditService(db);
  const ado =
    config.azure.configured && secrets.azurePat
      ? new AzureDevOpsService(
          new AzureDevOpsClient({ orgUrl: config.azure.orgUrl!, project: config.azure.project!, pat: secrets.azurePat, apiVersion: config.azure.apiVersion, fetchImpl: overrides.fetchImpl }),
          { writeEnabled: config.azure.writeEnabled, areaPath: config.azure.areaPath, iterationPath: config.azure.iterationPath },
        )
      : null;
  const provider = overrides.provider ?? createProvider(config, secrets);
  const runner = new AgentRunner(provider, audit);
  const framework = new RegressionFramework(config.regression);
  const evidence = new LocalEvidenceStore(config.dataDir);
  return { config, secrets, db, audit, ado, provider, runner, framework, evidence, close: () => sqlite.close() };
}
