import type { IntegrationStatus } from '@aqa/shared';
import type { AppContext } from '../context.js';
import { AzureDevOpsError } from '../azure-devops/client.js';

/**
 * Live connection checks. Each check reports exactly what was verified; a check that could not run says so
 * instead of reporting success.
 */
export async function integrationStatus(ctx: AppContext, opts: { live: boolean }): Promise<IntegrationStatus[]> {
  const out: IntegrationStatus[] = [];

  // Azure DevOps
  if (!ctx.ado) {
    out.push({ name: 'Azure DevOps', configured: false, ok: null, mode: 'not configured', detail: 'Retrieval and publishing are unavailable until the variables below are set.', missing: ctx.config.azure.missing });
  } else if (!opts.live) {
    out.push({ name: 'Azure DevOps', configured: true, ok: null, mode: ctx.config.azure.writeEnabled ? 'read + write (approval-gated)' : 'read-only', detail: 'Not checked (run a live check).', missing: [] });
  } else {
    try {
      const c = await ctx.ado.checkConnection();
      out.push({
        name: 'Azure DevOps',
        configured: true,
        ok: c.canReadWorkItems,
        mode: ctx.config.azure.writeEnabled ? 'read + write (approval-gated)' : 'read-only',
        detail: `Connected to project "${c.project}" as ${c.authenticatedUser ?? 'unknown user'}; work item read ${c.canReadWorkItems ? 'OK' : 'DENIED'}. Write permission is not tested until the first approved publish.`,
        missing: [],
      });
    } catch (err) {
      out.push({ name: 'Azure DevOps', configured: true, ok: false, mode: 'error', detail: err instanceof AzureDevOpsError ? err.message : String((err as Error).message), missing: [] });
    }
  }

  // AI provider
  const ai = opts.live ? await ctx.provider.check() : { ok: null as boolean | null, detail: 'Not checked (run a live check).' };
  out.push({
    name: 'AI provider',
    configured: true,
    ok: ai.ok,
    mode: ctx.provider.isMock ? 'MOCK (rule-based, no AI)' : `${ctx.provider.name}${ctx.provider.model ? ` · ${ctx.provider.model}` : ''}`,
    detail: ai.detail,
    missing: ctx.provider.isMock && ctx.config.ai.requestedProvider === 'auto' ? ['ANTHROPIC_API_KEY (or AI_PROVIDER=claude-cli)'] : [],
  });

  // Regression framework
  const fw = ctx.framework.status();
  let envDetail = '';
  if (fw.exists) {
    for (const env of ctx.config.regression.allowedEnvs) {
      try {
        ctx.framework.assertEnvironmentAllowed(env);
        envDetail += ` Execution on "${env}" allowed.`;
      } catch (err) {
        envDetail += ` Execution on "${env}" blocked: ${(err as Error).message}`;
      }
    }
  }
  out.push({
    name: 'Regression framework',
    configured: fw.configured,
    ok: fw.configured ? fw.problems.length === 0 : null,
    mode: fw.promotionEnabled ? 'inspect + promote (approval-gated)' : 'inspect only (promotion disabled)',
    detail: fw.exists
      ? `${fw.path} — Playwright ${fw.playwrightVersion ?? 'not installed'}, runner ${fw.hasRunner ? 'found' : 'missing'}, environments: ${fw.environments.join(', ') || 'none'}.${envDetail}${fw.problems.length ? ` Problems: ${fw.problems.join(' ')}` : ''}`
      : fw.problems.join(' '),
    missing: fw.configured ? [] : ['REGRESSION_PROJECT_PATH'],
  });
  return out;
}
