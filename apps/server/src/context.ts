import type { AppConfig, Secrets } from './config.js';
import type { Db } from './db/client.js';
import type { AuditService } from './services/audit.js';
import type { AzureDevOpsService } from './azure-devops/service.js';
import type { AiProvider } from './ai/provider.js';
import type { AgentRunner } from './agents/runner.js';
import type { RegressionFramework } from './regression/framework.js';
import { unavailable } from './services/errors.js';
import type { EvidenceStore } from './evidence/store.js';

/** Everything a service needs; built once in app.ts (tests build it with mocks). */
export interface AppContext {
  config: AppConfig;
  secrets: Secrets;
  db: Db;
  audit: AuditService;
  /** null when Azure DevOps is not configured. */
  ado: AzureDevOpsService | null;
  provider: AiProvider;
  runner: AgentRunner;
  framework: RegressionFramework;
  /** Evidence files (screenshots, videos, traces, logs), keyed relative to the data directory. */
  evidence: EvidenceStore;
}

export function requireAdo(ctx: AppContext): AzureDevOpsService {
  if (!ctx.ado) {
    throw unavailable(`Azure DevOps is not configured. Missing: ${ctx.config.azure.missing.join(', ')}. See docs/AZURE_DEVOPS_SETUP.md.`, 'ADO_NOT_CONFIGURED');
  }
  return ctx.ado;
}
