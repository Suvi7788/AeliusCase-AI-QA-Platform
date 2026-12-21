import { useState } from 'react';
import { Alert, Anchor, Badge, Button, Checkbox, Code, Group, List, Modal, NumberInput, Paper, SegmentedControl, Select, Stack, Text, TextInput, Textarea, Timeline, Tooltip } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { IconCheck, IconFilterOff, IconHistory, IconRotate, IconX } from '@tabler/icons-react';
import { ANALYSIS_PRIORITIES, BROAD_FAILURE_CLASSES, FAILURE_CATEGORIES } from '@aqa/shared';
import { get, notifyError, notifyOk, post } from '../api';
import { CategoryBadge, ExecBadge, MockBadge, Section, fmtDate } from '../components/common';
import { StorySelect } from '../components/StorySelect';
import { FixStatusNote, useAcceptedFixes, type AcceptedFix } from '../components/fixes';
import { usePermissions } from '../components/history';

const FILTER_KEYS = ['from', 'to', 'storyId', 'testCaseId', 'runId', 'category', 'priority', 'reviewedBy', 'q'] as const;
const PRIORITY_COLOR: Record<string, string> = { Critical: 'red', High: 'orange', Medium: 'yellow', Low: 'gray' };
const STATUS_COLOR: Record<string, string> = { pending: 'yellow', approved: 'teal', dismissed: 'gray' };
const DECISION_LABEL: Record<string, string> = { approved: 'approved', confirmed_defect: 'defect confirmed → bug draft', fix_accepted: 'script fix accepted', dismissed: 'dismissed' };
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

type Pending = { kind: 'selected' | 'all' | 'single'; action: 'approve' | 'dismiss' | 'confirm_defect' | 'accept_fix'; count: number; ids?: { id: number; version: number }[]; requestKey: string };
type BulkOutcome = { action: string; requested: number; updated: number[]; failed: { id: number; reason: string }[]; replayed: boolean };

/**
 * AI analysis review queue: Pending by default (critical/high first, oldest first), Approved / Dismissed / All views,
 * combinable filters, selection and bulk actions. Reviews change only the review status; the AI outcome is kept.
 */
export function AnalysisQueue() {
  const qc = useQueryClient();
  const perms = usePermissions();
  const [params, setParams] = useSearchParams();
  const status = (['pending', 'approved', 'dismissed', 'all'].includes(params.get('status') ?? '') ? params.get('status') : 'pending') as string;
  const sort = params.get('sort') ?? 'reviewedAt';
  const filters = new URLSearchParams();
  for (const k of FILTER_KEYS) if (params.get(k)) filters.set(k, params.get(k)!);
  const listQs = new URLSearchParams(filters);
  listQs.set('status', status);
  if (status !== 'pending') listQs.set('sort', sort);
  const list = useQuery<any[]>({ queryKey: ['failures', listQs.toString()], queryFn: () => get(`/api/failures?${listQs}`) });
  const counts = useQuery<{ pending: number; approved: number; dismissed: number; total: number }>({ queryKey: ['failure-counts', filters.toString()], queryFn: () => get(`/api/failures/counts?${filters}`) });
  const [selected, setSelected] = useState<Map<number, number>>(new Map()); // id -> version seen
  const [confirm, setConfirm] = useState<Pending | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<BulkOutcome | null>(null);

  const rows = list.data ?? [];
  const visiblePending = rows.filter((x) => x.reviewStatus === 'pending');
  const set = (k: string, v: string | number | null | undefined) => {
    const next = new URLSearchParams(params);
    if (v === null || v === undefined || v === '') next.delete(k);
    else next.set(k, String(v));
    setParams(next, { replace: true });
    setSelected(new Map());
  };
  const reset = () => {
    const next = new URLSearchParams();
    if (status !== 'pending') next.set('status', status);
    setParams(next, { replace: true });
    setSelected(new Map());
  };
  const activeFilters = FILTER_KEYS.filter((k) => params.get(k)).length;
  const refresh = () => ['failures', 'failure-counts', 'dashboard', 'bugs', 'analysis-reviews', 'accepted-fixes'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const fixes = useAcceptedFixes();
  const fixById = new Map((fixes.data ?? []).map((x) => [x.analysisId, x]));
  const toggle = (x: any) => {
    const next = new Map(selected);
    if (next.has(x.id)) next.delete(x.id);
    else next.set(x.id, x.reviewVersion);
    setSelected(next);
  };

  const open = (p: Omit<Pending, 'requestKey'>) => {
    setComment('');
    setConfirm({ ...p, requestKey: newKey() }); // one key per confirmation: a double submit is answered, not re-applied
  };

  const run = async () => {
    if (!confirm || busy) return;
    setBusy(true);
    try {
      if (confirm.kind === 'single') {
        const it = confirm.ids![0]!;
        const r = await post(`/api/failures/${it.id}/review`, { decision: confirm.action, comment: comment.trim() || undefined, expectedVersion: it.version });
        notifyOk(
          r.bugId
            ? `Analysis #${it.id} approved; bug draft #${r.bugId} created (not published)`
            : confirm.action === 'accept_fix'
              ? `Script fix accepted (analysis #${it.id}). It is now an item in Automation Management › Script fixes, where you regenerate, promote and rerun it.`
              : `Analysis #${it.id} ${r.reviewStatus}`,
        );
        setOutcome(null);
      } else {
        const body: any = { confirm: true, requestKey: confirm.requestKey, action: confirm.action, comment: comment.trim() || undefined };
        if (confirm.kind === 'selected') body.ids = confirm.ids;
        else {
          body.filters = Object.fromEntries([...filters.entries()].map(([k, v]) => [k, ['storyId', 'testCaseId'].includes(k) ? Number(v) : v]));
          body.expectedCount = confirm.count;
        }
        const r: BulkOutcome = await post('/api/failures/bulk-review', body);
        setOutcome(r);
        if (r.failed.length) notifyError(new Error(`${r.updated.length} of ${r.requested} updated; ${r.failed.length} could not be updated (see the list above the queue).`));
        else notifyOk(`${r.updated.length} analys${r.updated.length === 1 ? 'is' : 'es'} ${confirm.action === 'approve' ? 'approved' : 'dismissed'}${r.replayed ? ' (this request was already processed; nothing was applied again)' : ''}`);
        setSelected(new Map());
      }
      setConfirm(null);
    } catch (e) {
      notifyError(e);
      if (confirm.kind === 'all') setConfirm(null);
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const c = counts.data;
  const actionLabel = (a: Pending['action']) => (a === 'approve' ? 'Approve' : a === 'dismiss' ? 'Dismiss' : a === 'confirm_defect' ? 'Confirm defect (creates a bug draft)' : 'Accept script fix');

  return (
    <Stack>
      <Group justify="space-between" align="flex-end">
        <SegmentedControl
          value={status}
          onChange={(v) => set('status', v === 'pending' ? null : v)}
          data={[
            { value: 'pending', label: `Pending${c ? ` (${c.pending})` : ''}` },
            { value: 'approved', label: `Approved${c ? ` (${c.approved})` : ''}` },
            { value: 'dismissed', label: `Dismissed${c ? ` (${c.dismissed})` : ''}` },
            { value: 'all', label: `All${c ? ` (${c.total})` : ''}` },
          ]}
        />
        {status !== 'pending' && (
          <Select label="Sort" w={220} data={[{ value: 'reviewedAt', label: 'Most recently reviewed' }, { value: 'createdAt', label: 'Analysis date (newest first)' }]} value={sort} onChange={(v) => set('sort', v === 'reviewedAt' ? null : v)} />
        )}
      </Group>
      <Text size="sm" c="dimmed">
        {status === 'pending' ? 'Pending analyses, critical and high priority first, oldest first within a priority.' : status === 'all' ? 'Pending first, then reviewed analyses.' : `${status === 'approved' ? 'Approved' : 'Dismissed'} analyses. They stay here permanently; a QA lead can reopen them.`}{' '}
        Approving or dismissing changes the review status only — the AI classification and analysis are kept. Nothing is published without confirmation and approval.
      </Text>

      <Paper withBorder p="sm" radius="md">
        <Group align="flex-end" gap="xs">
          <TextInput label="From" type="date" w={145} value={params.get('from') ?? ''} onChange={(e) => set('from', e.currentTarget.value)} />
          <TextInput label="To" type="date" w={145} value={params.get('to') ?? ''} onChange={(e) => set('to', e.currentTarget.value)} />
          <StorySelect label="User story" w={240} value={params.get('storyId') ? Number(params.get('storyId')) : ''} onChange={(v) => set('storyId', v)} />
          <NumberInput label="Test case (AQA-)" w={125} hideControls value={params.get('testCaseId') ? Number(params.get('testCaseId')) : ''} onChange={(v) => set('testCaseId', v || null)} />
          <TextInput label="Test run ID" placeholder="RUN-000040" w={120} value={params.get('runId') ?? ''} onChange={(e) => set('runId', e.currentTarget.value)} />
          <Select label="AI classification" w={210} clearable data={[{ group: 'Classification', items: [...BROAD_FAILURE_CLASSES] }, { group: 'Category', items: [...FAILURE_CATEGORIES] }]} value={params.get('category')} onChange={(v) => set('category', v)} />
          <Select label="Priority" w={115} clearable data={[...ANALYSIS_PRIORITIES]} value={params.get('priority')} onChange={(v) => set('priority', v)} />
          <TextInput label="Reviewed by" w={130} value={params.get('reviewedBy') ?? ''} onChange={(e) => set('reviewedBy', e.currentTarget.value)} />
          <TextInput label="Search" placeholder="keywords" w={180} value={params.get('q') ?? ''} onChange={(e) => set('q', e.currentTarget.value)} />
          <Button variant="light" color="gray" leftSection={<IconFilterOff size={16} />} disabled={!activeFilters} onClick={reset} mb={1}>Reset filters{activeFilters ? ` (${activeFilters})` : ''}</Button>
        </Group>
      </Paper>

      {/* selection and bulk actions */}
      <Paper withBorder p="sm" radius="md" bg="var(--mantine-color-gray-0)">
        <Group justify="space-between">
          <Group gap="xs">
            <Checkbox
              label={`Select all visible pending (${visiblePending.length})`}
              checked={visiblePending.length > 0 && visiblePending.every((x) => selected.has(x.id))}
              indeterminate={selected.size > 0 && !visiblePending.every((x) => selected.has(x.id))}
              disabled={!visiblePending.length}
              onChange={(e) => setSelected(e.currentTarget.checked ? new Map(visiblePending.map((x) => [x.id, x.reviewVersion])) : new Map())}
            />
            <Text size="sm" fw={600}>{selected.size} selected</Text>
            <Button size="xs" variant="subtle" disabled={!selected.size} onClick={() => setSelected(new Map())}>Clear selection</Button>
          </Group>
          <Group gap="xs">
            <Button size="xs" color="teal" leftSection={<IconCheck size={14} />} disabled={!selected.size || busy} onClick={() => open({ kind: 'selected', action: 'approve', count: selected.size, ids: [...selected].map(([id, version]) => ({ id, version })) })}>Approve selected</Button>
            <Button size="xs" color="gray" leftSection={<IconX size={14} />} disabled={!selected.size || busy} onClick={() => open({ kind: 'selected', action: 'dismiss', count: selected.size, ids: [...selected].map(([id, version]) => ({ id, version })) })}>Dismiss selected</Button>
            <Tooltip label="Every Pending analysis matching the current filters (approved and dismissed ones are never touched)">
              <Button size="xs" variant="light" color="teal" disabled={!c?.pending || busy} onClick={() => open({ kind: 'all', action: 'approve', count: c!.pending })}>Approve all ({c?.pending ?? 0})</Button>
            </Tooltip>
            <Tooltip label="Every Pending analysis matching the current filters (approved and dismissed ones are never touched)">
              <Button size="xs" variant="light" color="gray" disabled={!c?.pending || busy} onClick={() => open({ kind: 'all', action: 'dismiss', count: c!.pending })}>Dismiss all ({c?.pending ?? 0})</Button>
            </Tooltip>
          </Group>
        </Group>
      </Paper>

      {outcome && (
        <Alert color={outcome.failed.length ? 'orange' : 'teal'} withCloseButton onClose={() => setOutcome(null)} title={`${outcome.action === 'approve' ? 'Approve' : 'Dismiss'}: ${outcome.updated.length} of ${outcome.requested} updated${outcome.replayed ? ' (duplicate request — nothing applied again)' : ''}`}>
          {outcome.failed.length > 0 && (
            <>
              <Text size="sm">Not updated:</Text>
              <List size="sm">{outcome.failed.map((f) => <List.Item key={f.id}>Analysis #{f.id}: {f.reason}</List.Item>)}</List>
            </>
          )}
        </Alert>
      )}

      {list.error && <Alert color="red">{(list.error as Error).message}</Alert>}
      <Text size="sm" c="dimmed">{list.isLoading ? 'Loading…' : `${rows.length} analys${rows.length === 1 ? 'is' : 'es'}`}</Text>
      <Stack>
        {rows.map((f) => (
          <AnalysisCard key={f.id} f={f} fixStatus={fixById.get(f.id)} fixLoaded={Boolean(fixes.data)} selected={selected.has(f.id)} onToggle={() => toggle(f)} canReopen={Boolean(perms.data?.canManage)} onAction={(action) => open({ kind: 'single', action, count: 1, ids: [{ id: f.id, version: f.reviewVersion }] })} onReopened={refresh} />
        ))}
        {list.data && !rows.length && <Alert>{status === 'pending' ? 'No pending analyses in this scope. Failed tests are analysed automatically after each execution.' : 'No analyses in this view.'}</Alert>}
      </Stack>

      <Modal opened={Boolean(confirm)} onClose={() => !busy && setConfirm(null)} title={confirm ? `${actionLabel(confirm.action)}${confirm.kind !== 'single' ? ` — ${confirm.count} analys${confirm.count === 1 ? 'is' : 'es'}` : ` — analysis #${confirm.ids![0]!.id}`}` : ''}>
        {confirm && (
          <Stack>
            <Text size="sm">
              {confirm.kind === 'all'
                ? `This ${confirm.action === 'approve' ? 'approves' : 'dismisses'} all ${confirm.count} Pending analyses that match the current filters${activeFilters ? '' : ' (no filters: the whole queue)'}. If the number has changed by the time you confirm, nothing is changed and you are asked again.`
                : confirm.kind === 'selected'
                  ? `This ${confirm.action === 'approve' ? 'approves' : 'dismisses'} the ${confirm.count} selected analyses. Any that are no longer Pending, or that someone changed meanwhile, are skipped and listed.`
                  : confirm.action === 'confirm_defect'
                    ? 'Approves the analysis as an application defect and creates a bug DRAFT. Nothing is sent to Azure DevOps until the draft is approved and published.'
                    : confirm.action === 'accept_fix'
                      ? 'Approves the analysis and accepts its proposed script correction. The script is not changed now: the fix is applied the next time the script is regenerated with UAT feedback (Automation Management › Review › Regenerate with UAT feedback), as long as this is still the latest failure of the test. The new version is staged and still needs your approval before promotion.'
                      : `This ${confirm.action === 'dismiss' ? 'dismisses' : 'approves'} the analysis.`}
            </Text>
            <Text size="xs" c="dimmed">The review status changes; the AI classification, analysis, execution result and evidence are kept. The action is recorded with your name.</Text>
            <Textarea label={confirm.action === 'confirm_defect' ? 'Verification note (how was it reproduced?)' : 'Comment (optional)'} minRows={2} value={comment} onChange={(e) => setComment(e.currentTarget.value)} />
            <Group justify="flex-end">
              <Button variant="default" disabled={busy} onClick={() => setConfirm(null)}>Cancel</Button>
              <Button loading={busy} color={confirm.action === 'dismiss' ? 'gray' : confirm.action === 'confirm_defect' ? 'red' : 'teal'} onClick={run}>
                {confirm.kind === 'single' ? actionLabel(confirm.action) : `${confirm.action === 'approve' ? 'Approve' : 'Dismiss'} ${confirm.count}`}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}

function AnalysisCard({ f, fixStatus, fixLoaded, selected, onToggle, onAction, canReopen, onReopened }: { f: any; fixStatus?: AcceptedFix; fixLoaded: boolean; selected: boolean; onToggle: () => void; onAction: (a: Pending['action']) => void; canReopen: boolean; onReopened: () => void }) {
  const [showHistory, setShowHistory] = useState(false);
  const pending = f.reviewStatus === 'pending';
  return (
    <Paper withBorder p="md" style={{ borderLeft: `4px solid var(--mantine-color-${PRIORITY_COLOR[f.priority]}-6)` }}>
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Group align="flex-start" gap="sm" wrap="nowrap">
          <Checkbox mt={4} aria-label={`Select analysis ${f.id}`} checked={selected} disabled={!pending} onChange={onToggle} />
          <div>
            <Group gap="xs">
              <Text size="sm" fw={600}>#{f.id}</Text>
              <Tooltip label={`Priority from ${f.priorityReason}`}><Badge color={PRIORITY_COLOR[f.priority]} variant="light">{f.priority}</Badge></Tooltip>
              <CategoryBadge category={f.category} />
              <Text size="xs" c="dimmed">{f.broadClass}{f.inconclusive ? ' · inconclusive' : ''}</Text>
              <Badge variant="outline">{Math.round(f.confidence * 100)}% confidence</Badge>
              <MockBadge isMock={f.isMock} />
              <Badge color={STATUS_COLOR[f.reviewStatus]} variant="filled">{f.reviewStatus}</Badge>
              <Text size="xs" c="dimmed">analysed {fmtDate(f.createdAt)}</Text>
            </Group>
            <Group gap={6} mt={4}>
              <ExecBadge status={f.result.status === 'Failed' && f.result.timedOut ? 'Timed Out' : f.result.status} />
              <Anchor component={Link} to={`/results/${f.result.id}`} size="sm">{f.result.testCaseId ? `AQA-${f.result.testCaseId} ` : ''}{f.result.testCaseTitle ?? f.result.title}</Anchor>
              <Text size="xs" c="dimmed">·</Text>
              <Anchor component={Link} to={`/runs/${f.result.executionId}`} size="xs">{f.runId}</Anchor>
              {f.storyId && <Text size="xs" c="dimmed">· US{f.storyId}</Text>}
              {f.supersededBy && <Badge size="xs" variant="outline" color="gray">newer analysis #{f.supersededBy} exists</Badge>}
            </Group>
            {!pending && (
              <Text size="xs" mt={4}>
                <b>{DECISION_LABEL[f.reviewDecision] ?? f.reviewStatus}</b> by {f.reviewedBy ?? '—'} on {fmtDate(f.reviewedAt)}{f.reviewComment ? ` — “${f.reviewComment}”` : ''}
              </Text>
            )}
            {f.reviewStatus === 'approved' && f.reviewDecision === 'fix_accepted' && (fixStatus || !fixLoaded) && <FixStatusNote s={fixStatus} />}
          </div>
        </Group>
        <Group gap={6} wrap="nowrap">
          {pending ? (
            <>
              <Button size="xs" color="teal" variant="light" onClick={() => onAction('approve')}>Approve</Button>
              <Button size="xs" color="red" variant="light" onClick={() => onAction('confirm_defect')}>Confirm defect → bug draft</Button>
              {f.proposedScriptFix && <Button size="xs" variant="light" onClick={() => onAction('accept_fix')}>Accept script fix</Button>}
              <Button size="xs" variant="default" onClick={() => onAction('dismiss')}>Dismiss</Button>
            </>
          ) : (
            canReopen && !f.bugId && <ReopenButton id={f.id} status={f.reviewStatus} onDone={onReopened} />
          )}
          <Button size="xs" variant="subtle" leftSection={<IconHistory size={14} />} onClick={() => setShowHistory((v) => !v)}>History</Button>
        </Group>
      </Group>
      <Text size="sm" mt="sm"><b>Root cause:</b> {f.rootCause}</Text>
      <Text size="sm"><b>Recommended action:</b> {f.recommendedAction}</Text>
      {f.evidence.length > 0 && (
        <List size="xs" mt={4}>
          {f.evidence.slice(0, 6).map((e: string, i: number) => <List.Item key={i}>{e}</List.Item>)}
        </List>
      )}
      {f.proposedScriptFix && (
        <Section title={`Proposed automation fix — ${f.proposedScriptFix.file}`}>
          <Text size="sm">{f.proposedScriptFix.description}</Text>
          <Code block mt="xs">{f.proposedScriptFix.suggestedCode}</Code>
        </Section>
      )}
      {f.bugId && <Text size="xs" mt={4}>Bug draft #{f.bugId}</Text>}
      {showHistory && <ReviewHistory id={f.id} />}
    </Paper>
  );
}

function ReviewHistory({ id }: { id: number }) {
  const { data = [], isLoading } = useQuery<any[]>({ queryKey: ['analysis-reviews', id], queryFn: () => get(`/api/failures/${id}/reviews`) });
  if (isLoading) return null;
  if (!data.length) return <Text size="xs" c="dimmed" mt="sm">Not reviewed yet.</Text>;
  return (
    <Timeline mt="sm" bulletSize={14} lineWidth={2}>
      {data.map((h) => (
        <Timeline.Item key={h.id} title={<Text size="sm">{h.action} · {h.previousStatus} → {h.newStatus}{h.decision && h.decision !== h.newStatus ? ` (${DECISION_LABEL[h.decision] ?? h.decision})` : ''}</Text>}>
          <Text size="xs" c="dimmed">{fmtDate(h.createdAt)} · {h.actor} · {h.actionType}{h.batchId ? ` (batch #${h.batchId})` : ''}</Text>
          {h.comment && <Text size="xs">“{h.comment}”</Text>}
        </Timeline.Item>
      ))}
    </Timeline>
  );
}

function ReopenButton({ id, status, onDone }: { id: number; status: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button size="xs" variant="light" leftSection={<IconRotate size={14} />} onClick={() => setOpen(true)}>Reopen</Button>
      <Modal opened={open} onClose={() => setOpen(false)} title={`Reopen ${status} analysis #${id}`}>
        <Stack>
          <Text size="sm">The analysis returns to Pending. Its earlier review stays in the history.</Text>
          <Textarea label="Reason (required, audited)" minRows={2} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              loading={busy}
              disabled={reason.trim().length < 10}
              onClick={async () => {
                setBusy(true);
                try {
                  await post(`/api/failures/${id}/reopen`, { confirm: true, reason });
                  notifyOk(`Analysis #${id} is pending again`);
                  setOpen(false);
                  onDone();
                } catch (e) {
                  notifyError(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Reopen
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
