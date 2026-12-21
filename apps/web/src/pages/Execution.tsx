import { Alert, Anchor, Badge, Button, Checkbox, Code, Group, Loader, Paper, ScrollArea, SegmentedControl, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ExecutionDto, TestCaseDto } from '@aqa/shared';
import { get, post, notifyError, notifyOk, withToken } from '../api';
import { CategoryBadge, ExecBadge, MockBadge, ResultBar, Section, fmtDate } from '../components/common';
import { StorySelect } from '../components/StorySelect';
import { OutcomeFilter, matchesOutcome, type OutcomeFilterValue } from '../components/OutcomeFilter';

const STATE_COLOR: Record<string, string> = { pending_approval: 'yellow', queued: 'blue', running: 'indigo', completed: 'teal', failed: 'red', cancelled: 'gray', blocked: 'orange' };

export function ExecutionPage() {
  const { id } = useParams();
  return (
    <Stack>
      <Title order={2}>Run Tests</Title>
      <Text size="sm" c="dimmed">Request and approve test runs. Latest results, every execution and all test runs are in the <Anchor component={Link} to="/results">Execution Centre</Anchor>.</Text>
      <NewExecution />
      <AwaitingApproval />
      <RunQueue />
      {id &&<ExecutionDetail id={Number(id)} />}
      <ExecutionList />
    </Stack>
  );
}

function NewExecution() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => get('/api/config') });
  const [scope, setScope] = useState<'story' | 'regression'>('story');
  const [storyId, setStoryId] = useState<number | ''>('');
  const [env, setEnv] = useState<string | null>('uat');
  const [grep, setGrep] = useState('@smoke');
  const [headed, setHeaded] = useState(false);
  const [separate, setSeparate] = useState(false);
  const [runName, setRunName] = useState('');
  const [runType, setRunType] = useState<string | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const cases = useQuery<TestCaseDto[]>({ queryKey: ['test-cases', 'exec', storyId], queryFn: () => get(`/api/test-cases?storyId=${storyId}&reviewStatus=approved`), enabled: scope === 'story' && Boolean(storyId) });
  const runnable = (cases.data ?? []).filter((c) => c.automationStatus === 'Automated');

  const submit = async () => {
    setBusy(true);
    try {
      if (scope === 'story' && separate) {
        // One execution per test case: they run one after another, each with its own result and evidence.
        const ids: number[] = [];
        for (const tc of selected) ids.push((await post('/api/executions', { scope, storyId, environment: env, testCaseIds: [tc], headed, executionType: runType ?? undefined, name: runName.trim() ? `${runName.trim()} · AQA-${tc}` : undefined })).id);
        notifyOk(`Executions #${ids.join(', #')} requested — each needs approval before it runs.`);
        qc.invalidateQueries({ queryKey: ['executions'] });
        navigate(`/executions/${ids[0]}`);
      } else {
        const common = { headed, executionType: runType ?? undefined, name: runName.trim() || undefined };
        const r = await post('/api/executions', scope === 'story' ? { scope, storyId, environment: env, testCaseIds: selected, ...common } : { scope, environment: env, grep, ...common });
        notifyOk(`Execution #${r.id} requested — it needs approval before it runs.`);
        qc.invalidateQueries({ queryKey: ['executions'] });
        navigate(`/executions/${r.id}`);
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Request an execution">
      <Stack>
        <Group align="flex-end">
          <SegmentedControl value={scope} onChange={(v) => setScope(v as any)} data={[{ value: 'story', label: 'User Story regression' }, { value: 'regression', label: 'Broader regression (grep)' }]} />
          <Select label="Environment" data={cfg.data?.regression.allowedEnvs ?? ['uat']} value={env} onChange={setEnv} w={140} description="UAT only; production is refused" />
          {scope === 'story' ? (
            <StorySelect label="User story" value={storyId} onChange={(v) => { setStoryId(v ?? ''); setSelected([]); }} w={320} />
          ) : (
            <TextInput label="Playwright --grep" value={grep} onChange={(e) => setGrep(e.currentTarget.value)} w={260} />
          )}
          <TextInput label="Run name (optional)" placeholder="default: story, cases, environment" value={runName} onChange={(e) => setRunName(e.currentTarget.value)} w={240} />
          <Select label="Execution type" clearable placeholder="auto (Retest if all failed)" data={['Automated', 'Retest']} value={runType} onChange={setRunType} w={190} />
          <Stack gap={4}>
            <Checkbox label="Headed (show the browser)" checked={headed} onChange={(e) => setHeaded(e.currentTarget.checked)} />
            {scope === 'story' && <Checkbox label="One execution per test case" checked={separate} onChange={(e) => setSeparate(e.currentTarget.checked)} />}
          </Stack>
          <Button loading={busy} disabled={scope === 'story' ? !storyId || !selected.length : !grep.trim()} onClick={submit}>
            Request execution
          </Button>
        </Group>
        {scope === 'story' && storyId && (
          <Stack gap={4}>
            {cases.isLoading && <Loader size="sm" />}
            {(cases.data ?? []).map((c) => (
              <Checkbox
                key={c.id}
                disabled={c.automationStatus !== 'Automated'}
                checked={selected.includes(c.id)}
                onChange={() => setSelected((s) => (s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id]))}
                label={`AQA-${c.id} ${c.title}${c.automationStatus !== 'Automated' ? ` — ${c.automationStatus} (promote its script first)` : ''}`}
              />
            ))}
            {cases.data && !cases.data.length && <Text size="sm" c="dimmed">No approved test cases for this story.</Text>}
            {runnable.length > 0 && (
              <Anchor size="sm" onClick={() => setSelected(runnable.map((c) => c.id))}>Select all automated ({runnable.length})</Anchor>
            )}
          </Stack>
        )}
      </Stack>
    </Section>
  );
}

/** Requests waiting for approval, approvable one by one or in bulk, always at the top. */
function AwaitingApproval() {
  const qc = useQueryClient();
  const { data = [] } = useQuery<ExecutionDto[]>({ queryKey: ['executions'], queryFn: () => get('/api/executions'), refetchInterval: 5000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const pending = data.filter((e) => e.state === 'pending_approval').sort((a, b) => a.id - b.id);
  const selected = picked.filter((id) => pending.some((e) => e.id === id));
  if (!pending.length) return null;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['executions'] });
    qc.invalidateQueries({ queryKey: ['execution'] });
  };
  const act = async (key: string, fn: () => Promise<any>, msg: string) => {
    setBusy(key);
    try {
      await fn();
      notifyOk(msg);
      refresh();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };
  const bulk = async (action: 'approve' | 'cancel', ids: number[]) => {
    const envs = [...new Set(pending.filter((e) => ids.includes(e.id)).map((e) => e.environment.toUpperCase()))].join(', ');
    const tests = pending.filter((e) => ids.includes(e.id)).reduce((n, e) => n + (e.testCaseIds.length || 0), 0);
    const question =
      action === 'approve'
        ? `Approve ${ids.length} run(s) (${tests} test(s)) against ${envs}? They run one at a time, in order.`
        : `Cancel ${ids.length} waiting run(s)? They will not run.`;
    if (!window.confirm(question)) return;
    setBusy(`bulk-${action}`);
    try {
      const r = await post('/api/executions/bulk', { confirm: true, action, ids });
      const verb = action === 'approve' ? 'approved and queued' : 'cancelled';
      if (r.failed.length) notifyError(new Error(`${r.succeeded.length} ${verb}; ${r.failed.length} could not be processed: ${r.failed.map((f: any) => `RUN #${f.id}: ${f.error}`).join(' · ')}`));
      else notifyOk(`${r.succeeded.length} run(s) ${verb}.`);
      setPicked([]);
      refresh();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };
  const allPicked = selected.length === pending.length;
  return (
    <Paper withBorder p="md" style={{ borderLeft: '4px solid var(--mantine-color-yellow-6)' }}>
      <Group justify="space-between" mb="xs">
        <Group gap="sm">
          <Checkbox
            aria-label="Select all waiting runs"
            checked={allPicked}
            indeterminate={selected.length > 0 && !allPicked}
            onChange={() => setPicked(allPicked ? [] : pending.map((e) => e.id))}
          />
          <Text fw={700}>Waiting for your approval ({pending.length})</Text>
          {selected.length > 0 && <Text size="sm" c="dimmed">{selected.length} selected</Text>}
        </Group>
        <Group gap="xs">
          {selected.length > 0 ? (
            <>
              <Button size="xs" color="teal" loading={busy === 'bulk-approve'} disabled={Boolean(busy)} onClick={() => bulk('approve', selected)}>Approve &amp; run selected ({selected.length})</Button>
              <Button size="xs" color="gray" variant="light" loading={busy === 'bulk-cancel'} disabled={Boolean(busy)} onClick={() => bulk('cancel', selected)}>Cancel selected</Button>
              <Button size="xs" variant="subtle" onClick={() => setPicked([])}>Clear</Button>
            </>
          ) : (
            pending.length > 1 && (
              <>
                <Button size="xs" color="teal" loading={busy === 'bulk-approve'} disabled={Boolean(busy)} onClick={() => bulk('approve', pending.map((e) => e.id))}>Approve &amp; run all ({pending.length})</Button>
                <Button size="xs" color="gray" variant="light" loading={busy === 'bulk-cancel'} disabled={Boolean(busy)} onClick={() => bulk('cancel', pending.map((e) => e.id))}>Cancel all</Button>
              </>
            )
          )}
        </Group>
      </Group>
      <ScrollArea.Autosize mah={420}>
        <Stack gap="xs">
          {pending.map((e) => (
            <Group key={e.id} justify="space-between" wrap="nowrap">
              <Group gap="sm" wrap="nowrap">
                <Checkbox
                  aria-label={`Select ${e.runId}`}
                  checked={selected.includes(e.id)}
                  onChange={() => setPicked((s) => (s.includes(e.id) ? s.filter((x) => x !== e.id) : [...s, e.id]))}
                />
                <div>
                  <Group gap="xs">
                    <Anchor component={Link} to={`/executions/${e.id}`} fw={600}>{e.runId}</Anchor>
                    <Text size="sm">{e.name}</Text>
                    <Badge variant="outline" size="sm">{e.executionType}</Badge>
                    {e.headed && <Badge variant="outline" size="sm">headed</Badge>}
                  </Group>
                  <Text size="xs" c="dimmed">
                    {e.scope === 'story' ? `US${e.storyId}: ${e.testCaseIds.map((x) => `AQA-${x}`).join(', ')}` : `grep ${e.grep}`} · {e.environment.toUpperCase()} · requested by {e.requestedBy} {fmtDate(e.requestedAt)}
                  </Text>
                </div>
              </Group>
              <Group gap="xs" wrap="nowrap">
                <Button size="xs" color="teal" variant="light" loading={busy === `one-${e.id}`} disabled={Boolean(busy)} onClick={() => window.confirm(`Approve ${e.runId} and run ${e.testCaseIds.length || 'the selected'} test(s) against ${e.environment.toUpperCase()}?`) && act(`one-${e.id}`, () => post(`/api/executions/${e.id}/approve`, { confirm: true }), `${e.runId} approved and queued`)}>
                  Approve &amp; run
                </Button>
                <Button size="xs" color="gray" variant="subtle" disabled={Boolean(busy)} onClick={() => act(`one-${e.id}`, () => post(`/api/executions/${e.id}/cancel`), `${e.runId} cancelled`)}>Cancel</Button>
              </Group>
            </Group>
          ))}
        </Stack>
      </ScrollArea.Autosize>
      <Text size="xs" c="dimmed" mt="xs">Approved runs queue and run one at a time, in order. Tick runs to approve or cancel several at once.</Text>
    </Paper>
  );
}

/**
 * Approved runs that are running or waiting their turn. Runs execute one at a time, so at most one is Running.
 * Cancelling a queued run means it never starts; cancelling the running one stops its Playwright process and records
 * the run as Cancelled (results already finished in that run are kept). Queued runs are cancelled before the running
 * one, so the next run in line does not start in between.
 */
function RunQueue() {
  const qc = useQueryClient();
  const { data = [] } = useQuery<ExecutionDto[]>({ queryKey: ['executions'], queryFn: () => get('/api/executions'), refetchInterval: 5000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const active = data.filter((e) => e.state === 'running' || e.state === 'queued').sort((a, b) => (a.state === b.state ? a.id - b.id : a.state === 'running' ? -1 : 1));
  const selected = picked.filter((id) => active.some((e) => e.id === id));
  if (!active.length) return null;

  const cancel = async (ids: number[]) => {
    const rows = active.filter((e) => ids.includes(e.id));
    const running = rows.filter((e) => e.state === 'running');
    const queued = rows.filter((e) => e.state === 'queued');
    const parts = [
      queued.length ? `${queued.length} queued run(s) will not start` : '',
      running.length ? `the running test${running.length > 1 ? 's' : ''} (${running.map((e) => e.runId).join(', ')}) will be stopped now and recorded as Cancelled` : '',
    ].filter(Boolean);
    if (!window.confirm(`Cancel ${rows.length} run(s)? ${parts.join('; ')}.`)) return;
    setBusy('cancel');
    const failed: string[] = [];
    let done = 0;
    try {
      if (queued.length) {
        // Queued first, so the next run in line cannot start when the running one stops.
        const r = await post('/api/executions/bulk', { confirm: true, action: 'cancel', ids: queued.map((e) => e.id) });
        done += r.succeeded.length;
        failed.push(...r.failed.map((f: any) => `RUN #${f.id}: ${f.error}`));
      }
      for (const e of running) {
        try {
          await post(`/api/executions/${e.id}/cancel`);
          done += 1;
        } catch (err) {
          failed.push(`${e.runId}: ${(err as Error).message}`);
        }
      }
      if (failed.length) notifyError(new Error(`${done} cancelled; ${failed.length} could not be cancelled: ${failed.join(' · ')}`));
      else notifyOk(`${done} run(s) cancelled.`);
      setPicked([]);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
      qc.invalidateQueries({ queryKey: ['executions'] });
      qc.invalidateQueries({ queryKey: ['execution'] });
    }
  };

  const allPicked = selected.length === active.length;
  const runningCount = active.filter((e) => e.state === 'running').length;
  return (
    <Paper withBorder p="md" style={{ borderLeft: '4px solid var(--mantine-color-indigo-6)' }}>
      <Group justify="space-between" mb="xs">
        <Group gap="sm">
          <Checkbox
            aria-label="Select all running and queued runs"
            checked={allPicked}
            indeterminate={selected.length > 0 && !allPicked}
            onChange={() => setPicked(allPicked ? [] : active.map((e) => e.id))}
          />
          <Text fw={700}>Running &amp; queued ({runningCount} running, {active.length - runningCount} queued)</Text>
          {selected.length > 0 && <Text size="sm" c="dimmed">{selected.length} selected</Text>}
        </Group>
        <Group gap="xs">
          {selected.length > 0 ? (
            <>
              <Button size="xs" color="red" variant="light" loading={busy === 'cancel'} disabled={Boolean(busy)} onClick={() => cancel(selected)}>Cancel selected ({selected.length})</Button>
              <Button size="xs" variant="subtle" onClick={() => setPicked([])}>Clear</Button>
            </>
          ) : (
            <Button size="xs" color="red" variant="light" loading={busy === 'cancel'} disabled={Boolean(busy)} onClick={() => cancel(active.map((e) => e.id))}>Cancel all ({active.length})</Button>
          )}
        </Group>
      </Group>
      <ScrollArea.Autosize mah={360}>
        <Stack gap="xs">
          {active.map((e, i) => (
            <Group key={e.id} justify="space-between" wrap="nowrap">
              <Group gap="sm" wrap="nowrap">
                <Checkbox
                  aria-label={`Select ${e.runId}`}
                  checked={selected.includes(e.id)}
                  onChange={() => setPicked((s) => (s.includes(e.id) ? s.filter((x) => x !== e.id) : [...s, e.id]))}
                />
                <div>
                  <Group gap="xs">
                    <Anchor component={Link} to={`/executions/${e.id}`} fw={600}>{e.runId}</Anchor>
                    <Badge color={STATE_COLOR[e.state]} size="sm">{e.state === 'running' ? 'Running' : `Queued #${i + 1 - runningCount}`}</Badge>
                    <Text size="sm">{e.name}</Text>
                    {e.headed && <Badge variant="outline" size="sm">headed</Badge>}
                  </Group>
                  <Text size="xs" c="dimmed">
                    {e.scope === 'story' ? `US${e.storyId}: ${e.testCaseIds.map((x) => `AQA-${x}`).join(', ')}` : `grep ${e.grep}`} · {e.environment.toUpperCase()} · {e.state === 'running' ? `started ${fmtDate(e.startedAt)}` : `approved by ${e.approvedBy ?? '—'}`}
                  </Text>
                </div>
              </Group>
              <Button size="xs" color="red" variant="subtle" disabled={Boolean(busy)} onClick={() => cancel([e.id])}>{e.state === 'running' ? 'Stop' : 'Cancel'}</Button>
            </Group>
          ))}
        </Stack>
      </ScrollArea.Autosize>
      <Text size="xs" c="dimmed" mt="xs">Runs execute one at a time. Cancelling a queued run means it never starts; stopping the running one ends its test now and records it as Cancelled.</Text>
    </Paper>
  );
}

function ExecutionList() {
  const { data = [] } = useQuery<ExecutionDto[]>({ queryKey: ['executions'], queryFn: () => get('/api/executions'), refetchInterval: 5000 });
  return (
    <Section title="Executions">
      <Table striped highlightOnHover>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Run</Table.Th>
            <Table.Th>Name · type</Table.Th>
            <Table.Th>Env</Table.Th>
            <Table.Th>State</Table.Th>
            <Table.Th>Results</Table.Th>
            <Table.Th>Requested</Table.Th>
            <Table.Th>Approved by</Table.Th>
            <Table.Th>Executed by</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {data.map((e) => (
            <Table.Tr key={e.id}>
              <Table.Td><Anchor component={Link} to={`/executions/${e.id}`}>{e.runId}</Anchor></Table.Td>
              <Table.Td><Text size="sm">{e.name ?? (e.scope === 'story' ? `US${e.storyId} (${e.testCaseIds.length})` : `grep ${e.grep}`)}</Text><Text size="xs" c="dimmed">{e.executionType}</Text></Table.Td>
              <Table.Td>{e.environment}</Table.Td>
              <Table.Td><Badge color={STATE_COLOR[e.state]}>{e.state.replace('_', ' ')}</Badge></Table.Td>
              <Table.Td>{e.summary ? `${e.summary.passed} passed · ${e.summary.failed} failed${e.summary.timedOut ? ` · ${e.summary.timedOut} timed out` : ''} · ${e.summary.blocked + e.summary.notRun + e.summary.skipped} other` : '—'}</Table.Td>
              <Table.Td><Text size="xs">{fmtDate(e.requestedAt)} by {e.requestedBy}</Text></Table.Td>
              <Table.Td>{e.approvedBy ?? '—'}</Table.Td>
              <Table.Td><Text size="xs">{e.executedBy ?? '—'}</Text></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Section>
  );
}

function ExecutionDetail({ id }: { id: number }) {
  const qc = useQueryClient();
  const { data: e } = useQuery({
    queryKey: ['execution', id],
    queryFn: () => get(`/api/executions/${id}`),
    refetchInterval: (q) => (['queued', 'running'].includes((q.state.data as any)?.state) ? 2000 : false),
  });
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<OutcomeFilterValue>('all');
  if (!e) return null;
  const shown = e.results.filter((r: any) => matchesOutcome(r.status, outcome));
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => {
    setBusy(true);
    try {
      notifyOk(msg(await fn()));
      qc.invalidateQueries({ queryKey: ['execution', id] });
      qc.invalidateQueries({ queryKey: ['executions'] });
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };
  const s = e.summary;
  return (
    <Paper withBorder p="md">
      <Stack>
        <Group justify="space-between">
          <Group>
            <Title order={4}>{e.runId} · {e.name}</Title>
            <Anchor component={Link} to={`/runs/${e.id}`} size="sm">Test run details</Anchor>
            <Badge color={STATE_COLOR[e.state]} size="lg">{e.state.replace('_', ' ')}</Badge>
            {e.headed && <Badge variant="outline">headed</Badge>}
            {e.state === 'running' && <Loader size="sm" />}
          </Group>
          <Group>
            {e.state === 'pending_approval' && (
              <Button color="teal" loading={busy} onClick={() => window.confirm(`Run ${e.testCaseIds.length || 'the selected'} test(s) against ${e.environment.toUpperCase()}? The tests create and clean up their own data on the dedicated automation cases.`) && act(() => post(`/api/executions/${id}/approve`, { confirm: true }), () => 'Execution approved and queued')}>
                Approve &amp; run on {e.environment.toUpperCase()}
              </Button>
            )}
            {['pending_approval', 'queued', 'running'].includes(e.state) && (
              <Button color="gray" variant="light" loading={busy} onClick={() => act(() => post(`/api/executions/${id}/cancel`), () => 'Cancelled')}>Cancel</Button>
            )}
            {e.state === 'completed' && !e.adoRunId && (
              <Button variant="light" loading={busy} onClick={() => window.confirm('Publish these results as a test run in Azure DevOps Test Plans?') && act(() => post(`/api/executions/${id}/publish`, { confirm: true }), (r) => `Azure DevOps test run ${r.runId}: ${r.results} result(s), ${r.attached} attachment(s)`)}>
                Publish results to Azure DevOps
              </Button>
            )}
            {e.adoRunId && <Badge variant="outline">Azure test run {e.adoRunId}</Badge>}
          </Group>
        </Group>
        <Text size="sm" c="dimmed">
          {e.scope === 'story' ? `User story ${e.storyId}` : `Regression grep ${e.grep}`} · {e.environment} · spec(s): {e.specFiles.join(', ') || 'all (grep)'} · started {fmtDate(e.startedAt)} · finished {fmtDate(e.finishedAt)} · exit code {e.exitCode ?? '—'}
        </Text>
        {e.error && <Alert color={e.state === 'completed' ? 'yellow' : 'red'} style={{ whiteSpace: 'pre-wrap' }}>{e.error}</Alert>}
        {s && <ResultBar passed={s.passed} failed={s.failed} other={s.skipped + s.blocked + s.notRun} />}
        {e.analyzerSummary && <Text size="xs" c="dimmed">Regression framework analyzer: provider {typeof e.analyzerSummary.provider === 'object' && e.analyzerSummary.provider ? `${e.analyzerSummary.provider.name}${e.analyzerSummary.provider.model ? ` (${e.analyzerSummary.provider.model})` : ''}` : (e.analyzerSummary.provider ?? '—')}{e.analyzerSummary.isMock ? ' (mock rules)' : ''}</Text>}
        {e.results.length > 0 && <OutcomeFilter statuses={e.results.map((r: any) => r.status)} value={outcome} onChange={setOutcome} />}
        <Table withTableBorder>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Test</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th>Duration</Table.Th>
              <Table.Th>Error</Table.Th>
              <Table.Th>Evidence</Table.Th>
              <Table.Th>AI analysis</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {shown.length === 0 && e.results.length > 0 && (
              <Table.Tr><Table.Td colSpan={6}><Text size="sm" c="dimmed">No {outcome} tests in this run.</Text></Table.Td></Table.Tr>
            )}
            {shown.map((r: any) => (
              <Table.Tr key={r.id}>
                <Table.Td maw={360}><Anchor component={Link} to={`/results/${r.id}`} size="sm">{r.title}</Anchor><Text size="xs" c="dimmed">{r.file}</Text></Table.Td>
                <Table.Td><ExecBadge status={r.status} /></Table.Td>
                <Table.Td>{(r.durationMs / 1000).toFixed(1)}s</Table.Td>
                <Table.Td maw={360}><Text size="xs" lineClamp={4} style={{ whiteSpace: 'pre-wrap' }}>{r.errorMessage ?? ''}</Text></Table.Td>
                <Table.Td>
                  <Stack gap={2}>
                    {r.attachments.map((a: any) => (
                      <Anchor key={a.id} href={withToken(`/api/attachments/${a.id}`)} target="_blank" size="xs">{a.kind}: {a.name}</Anchor>
                    ))}
                  </Stack>
                </Table.Td>
                <Table.Td>
                  {r.analysis ? (
                    <Stack gap={2}>
                      <Group gap={4}><CategoryBadge category={r.analysis.category} /><MockBadge isMock={r.analysis.isMock} /></Group>
                      <Text size="xs">{Math.round(r.analysis.confidence * 100)}% · <Anchor component={Link} to="/analysis" size="xs">review</Anchor></Text>
                    </Stack>
                  ) : r.status === 'Failed' ? (
                    <Button size="xs" variant="subtle" onClick={() => act(() => post(`/api/results/${r.id}/analyze`), () => 'Analysed')}>Analyse</Button>
                  ) : null}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <Text fw={600} size="sm">Log</Text>
        <ScrollArea h={260}><Code block>{e.logTail || '(no output yet)'}</Code></ScrollArea>
      </Stack>
    </Paper>
  );
}
