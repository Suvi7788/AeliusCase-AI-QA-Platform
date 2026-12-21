import { Alert, Anchor, Badge, Button, Group, NumberInput, Paper, Select, Stack, Table, Tabs, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { IconFilterOff, IconInfoCircle } from '@tabler/icons-react';
import { REPORT_OUTCOMES, EXECUTION_TYPES, FAILURE_CATEGORIES, BROAD_FAILURE_CLASSES } from '@aqa/shared';
import { get } from '../api';
import { CategoryBadge, ExecBadge, fmtDate } from '../components/common';
import { StorySelect } from '../components/StorySelect';
import { ExcludedBadge, ResolvedNote, RunStatusBadge, runLabel } from '../components/history';

const VIEWS = ['latest', 'executions', 'runs'] as const;
type View = (typeof VIEWS)[number];
const FILTER_KEYS = ['from', 'to', 'status', 'executedBy', 'requestedBy', 'runId', 'executionType', 'environment', 'storyId', 'suiteId', 'testCaseId', 'testId', 'category', 'excluded'] as const;
const RUN_STATUSES = ['Passed', 'Failed', 'Blocked', 'Incomplete', 'Running', 'Queued', 'Pending approval', 'Cancelled', 'Error'];
const secs = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

/**
 * EXECUTION CENTRE — three independent views of execution history over one set of combinable filters:
 * Latest Results (current QA position, one row per test), All Executions (every record) and Test Runs (grouped).
 */
export function ResultsPage() {
  const [params, setParams] = useSearchParams();
  const view = (VIEWS as readonly string[]).includes(params.get('view') ?? '') ? (params.get('view') as View) : 'latest';
  const qs = new URLSearchParams();
  for (const k of FILTER_KEYS) {
    const v = params.get(k);
    if (!v) continue;
    if (k === 'excluded' && view !== 'executions') continue;
    if (k === 'category' && view !== 'executions') continue;
    qs.set(k, v);
  }
  const endpoint = view === 'latest' ? '/api/history/latest' : view === 'executions' ? '/api/history/executions' : '/api/runs';
  const { data = [], isLoading, error } = useQuery<any[]>({ queryKey: ['history', view, qs.toString()], queryFn: () => get(`${endpoint}?${qs}`), refetchInterval: 15000 });
  const set = (k: string, v: string | number | null | undefined) => {
    const next = new URLSearchParams(params);
    if (v === null || v === undefined || v === '') next.delete(k);
    else next.set(k, String(v));
    setParams(next, { replace: true });
  };
  const setView = (v: string | null) => {
    const next = new URLSearchParams(params);
    next.set('view', v ?? 'latest');
    next.delete('status'); // statuses differ per view (test outcome vs run status)
    setParams(next, { replace: true });
  };
  const reset = () => setParams(new URLSearchParams({ view }), { replace: true });
  const num = (k: string) => (params.get(k) ? Number(params.get(k)) : '');
  const active = FILTER_KEYS.filter((k) => params.get(k)).length;
  const statusOptions = view === 'runs' ? RUN_STATUSES : [...REPORT_OUTCOMES];

  return (
    <Stack>
      <Title order={2}>Execution Centre</Title>
      <Tabs value={view} onChange={setView}>
        <Tabs.List>
          <Tabs.Tab value="latest">Latest Results</Tabs.Tab>
          <Tabs.Tab value="executions">All Executions</Tabs.Tab>
          <Tabs.Tab value="runs">Test Runs</Tabs.Tab>
        </Tabs.List>
      </Tabs>
      <Text size="sm" c="dimmed">
        {view === 'latest' && 'Current QA position: one row per test — its latest execution and its last valid (Passed / Failed / Timed Out) execution within the filters. Excluded records are ignored here and counted.'}
        {view === 'executions' && 'Complete history: every execution record, newest first. Nothing is ever removed; excluded records are shown and flagged.'}
        {view === 'runs' && 'Test runs with their results grouped. Counts ignore excluded records and show them separately.'}
      </Text>

      <Paper withBorder p="sm" radius="md">
        <Group align="flex-end" gap="xs">
          <TextInput label="From" type="date" w={145} value={params.get('from') ?? ''} onChange={(e) => set('from', e.currentTarget.value)} />
          <TextInput label="To" type="date" w={145} value={params.get('to') ?? ''} onChange={(e) => set('to', e.currentTarget.value)} />
          <Select label={view === 'runs' ? 'Run status' : view === 'latest' ? 'Latest status' : 'Status'} w={150} clearable data={statusOptions} value={params.get('status')} onChange={(v) => set('status', v)} />
          <TextInput label="Executed by" placeholder="runner, tester, pipeline" w={170} value={params.get('executedBy') ?? ''} onChange={(e) => set('executedBy', e.currentTarget.value)} />
          <TextInput label="Requested by" w={140} value={params.get('requestedBy') ?? ''} onChange={(e) => set('requestedBy', e.currentTarget.value)} />
          <TextInput label="Test run ID" placeholder="RUN-000055" w={130} value={params.get('runId') ?? ''} onChange={(e) => set('runId', e.currentTarget.value)} />
          <Select label="Execution type" w={140} clearable data={[...EXECUTION_TYPES]} value={params.get('executionType')} onChange={(v) => set('executionType', v)} />
          <TextInput label="Environment" w={110} value={params.get('environment') ?? ''} onChange={(e) => set('environment', e.currentTarget.value)} />
          <StorySelect label="User story" w={240} value={num('storyId')} onChange={(v) => set('storyId', v)} />
          <NumberInput label="Test suite (Azure)" w={140} hideControls value={num('suiteId')} onChange={(v) => set('suiteId', v || null)} />
          <NumberInput label="Test case (AQA-)" w={130} hideControls value={num('testCaseId')} onChange={(v) => set('testCaseId', v || null)} />
          {view === 'executions' && (
            <>
              <Select label="AI classification" w={200} clearable data={[{ group: 'Classification', items: [...BROAD_FAILURE_CLASSES] }, { group: 'Category', items: [...FAILURE_CATEGORIES] }]} value={params.get('category')} onChange={(v) => set('category', v)} />
              <Select label="Excluded records" w={150} data={[{ value: 'include', label: 'Show (flagged)' }, { value: 'only', label: 'Only excluded' }, { value: 'hide', label: 'Hide' }]} value={params.get('excluded') ?? 'include'} onChange={(v) => set('excluded', v === 'include' ? null : v)} />
            </>
          )}
          <Button variant="light" color="gray" leftSection={<IconFilterOff size={16} />} onClick={reset} disabled={!active} mb={1}>
            Reset filters{active ? ` (${active})` : ''}
          </Button>
        </Group>
        {params.get('testId') && (
          <Group gap="xs" mt="xs">
            <Badge variant="outline">Test #{params.get('testId')}</Badge>
            <Anchor size="xs" onClick={() => set('testId', null)}>clear</Anchor>
          </Group>
        )}
      </Paper>

      {error && <Alert color="red">{(error as Error).message}</Alert>}
      <Text size="sm" c="dimmed">{isLoading ? 'Loading…' : view === 'latest' ? `${data.length} test(s)` : view === 'executions' ? `${data.length} execution record(s)` : `${data.length} test run(s)`}</Text>
      {view === 'latest' && <LatestTable rows={data} />}
      {view === 'executions' && <ExecutionsTable rows={data} />}
      {view === 'runs' && <RunsTable rows={data} />}
    </Stack>
  );
}

const testName = (r: any) => (
  <>
    <Text size="sm">{r.testCaseId ? <b>AQA-{r.testCaseId} </b> : ''}{r.testCaseTitle ?? r.testName}</Text>
    {r.automationId && <Text size="xs" c="dimmed">id {r.automationId}</Text>}
  </>
);

function LatestTable({ rows }: { rows: any[] }) {
  const navigate = useNavigate();
  return (
    <Table striped highlightOnHover withTableBorder>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Test</Table.Th>
          <Table.Th>Story</Table.Th>
          <Table.Th>Latest execution</Table.Th>
          <Table.Th>
            <Tooltip multiline w={300} label="Most recent Passed, Failed or Timed Out execution. Differs from the latest execution when that was Blocked, Not Run or Skipped.">
              <Group gap={4}>Last valid execution <IconInfoCircle size={14} /></Group>
            </Tooltip>
          </Table.Th>
          <Table.Th>History</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((r) => (
          <Table.Tr key={r.testId} style={{ cursor: 'pointer' }} onClick={() => navigate(`/tests/${r.testId}`)}>
            <Table.Td maw={420}>{testName(r)}</Table.Td>
            <Table.Td>{r.storyId ? `US${r.storyId}` : '—'}</Table.Td>
            <Table.Td>
              {r.latest ? (
                <Stack gap={2}>
                  <Group gap={6}><ExecBadge status={r.latest.outcome} /><Anchor component={Link} size="xs" to={`/results/${r.latest.resultId}`} onClick={(e) => e.stopPropagation()}>{r.latest.runId}</Anchor></Group>
                  <Text size="xs" c="dimmed">{fmtDate(r.latest.at)}</Text>
                </Stack>
              ) : <Badge color="gray" variant="outline">only excluded records</Badge>}
            </Table.Td>
            <Table.Td>
              {r.lastValid ? (
                <Group gap={6}>
                  <ExecBadge status={r.lastValid.outcome} />
                  {r.lastValid.resultId !== r.latest?.resultId && <Anchor component={Link} size="xs" to={`/results/${r.lastValid.resultId}`} onClick={(e) => e.stopPropagation()}>{r.lastValid.runId}</Anchor>}
                </Group>
              ) : <Text size="xs" c="dimmed">none</Text>}
            </Table.Td>
            <Table.Td style={{ whiteSpace: 'nowrap' }}>
              <Text size="xs">{r.executions} execution(s) · {r.failures} failure(s){r.excluded ? ` · ${r.excluded} excluded` : ''}</Text>
              {r.resolved && <Badge size="xs" color="teal" variant="light">failure resolved by retest</Badge>}
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function ExecutionsTable({ rows }: { rows: any[] }) {
  const navigate = useNavigate();
  return (
    <Table striped highlightOnHover withTableBorder>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Record</Table.Th>
          <Table.Th>Test</Table.Th>
          <Table.Th>Status</Table.Th>
          <Table.Th>Executed</Table.Th>
          <Table.Th>Executed by</Table.Th>
          <Table.Th>Type · env</Table.Th>
          <Table.Th>Duration</Table.Th>
          <Table.Th>AI classification</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((r) => (
          <Table.Tr key={r.resultId} style={{ cursor: 'pointer', opacity: r.excluded ? 0.65 : 1 }} onClick={() => navigate(`/results/${r.resultId}`)}>
            <Table.Td>
              <Anchor component={Link} to={`/results/${r.resultId}`} onClick={(e) => e.stopPropagation()}>#{r.resultId}</Anchor>
              <Text size="xs" style={{ whiteSpace: 'nowrap' }}><Anchor component={Link} to={`/runs/${r.executionId}`} onClick={(e) => e.stopPropagation()}>{r.runId}</Anchor></Text>
            </Table.Td>
            <Table.Td maw={380}>
              {testName(r)}
              {r.failureReason && <Text size="xs" c="red" lineClamp={1}>{r.failureReason}</Text>}
            </Table.Td>
            <Table.Td style={{ whiteSpace: 'nowrap' }}>
              <Stack gap={2}>
                <Group gap={4}><ExecBadge status={r.outcome} />{r.flaky && <Badge size="xs" color="orange">flaky</Badge>}</Group>
                <ExcludedBadge e={r.excluded} />
                <ResolvedNote by={r.resolvedBy} />
              </Stack>
            </Table.Td>
            <Table.Td><Text size="xs">{fmtDate(r.executedAt)}</Text></Table.Td>
            <Table.Td><Text size="xs">{r.executedBy ?? '—'}</Text><Text size="xs" c="dimmed">req. {r.requestedBy}</Text></Table.Td>
            <Table.Td><Text size="xs">{r.executionType} · {r.environment}</Text></Table.Td>
            <Table.Td>{secs(r.durationMs)}</Table.Td>
            <Table.Td>
              {r.category ? <Group gap={4}><CategoryBadge category={r.category} /><Text size="xs" c="dimmed">{r.broadClass}</Text></Group> : r.outcome === 'Failed' || r.outcome === 'Timed Out' ? <Badge color="yellow" variant="light">not analysed</Badge> : null}
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function RunsTable({ rows }: { rows: any[] }) {
  const navigate = useNavigate();
  return (
    <Table striped highlightOnHover withTableBorder>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Run</Table.Th>
          <Table.Th>Name</Table.Th>
          <Table.Th>Status</Table.Th>
          <Table.Th>Results</Table.Th>
          <Table.Th>Type · env</Table.Th>
          <Table.Th>Executed by</Table.Th>
          <Table.Th>Requested · approved</Table.Th>
          <Table.Th>Started · ended</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((r) => (
          <Table.Tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/runs/${r.id}`)}>
            <Table.Td style={{ whiteSpace: 'nowrap' }}><Anchor component={Link} to={`/runs/${r.id}`} onClick={(e) => e.stopPropagation()}>{runLabel(r.id)}</Anchor></Table.Td>
            <Table.Td maw={280}><Text size="sm">{r.name ?? '—'}</Text>{r.storyId && <Text size="xs" c="dimmed">US{r.storyId}{r.adoSuiteId ? ` · suite ${r.adoSuiteId}` : ''}{r.adoPlanId ? ` · plan ${r.adoPlanId}` : ''}</Text>}</Table.Td>
            <Table.Td style={{ minWidth: 110 }}><RunStatusBadge status={r.status} /></Table.Td>
            <Table.Td style={{ whiteSpace: 'nowrap' }}><RunCounts c={r.counts} /></Table.Td>
            <Table.Td><Text size="xs">{r.executionType} · {r.environment}</Text>{r.source === 'recorded' && <Text size="xs" c="dimmed">recorded</Text>}</Table.Td>
            <Table.Td><Text size="xs">{r.executedBy ?? '—'}</Text></Table.Td>
            <Table.Td><Text size="xs">{r.requestedBy}</Text><Text size="xs" c="dimmed">{r.approvedBy ?? 'no approval'}</Text></Table.Td>
            <Table.Td><Text size="xs">{fmtDate(r.startedAt ?? r.requestedAt)}</Text><Text size="xs" c="dimmed">{fmtDate(r.finishedAt)}</Text></Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/** Per-run counts as text (with the status colours only as an accent). */
export function RunCounts({ c }: { c: { total: number; passed: number; failed: number; timedOut: number; skipped: number; blocked: number; notRun: number; excluded: number } }) {
  const parts: [string, number, string][] = [
    ['passed', c.passed, 'teal'],
    ['failed', c.failed, 'red'],
    ['timed out', c.timedOut, 'red'],
    ['skipped', c.skipped, 'dimmed'],
    ['blocked', c.blocked, 'orange'],
    ['not run', c.notRun, 'dimmed'],
    ['excluded', c.excluded, 'dimmed'],
  ];
  return (
    <Stack gap={0}>
      <Text size="xs" fw={600}>{c.total} test(s)</Text>
      <Text size="xs">
        {parts.filter(([, n]) => n > 0).map(([label, n, color], i) => (
          <Text span key={label} size="xs" c={color}>{i ? ' · ' : ''}{n} {label}</Text>
        ))}
      </Text>
    </Stack>
  );
}
