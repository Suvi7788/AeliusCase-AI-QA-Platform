import { Alert, Anchor, Badge, Code, Group, ScrollArea, SimpleGrid, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get } from '../api';
import { CategoryBadge, ExecBadge, Section, fmtDate } from '../components/common';
import { ExcludedBadge, ExclusionControl, ResolvedNote, RunStatusBadge } from '../components/history';
import { RunCounts } from './Results';
import { useState } from 'react';
import { OutcomeFilter, matchesOutcome, type OutcomeFilterValue } from '../components/OutcomeFilter';

const secs = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>{label}</Text>
      <Text size="sm" component="div">{children}</Text>
    </div>
  );
}

/** One test run: who requested, approved and executed it, its counts and every result (excluded ones flagged). */
export function RunDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<OutcomeFilterValue>('all');
  const { data, error } = useQuery<any>({ queryKey: ['run', id], queryFn: () => get(`/api/runs/${id}`), refetchInterval: (q) => (['Running', 'Queued'].includes((q.state.data as any)?.run?.status) ? 3000 : false) });
  if (error) return <Alert color="red">{(error as Error).message}</Alert>;
  if (!data) return null;
  const r = data.run;
  const shown = data.results.filter((x: any) => matchesOutcome(x.outcome, outcome));
  return (
    <Stack>
      <div>
        <Text size="sm" c="dimmed"><Anchor component={Link} to="/results?view=runs" size="sm">Execution Centre › Test Runs</Anchor> › {r.runId}</Text>
        <Group gap="sm">
          <Title order={2}>{r.runId}</Title>
          <RunStatusBadge status={r.status} />
          <Badge variant="outline">{r.executionType}</Badge>
          {r.source === 'recorded' && <Tooltip label="Results recorded through the API (manual testing or a CI/CD pipeline); the platform did not execute these tests."><Badge variant="outline" color="gray">recorded</Badge></Tooltip>}
        </Group>
        <Text>{r.name}</Text>
      </div>
      <Section title="Run summary">
        <SimpleGrid cols={{ base: 2, md: 4 }} spacing="xs">
          <Field label="Environment">{r.environment.toUpperCase()}{r.headed ? ' · headed' : ''}</Field>
          <Field label="User story">{r.storyId ? <Anchor component={Link} to={`/stories/${r.storyId}`}>US {r.storyId}</Anchor> : '—'}</Field>
          <Field label="Test plan · suite">{r.adoPlanId ?? '—'} · {r.adoSuiteId ?? '—'}</Field>
          <Field label="Results"><RunCounts c={r.counts} /></Field>
          <Field label="Requested by">{r.requestedBy} · {fmtDate(r.requestedAt)}</Field>
          <Field label="Approved by">{r.approvedBy ?? (r.source === 'recorded' ? 'not applicable (recorded)' : '—')}</Field>
          <Field label="Executed by">{r.executedBy ?? '—'}</Field>
          <Field label="External reference">{r.externalRef ? <Text size="xs" style={{ wordBreak: 'break-all' }}>{r.externalRef}</Text> : '—'}</Field>
          <Field label="Started">{fmtDate(r.startedAt)}</Field>
          <Field label="Ended">{fmtDate(r.finishedAt)}</Field>
          <Field label="Duration">{secs(r.durationMs)}</Field>
          <Field label="Selection">{r.grep ? <Code>{r.grep}</Code> : r.testCaseIds.map((x: number) => `AQA-${x}`).join(', ') || '—'}</Field>
        </SimpleGrid>
        {r.error && <Alert color="red" mt="sm" title="Run error"><Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{r.error}</Text></Alert>}
        {r.source === 'platform' && <Text size="xs" mt="xs"><Anchor component={Link} to={`/executions/${r.id}`}>Approval, log and Azure DevOps publishing for this run</Anchor></Text>}
      </Section>
      <Section title={`Results (${data.results.length})`}>
        {data.results.length > 0 && <OutcomeFilter statuses={data.results.map((x: any) => x.outcome)} value={outcome} onChange={setOutcome} />}
        <Table striped highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Record</Table.Th>
              <Table.Th>Test</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th>Duration</Table.Th>
              <Table.Th>Failure reason</Table.Th>
              <Table.Th>AI classification</Table.Th>
              <Table.Th>Reporting</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {shown.length === 0 && data.results.length > 0 && (
              <Table.Tr><Table.Td colSpan={7}><Text size="sm" c="dimmed">No {outcome} tests in this run.</Text></Table.Td></Table.Tr>
            )}
            {shown.map((x: any) => (
              <Table.Tr key={x.resultId} style={{ cursor: 'pointer', opacity: x.excluded ? 0.65 : 1 }} onClick={() => navigate(`/results/${x.resultId}`)}>
                <Table.Td><Anchor component={Link} to={`/results/${x.resultId}`} onClick={(e) => e.stopPropagation()}>#{x.resultId}</Anchor></Table.Td>
                <Table.Td maw={360}>
                  <Text size="sm">{x.testCaseId ? <b>AQA-{x.testCaseId} </b> : ''}{x.testCaseTitle ?? x.testName}</Text>
                  {x.testId && <Anchor component={Link} size="xs" to={`/tests/${x.testId}`} onClick={(e) => e.stopPropagation()}>execution history</Anchor>}
                </Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>
                  <Stack gap={2}>
                    <ExecBadge status={x.outcome} />
                    <ResolvedNote by={x.resolvedBy} />
                  </Stack>
                </Table.Td>
                <Table.Td>{secs(x.durationMs)}</Table.Td>
                <Table.Td maw={320}><ScrollArea.Autosize mah={60}><Text size="xs" c="red">{x.failureReason ?? ''}</Text></ScrollArea.Autosize></Table.Td>
                <Table.Td>{x.category ? <CategoryBadge category={x.category} /> : null}</Table.Td>
                <Table.Td onClick={(e) => e.stopPropagation()}>
                  <Stack gap={4} align="flex-start">
                    <ExcludedBadge e={x.excluded} />
                    <ExclusionControl resultId={x.resultId} excluded={x.excluded} />
                  </Stack>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Section>
    </Stack>
  );
}
