import { createContext } from '../bootstrap.js';
import { integrationStatus } from '../services/status.js';

/** `npm run check:connections`: live, read-only checks of every integration. Exit code 1 if any check fails. */
const ctx = createContext();
const results = await integrationStatus(ctx, { live: true });
let failed = false;
for (const r of results) {
  const mark = r.ok === true ? 'OK     ' : r.ok === false ? 'FAILED ' : 'NOT SET';
  if (r.ok === false) failed = true;
  console.log(`[${mark}] ${r.name} — ${r.mode}`);
  console.log(`          ${r.detail}`);
  if (r.missing.length) console.log(`          Missing: ${r.missing.join(', ')}`);
}
ctx.close();
process.exit(failed ? 1 : 0);
