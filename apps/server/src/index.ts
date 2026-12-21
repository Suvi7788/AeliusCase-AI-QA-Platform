import { createContext } from './bootstrap.js';
import { buildApp, createServices } from './app.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

async function main() {
  const ctx = createContext();
  if (!LOOPBACK.has(ctx.config.host) && !ctx.secrets.apiToken) {
    console.error(`Refusing to listen on ${ctx.config.host} without APP_API_TOKEN. Set APP_API_TOKEN or use HOST=127.0.0.1.`);
    process.exit(1);
  }
  const services = createServices(ctx);
  const app = await buildApp(ctx, services);
  services.executions.recover();
  services.assistant.recover();
  // Executions ingested before attempts were stored get their attempts, timelines and logs (idempotent).
  try {
    const b = services.results.backfill();
    if (b.results) app.log.info(`Evidence backfill: ${b.results} result(s) in ${b.executions} execution(s)`);
  } catch (err) {
    app.log.warn(`Evidence backfill failed: ${(err as Error).message}`);
  }
  // Execution history: identities for older records, executed_by of older platform runs, current positions.
  try {
    const h = services.history.maintain();
    app.log.info(`Execution history: ${h.tests} test(s); ${h.mappedResults} older result(s) mapped to test identities; ${h.runsAttributed} older run(s) attributed to the runner`);
  } catch (err) {
    app.log.warn(`Execution history maintenance failed: ${(err as Error).message}`);
  }
  // Evidence retention: at start-up and daily.
  const retain = () => {
    try {
      const r = services.retention.run();
      if (r.removed) app.log.info(`Evidence retention removed ${r.removed} file(s) (${Math.round(r.bytes / 1e6)} MB)`);
    } catch (err) {
      app.log.warn(`Evidence retention failed: ${(err as Error).message}`);
    }
  };
  retain();
  setInterval(retain, 24 * 3600_000).unref();

  const shutdown = async () => {
    await app.close();
    ctx.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ host: ctx.config.host, port: ctx.config.port });
  const az = ctx.config.azure;
  app.log.info(
    `AeliusCase AI QA Platform on http://${ctx.config.host}:${ctx.config.port} | Azure DevOps: ${az.configured ? (az.writeEnabled ? 'read+write' : 'read-only') : `NOT CONFIGURED (${az.missing.join(', ')})`} | AI: ${ctx.provider.isMock ? 'MOCK (rule-based)' : `${ctx.provider.name} ${ctx.provider.model ?? ''}`} | Regression: ${ctx.config.regression.projectPath ?? 'NOT CONFIGURED'}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
