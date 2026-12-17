import fs from 'node:fs';
import path from 'node:path';
import { desc, eq, inArray, isNull } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { schema } from '../db/client.js';
import { redactDeep } from '../security/redact.js';
import { escapeHtml } from '../azure-devops/format.js';
import type { StoryService } from './stories.js';
import type { ExecutionService } from './executions.js';
import type { AutomationService } from './automation.js';
import type { HistoryService } from './history.js';

const { testCases, executionRequests, failureAnalyses, bugs, userStories, impactAnalyses, automationScripts, auditLogs, executionResults } = schema;

/** QA reports per user story (JSON, Markdown and HTML) and the dashboard statistics. */
export class ReportService {
  constructor(
    private readonly ctx: AppContext,
    private readonly stories: StoryService,
    private readonly executions: ExecutionService,
    private readonly automation: AutomationService,
    private readonly history?: HistoryService,
  ) {}

  storyReport(storyId: number) {
    const detail = this.stories.detail(storyId);
    const cases = detail.testCases;
    const scripts = this.automation.list(storyId).filter((s) => s.status !== 'rejected');
    const execs = this.executions.list(storyId);
    const latestExec = execs.find((e) => e.state === 'completed') ?? null;
    const results = latestExec ? this.executions.results(latestExec.id) : [];
    const bugRows = this.ctx.db.select().from(bugs).where(eq(bugs.storyId, storyId)).all();
    const a = detail.analysis?.data;
    // Two perspectives, never combined: the current position per test, and every execution record.
    const st = this.history?.stats({ storyId }) ?? null;
    const latestRows = this.history?.latest({ storyId }) ?? [];
    const report = {
      generatedAt: new Date().toISOString(),
      story: {
        id: detail.story.id,
        title: detail.story.title,
        state: detail.story.state,
        assignedTo: detail.story.assignedTo,
        url: detail.story.url,
        source: detail.source,
        acceptanceCriteria: a?.acceptanceCriteria ?? [],
      },
      analysis: detail.analysis
        ? {
            version: detail.analysis.version,
            provider: detail.analysis.provider,
            isMock: detail.analysis.isMock,
            summary: a!.summary,
            impactedModules: a!.impactedModules,
            impactedCaseTypes: a!.impactedCaseTypes,
            regressionScope: a!.regressionScope,
            risks: a!.risks,
            ambiguities: a!.ambiguities,
            coverageGaps: a!.coverageGaps,
          }
        : null,
      testCases: {
        generated: cases.length,
        approved: cases.filter((c) => c.reviewStatus === 'approved').length,
        rejected: cases.filter((c) => c.reviewStatus === 'rejected').length,
        draft: cases.filter((c) => c.reviewStatus === 'draft').length,
        duplicatesFlagged: cases.filter((c) => c.duplicateStatus === 'duplicate').length,
        publishedToAzure: cases.filter((c) => c.adoTestCaseId).length,
        list: cases.map((c) => ({ id: c.id, adoTestCaseId: c.adoTestCaseId, title: c.title, priority: c.priority, testType: c.testType, reviewStatus: c.reviewStatus, automationStatus: c.automationStatus, lastExecutionStatus: c.lastExecutionStatus })),
      },
      coverage: detail.coverage,
      automation: {
        automated: cases.filter((c) => c.automationStatus === 'Automated').length,
        approved: cases.filter((c) => c.reviewStatus === 'approved').length,
        coveragePercent: cases.filter((c) => c.reviewStatus === 'approved').length
          ? Math.round((100 * cases.filter((c) => c.automationStatus === 'Automated').length) / cases.filter((c) => c.reviewStatus === 'approved').length)
          : 0,
        scripts: scripts.map((s) => ({ id: s.id, file: s.targetPath, status: s.status, valid: s.validation?.ok ?? null, isMock: s.isMock })),
      },
      execution: latestExec
        ? {
            id: latestExec.id,
            environment: latestExec.environment,
            state: latestExec.state,
            startedAt: latestExec.startedAt,
            finishedAt: latestExec.finishedAt,
            summary: latestExec.summary,
            failed: results
              .filter((r) => r.status === 'Failed' || r.status === 'Blocked')
              .map((r) => ({
                resultId: r.id,
                testCaseId: r.testCaseId,
                title: r.title,
                status: r.status,
                error: r.errorMessage?.slice(0, 600) ?? null,
                category: r.analysis?.category ?? null,
                confidence: r.analysis?.confidence ?? null,
                rootCause: r.analysis?.rootCause ?? null,
                evidence: r.attachments.map((x) => ({ name: x.name, kind: x.kind, link: `/api/attachments/${x.id}` })),
              })),
          }
        : null,
      qaStatus: st
        ? {
            current: st.current,
            historical: st.historical,
            excludedResults: st.excluded.inScope,
            tests: latestRows.map((t) => ({
              testCaseId: t.testCaseId,
              title: t.testCaseTitle ?? t.testName,
              latest: t.latest ? { outcome: t.latest.outcome, runId: t.latest.runId, at: t.latest.at } : null,
              lastValid: t.lastValid ? { outcome: t.lastValid.outcome, runId: t.lastValid.runId } : null,
              executions: t.executions,
              failures: t.failures,
              resolved: t.resolved,
            })),
          }
        : null,
      executionsTotal: execs.length,
      defects: bugRows.map((b) => ({ id: b.id, adoBugId: b.adoBugId, title: b.title, severity: b.severity, status: b.status })),
    };
    return redactDeep(report);
  }

  toMarkdown(r: ReturnType<ReportService['storyReport']>): string {
    const l: string[] = [];
    l.push(`# QA Report — US ${r.story.id}: ${r.story.title}`, '', `Generated ${r.generatedAt} by AeliusCase AI QA Platform.`, '');
    if (r.analysis?.isMock) l.push('> **Note:** the impact analysis was produced by the MOCK (rule-based) provider, not by an AI model.', '');
    l.push('## User Story', `- State: ${r.story.state ?? 'n/a'} | Assigned to: ${r.story.assignedTo ?? 'n/a'} | Source: ${r.story.source}`, r.story.url ? `- Link: ${r.story.url}` : '', '');
    l.push('### Acceptance criteria', ...r.story.acceptanceCriteria.map((a: any) => `- **${a.key}** ${a.text}`), '');
    if (r.analysis) {
      l.push('## Regression scope', r.analysis.summary, '');
      l.push(...r.analysis.regressionScope.map((s: any) => `- P${s.priority} **${s.area}** — ${s.rationale}`), '');
      l.push('**Impacted case types:** ' + r.analysis.impactedCaseTypes.map((c: any) => c.caseType).join(', '), '');
      if (r.analysis.risks.length) l.push('### Risks', ...r.analysis.risks.map((x: any) => `- [${x.severity}] ${x.risk}`), '');
      if (r.analysis.ambiguities.length) l.push('### Open questions', ...r.analysis.ambiguities.map((x: any) => `- ${x.question}`), '');
    }
    const t = r.testCases;
    l.push('## Test cases', `Generated ${t.generated} · approved ${t.approved} · draft ${t.draft} · rejected ${t.rejected} · duplicates flagged ${t.duplicatesFlagged} · published to Azure DevOps ${t.publishedToAzure}`, '');
    l.push('| ID | Azure TC | Title | Type | P | Review | Automation | Last run |', '|---|---|---|---|---|---|---|---|');
    for (const c of t.list) l.push(`| AQA-${c.id} | ${c.adoTestCaseId ?? ''} | ${c.title.replace(/\|/g, '/')} | ${c.testType} | ${c.priority} | ${c.reviewStatus} | ${c.automationStatus} | ${c.lastExecutionStatus ?? ''} |`);
    l.push('');
    if (r.coverage) {
      l.push('## Coverage matrix', '| Criterion | Generated (approved) | Existing | Covered |', '|---|---|---|---|');
      for (const row of r.coverage.rows) l.push(`| ${row.criterion} | ${row.generated.map((g: any) => `AQA-${g.id}${g.reviewStatus === 'approved' ? '✓' : ''}`).join(', ')} | ${row.existing.join(', ')} | ${row.covered ? 'yes' : '**no**'} |`);
      l.push('');
    }
    l.push('## Automation coverage', `${r.automation.automated} of ${r.automation.approved} approved test cases automated (${r.automation.coveragePercent}%).`, ...r.automation.scripts.map((s: any) => `- ${s.file} — ${s.status}${s.isMock ? ' (mock skeleton)' : ''}`), '');
    if (r.qaStatus) {
      const c = r.qaStatus.current;
      const h = r.qaStatus.historical;
      l.push('## Current QA status (latest result per test)', `${c.tests} test(s): passed ${c.passed} · failed ${c.failed} · timed out ${c.timedOut} · skipped ${c.skipped} · blocked ${c.blocked} · not run ${c.notRun} · pass ${c.passPercent}%`, '');
      l.push('| Test | Latest execution | Last valid execution | Executions | Failures |', '|---|---|---|---|---|');
      for (const t of r.qaStatus.tests) l.push(`| ${t.testCaseId ? `AQA-${t.testCaseId} ` : ''}${t.title.replace(/\|/g, '/')} | ${t.latest ? `${t.latest.outcome} (${t.latest.runId})` : 'excluded only'} | ${t.lastValid ? `${t.lastValid.outcome} (${t.lastValid.runId})` : 'none'} | ${t.executions} | ${t.failures}${t.resolved ? ' (resolved)' : ''} |`);
      l.push('', '## Historical execution statistics (every execution record)', `${h.executionAttempts} execution(s) in ${h.testRuns} test run(s): passed ${h.passes} · failed ${h.failures} · timed out ${h.timedOut} · skipped ${h.skips} · blocked ${h.blocked} · failure rate ${h.failureRate}%${r.qaStatus.excludedResults ? ` · ${r.qaStatus.excludedResults} result(s) excluded from reporting` : ''}`, '');
    }
    if (r.execution) {
      const s = r.execution.summary as any;
      l.push(`## Latest test run ${r.execution.id ? `RUN-${String(r.execution.id).padStart(6, '0')}` : ''} (${r.execution.environment})`, `State: ${r.execution.state} · ${r.execution.startedAt ?? ''} → ${r.execution.finishedAt ?? ''}`);
      if (s) l.push(`Passed ${s.passed} · Failed ${s.failed} · Skipped ${s.skipped} · Blocked ${s.blocked} · Not run ${s.notRun} · ${Math.round(s.durationMs / 1000)}s`);
      l.push('');
      if (r.execution.failed.length) {
        l.push('### Failed tests');
        for (const f of r.execution.failed) {
          l.push(`- **${f.title}** — ${f.status}${f.category ? ` · ${f.category} (${Math.round((f.confidence ?? 0) * 100)}%)` : ''}`);
          if (f.rootCause) l.push(`  - Root cause: ${f.rootCause}`);
          if (f.error) l.push(`  - Error: \`${f.error.replace(/`/g, "'").replace(/\n/g, ' ').slice(0, 300)}\``);
          if (f.evidence.length) l.push(`  - Evidence: ${f.evidence.map((e: any) => `[${e.name}](${e.link})`).join(', ')}`);
        }
        l.push('');
      }
    } else l.push('## Execution', 'No completed execution yet.', '');
    l.push('## Defects', ...(r.defects.length ? r.defects.map((d: any) => `- ${d.adoBugId ? `Bug ${d.adoBugId}` : `Draft #${d.id}`} [${d.severity}] ${d.title} — ${d.status}`) : ['None reported.']), '');
    return l.filter((x) => x !== undefined).join('\n');
  }

  toHtml(r: ReturnType<ReportService['storyReport']>): string {
    const md = this.toMarkdown(r);
    // Minimal Markdown rendering (headings, tables, lists, bold, code, links) without third-party HTML.
    const lines = md.split('\n');
    const out: string[] = [];
    let inTable = false;
    let inList = false;
    const inline = (s: string) =>
      escapeHtml(s)
        .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
        .replace(/`(.+?)`/g, '<code>$1</code>')
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, t, u) => (/^(\/api\/|https?:\/\/)/.test(u) ? `<a href="${u}">${t}</a>` : t));
    for (const line of lines) {
      if (line.startsWith('|')) {
        if (/^\|[-| ]+\|$/.test(line)) continue;
        const cells = line.split('|').slice(1, -1).map((c) => inline(c.trim()));
        if (!inTable) {
          out.push('<table><thead><tr>' + cells.map((c) => `<th>${c}</th>`).join('') + '</tr></thead><tbody>');
          inTable = true;
        } else out.push('<tr>' + cells.map((c) => `<td>${c}</td>`).join('') + '</tr>');
        continue;
      }
      if (inTable) {
        out.push('</tbody></table>');
        inTable = false;
      }
      if (/^\s*- /.test(line)) {
        if (!inList) {
          out.push('<ul>');
          inList = true;
        }
        out.push(`<li${line.startsWith('  ') ? ' class="sub"' : ''}>${inline(line.replace(/^\s*- /, ''))}</li>`);
        continue;
      }
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      const h = line.match(/^(#{1,3}) (.*)$/);
      if (h) out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`);
      else if (line.startsWith('> ')) out.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
      else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
    if (inTable) out.push('</tbody></table>');
    if (inList) out.push('</ul>');
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>QA Report US ${r.story.id}</title>
<style>body{font-family:Segoe UI,Arial,sans-serif;max-width:1100px;margin:2rem auto;color:#1f2933;line-height:1.45}h1{color:#0b5394}table{border-collapse:collapse;width:100%;margin:.5rem 0 1rem;font-size:.9rem}th,td{border:1px solid #d0d7de;padding:.35rem .5rem;text-align:left;vertical-align:top}th{background:#f3f6f9}blockquote{background:#fff7e6;border-left:4px solid #f0a020;margin:0;padding:.5rem 1rem}li.sub{margin-left:1.5rem;list-style:circle}code{background:#f3f6f9;padding:0 .2rem}</style>
</head><body>${out.join('\n')}</body></html>`;
  }

  /** Writes the report files and returns their names (kept as history). */
  saveStoryReport(storyId: number, actor: string) {
    const r = this.storyReport(storyId);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = `US${storyId}-${stamp}`;
    fs.mkdirSync(this.ctx.config.reportsDir, { recursive: true });
    fs.writeFileSync(path.join(this.ctx.config.reportsDir, `${base}.json`), JSON.stringify(r, null, 2));
    fs.writeFileSync(path.join(this.ctx.config.reportsDir, `${base}.md`), this.toMarkdown(r));
    fs.writeFileSync(path.join(this.ctx.config.reportsDir, `${base}.html`), this.toHtml(r));
    this.ctx.audit.record(actor, 'report.generate', 'user_story', storyId, { base });
    return { base, files: [`${base}.json`, `${base}.md`, `${base}.html`] };
  }

  listReports() {
    if (!fs.existsSync(this.ctx.config.reportsDir)) return [];
    return fs
      .readdirSync(this.ctx.config.reportsDir)
      .filter((f) => /^US\d+-.+\.(json|md|html)$/.test(f))
      .sort()
      .reverse()
      .map((f) => ({ file: f, storyId: Number(f.match(/^US(\d+)/)![1]), size: fs.statSync(path.join(this.ctx.config.reportsDir, f)).size }));
  }

  reportFile(name: string): string {
    if (!/^US\d+-[0-9TZ-]+\.(json|md|html)$/.test(name)) throw new Error('invalid report name');
    return path.join(this.ctx.config.reportsDir, name);
  }

  dashboard() {
    const db = this.ctx.db;
    const tcs = db.select().from(testCases).where(isNull(testCases.deletedAt)).all();
    const fas = db.select().from(failureAnalyses).all();
    const bugRows = db.select().from(bugs).all();
    return {
      storiesAnalysed: new Set(db.select({ s: impactAnalyses.storyId }).from(impactAnalyses).all().map((x) => x.s)).size,
      storiesRetrieved: db.select({ id: userStories.id }).from(userStories).all().length,
      generatedTestCases: tcs.filter((t) => t.origin === 'generated').length,
      approvedTestCases: tcs.filter((t) => t.reviewStatus === 'approved').length,
      draftTestCases: tcs.filter((t) => t.reviewStatus === 'draft').length,
      automatedTestCases: tcs.filter((t) => t.automationStatus === 'Automated').length,
      scripts: db.select({ id: automationScripts.id }).from(automationScripts).all().length,
      executions: db.select({ id: executionRequests.id }).from(executionRequests).all().length,
      /** AI failure analysis review queue: actual review statuses. */
      analysisReview: { pending: fas.filter((f) => f.reviewStatus === 'pending').length, approved: fas.filter((f) => f.reviewStatus === 'approved').length, dismissed: fas.filter((f) => f.reviewStatus === 'dismissed').length },
      openQaIssues: fas.filter((f) => f.reviewStatus === 'pending').length + bugRows.filter((b) => b.status === 'draft' || b.status === 'approved').length,
      bugsPublished: bugRows.filter((b) => b.status === 'published').length,
      pendingApprovals: {
        testCases: tcs.filter((t) => t.reviewStatus === 'draft').length,
        executions: db.select().from(executionRequests).where(eq(executionRequests.state, 'pending_approval')).all().length,
        bugs: bugRows.filter((b) => b.status === 'draft').length,
      },
      recentActivity: db.select().from(auditLogs).orderBy(desc(auditLogs.id)).limit(15).all(),
      aiProvider: { name: this.ctx.provider.name, isMock: this.ctx.provider.isMock, model: this.ctx.provider.model },
    };
  }

  /** Stories with some activity (for the reports page). */
  storiesWithActivity() {
    const ids = this.ctx.db.select({ id: userStories.id, title: userStories.title }).from(userStories).all();
    const execRows = ids.length ? this.ctx.db.select({ storyId: executionRequests.storyId }).from(executionRequests).where(inArray(executionRequests.storyId, ids.map((i) => i.id))).all() : [];
    return ids.map((s) => ({ ...s, executions: execRows.filter((e) => e.storyId === s.id).length }));
  }
}

