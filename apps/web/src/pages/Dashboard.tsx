import { Alert, Anchor, Box, Button, Group, Paper, SimpleGrid, Stack, Table, Text, Title, Badge } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { IconInfoCircle } from '@tabler/icons-react';
import { get } from '../api';
import { CategoryBadge, ExecBadge, ResultBar, Section, StatTile, fmtDate } from '../components/common';
import { RunStatusBadge } from '../components/history';

export function DashboardPage() {
  const { data: d, error } = useQuery({ queryKey: ['dashboard'], queryFn: () => get('/api/dashboard'), refetchInterval: 15000 });
  const status = useQuery({ queryKey: ['status'], queryFn: () => get('/api/status') });
  const navigate = useNavigate();
  if (error) return <Alert color="red">{String((error as Error).message)}</Alert>;
  if (!d) return null;
  const x = d.execution;
  const notReady = (status.data ?? []).filter((s: any) => s.ok === false || !s.configured || s.missing.length);
  return (
    <Stack>
      <Title order={2}>Dashboard</Title>
      {notReady.length > 0 && (
        <Alert icon={<IconInfoCircle />} color="yellow" title="Integrations needing attention">
          {notReady.map((s: any) => (
            <Text size="sm" key={s.name}>
              <b>{s.name}</b>: {s.mode}
              {s.missing.length ? ` — missing ${s.missing.join(', ')}` : ''}
            </Text>
          ))}
          <Anchor component={Link} to="/settings" size="sm">
            Open Settings &amp; Status
          </Anchor>
        </Alert>
      )}
      <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }}>
        <StatTile label="User stories analysed" value={d.storiesAnalysed} hint={`${d.storiesRetrieved} retrieved`} />
        <StatTile label="Generated test cases" value={d.generatedTestCases} hint={`${d.draftTestCases} awaiting review`} />
        <StatTile label="Approved test cases" value={d.approvedTestCases} />
        <StatTile label="Automated test cases" value={d.automatedTestCases} hint={`${d.scripts} script version(s)`} />
        <StatTile label="Open QA issues" value={d.openQaIssues} hint="unreviewed analyses + unpublished bugs" />
        <StatTile label="Bugs published" value={d.bugsPublished} hint="to Azure DevOps" />
      </SimpleGrid>
      <Group justify="space-between" mt="sm">
        <Title order={3}>Test execution</Title>
        <Group gap="xs">
          <Button size="xs" variant="light" component={Link} to="/results?view=latest">Latest Results</Button>
          <Button size="xs" variant="light" component={Link} to="/results?view=executions">All Executions</Button>
          <Button size="xs" variant="light" component={Link} to="/results?view=runs">Test Runs</Button>
        </Group>
      </Group>
      <SimpleGrid cols={{ base: 1, lg: 2 }}>
        <Paper withBorder p="md" radius="md" style={{ borderLeft: '4px solid var(--mantine-color-indigo-6)' }}>
          <Group justify="space-between" mb={4}>
            <Text fw={700}>Current QA status</Text>
            <Badge variant="light" color="indigo">latest result per test</Badge>
          </Group>
          <Text size="xs" c="dimmed" mb="sm">{x.perspective.current}</Text>
          <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
            <StatTile label="Tests" value={x.current.tests} hint={x.current.onlyExcluded ? `${x.current.onlyExcluded} with only excluded records` : undefined} />
            <StatTile label="Latest passed" value={x.current.passed} hint={x.current.resolvedAfterFailure ? `${x.current.resolvedAfterFailure} after earlier failures` : undefined} />
            <StatTile label="Latest failed" value={x.current.failed} />
            <StatTile label="Latest timed out" value={x.current.timedOut} />
            <StatTile label="Latest skipped" value={x.current.skipped} hint={x.current.blocked + x.current.notRun ? `${x.current.blocked} blocked · ${x.current.notRun} not run` : undefined} />
            <StatTile label="Current pass %" value={`${x.current.passPercent}%`} hint="latest passed / tests" />
          </SimpleGrid>
          <Box mt="sm">
            <ResultBar passed={x.current.passed} failed={x.current.failed + x.current.timedOut} other={x.current.skipped + x.current.blocked + x.current.notRun} failedLabel="Failed / timed out" otherLabel="Skipped / blocked / not run" />
          </Box>
          {x.current.blocked + x.current.notRun + x.current.skipped > 0 && (
            <Text size="xs" c="dimmed" mt={6}>
              Last valid execution of every test: {x.current.lastValid.passed} passed · {x.current.lastValid.failed} failed · {x.current.lastValid.timedOut} timed out · {x.current.lastValid.none} none
            </Text>
          )}
        </Paper>
        <Paper withBorder p="md" radius="md" style={{ borderLeft: '4px solid var(--mantine-color-gray-6)' }}>
          <Group justify="space-between" mb={4}>
            <Text fw={700}>Historical execution statistics</Text>
            <Badge variant="light" color="gray">every execution record</Badge>
          </Group>
          <Text size="xs" c="dimmed" mb="sm">{x.perspective.historical}</Text>
          <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
            <StatTile label="Executions" value={x.historical.executionAttempts} hint={x.historical.notRun ? `+ ${x.historical.notRun} not run` : undefined} />
            <StatTile label="Historical passes" value={x.historical.passes} />
            <StatTile label="Historical failures" value={x.historical.failures} hint={x.historical.timedOut ? `+ ${x.historical.timedOut} timed out` : undefined} />
            <StatTile label="Historical skips" value={x.historical.skips} hint={x.historical.blocked ? `${x.historical.blocked} blocked` : undefined} />
            <StatTile label="Historical failure rate" value={`${x.historical.failureRate}%`} hint="(failed + timed out) / decided" />
            <StatTile label="Test runs" value={x.historical.testRuns} hint={x.flaky ? `${x.flaky} flaky execution(s)` : undefined} />
          </SimpleGrid>
          <Box mt="sm">
            <ResultBar passed={x.historical.passes} failed={x.historical.failures + x.historical.timedOut} other={x.historical.skips + x.historical.blocked} failedLabel="Failed / timed out" otherLabel="Skipped / blocked" />
          </Box>
        </Paper>
      </SimpleGrid>
      <SimpleGrid cols={{ base: 2, sm: 4 }}>
        <StatTile label="Excluded results" value={x.excluded.active} hint="not counted in either perspective; still in history" />
        <StatTile label="Exclusions made" value={x.excluded.everMade} hint={`${x.excluded.restored} restored`} />
        <StatTile label="Failing now" value={x.current.failed + x.current.timedOut} hint="latest failed or timed out" />
        <StatTile label="Awaiting investigation" value={x.awaitingInvestigation} hint="failing now, analysis not reviewed" />
      </SimpleGrid>
      {x.excluded.active > 0 && (
        <Anchor component={Link} to="/results?view=executions&excluded=only" size="sm">Review the {x.excluded.active} excluded result(s)</Anchor>
      )}
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Section title="Failing now (latest result per test)" right={<Anchor component={Link} to="/results?view=latest&status=Failed" size="sm">Latest failures</Anchor>}>
          <Table highlightOnHover>
            <Table.Tbody>
              {x.failingNow.map((r: any) => (
                <Table.Tr key={r.resultId} style={{ cursor: 'pointer' }} onClick={() => navigate(`/results/${r.resultId}`)}>
                  <Table.Td><Anchor component={Link} to={`/tests/${r.testId}`} size="sm" onClick={(e) => e.stopPropagation()}>{r.testCaseId ? `AQA-${r.testCaseId}` : `test #${r.testId}`}</Anchor></Table.Td>
                  <Table.Td maw={280}><Text size="sm" lineClamp={1}>{r.title}</Text></Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}><ExecBadge status={r.outcome} /> {r.category ? <CategoryBadge category={r.category} /> : <Badge color="yellow" variant="light">not analysed</Badge>}</Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}><Text size="xs">{r.runId}</Text></Table.Td>
                </Table.Tr>
              ))}
              {!x.failingNow.length && <Table.Tr><Table.Td><Text size="sm" c="dimmed">No test is currently failing.</Text></Table.Td></Table.Tr>}
            </Table.Tbody>
          </Table>
          {Object.keys(x.classifications).length > 0 && (
            <Group gap="xs" mt="sm">
              {Object.entries(x.classifications).map(([k, n]) => <Badge key={k} variant="light">{k}: {n as number}</Badge>)}
            </Group>
          )}
        </Section>
        <Section title="Most frequently failing (history)" right={<Anchor component={Link} to="/results?view=executions&status=Failed" size="sm">All failed executions</Anchor>}>
          <Table highlightOnHover>
            <Table.Tbody>
              {x.mostFailing.map((t: any) => (
                <Table.Tr key={t.testId} style={{ cursor: 'pointer' }} onClick={() => navigate(`/tests/${t.testId}`)}>
                  <Table.Td maw={300}><Text size="sm" lineClamp={1}>{t.testCaseId ? `AQA-${t.testCaseId} ` : ''}{t.title}</Text></Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}><Text size="xs">{t.failures} of {t.executions} execution(s)</Text></Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}><Text size="xs" span c="dimmed">now </Text><ExecBadge status={t.latest} /></Table.Td>
                </Table.Tr>
              ))}
              {!x.mostFailing.length && <Table.Tr><Table.Td><Text size="sm" c="dimmed">No failures recorded.</Text></Table.Td></Table.Tr>}
            </Table.Tbody>
          </Table>
        </Section>
      </SimpleGrid>
      <Section title="Recent test runs" right={<Anchor component={Link} to="/results?view=runs" size="sm">All test runs</Anchor>}>
        <Table highlightOnHover>
          <Table.Tbody>
            {x.recentRuns.map((r: any) => (
              <Table.Tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/runs/${r.id}`)}>
                <Table.Td><Anchor component={Link} to={`/runs/${r.id}`} size="sm" onClick={(e) => e.stopPropagation()}>{r.runId}</Anchor></Table.Td>
                <Table.Td maw={320}><Text size="sm" lineClamp={1}>{r.name}</Text></Table.Td>
                <Table.Td><RunStatusBadge status={r.status} /></Table.Td>
                <Table.Td><Text size="xs">{r.counts.passed} passed · {r.counts.failed + r.counts.timedOut} failed{r.counts.excluded ? ` · ${r.counts.excluded} excluded` : ''}</Text></Table.Td>
                <Table.Td><Text size="xs">{r.executionType} · {fmtDate(r.startedAt ?? r.requestedAt)}</Text></Table.Td>
              </Table.Tr>
            ))}
            {!x.recentRuns.length && <Table.Tr><Table.Td><Text size="sm" c="dimmed">No test runs yet.</Text></Table.Td></Table.Tr>}
          </Table.Tbody>
        </Table>
      </Section>
      <Section title="AI failure analysis reviews" right={<Anchor component={Link} to="/analysis" size="sm">Review queue</Anchor>}>
        <SimpleGrid cols={3}>
          <Anchor component={Link} to="/analysis" underline="never"><StatTile label="Pending review" value={d.analysisReview.pending} hint="awaiting QA decision" /></Anchor>
          <Anchor component={Link} to="/analysis?status=approved" underline="never"><StatTile label="Approved" value={d.analysisReview.approved} /></Anchor>
          <Anchor component={Link} to="/analysis?status=dismissed" underline="never"><StatTile label="Dismissed" value={d.analysisReview.dismissed} /></Anchor>
        </SimpleGrid>
      </Section>
      <Section title="Waiting for approval">
        <Group>
          <Badge size="lg" variant="light">{d.pendingApprovals.testCases} test case(s)</Badge>
          <Badge size="lg" variant="light">{d.pendingApprovals.executions} execution(s)</Badge>
          <Badge size="lg" variant="light">{d.pendingApprovals.bugs} bug draft(s)</Badge>
        </Group>
      </Section>
      <Section title="Recent testing activity">
        <Table striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>When</Table.Th>
              <Table.Th>Who</Table.Th>
              <Table.Th>Action</Table.Th>
              <Table.Th>Item</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {d.recentActivity.map((a: any) => (
              <Table.Tr key={a.id}>
                <Table.Td>{fmtDate(a.createdAt)}</Table.Td>
                <Table.Td>{a.actor}</Table.Td>
                <Table.Td>{a.action}</Table.Td>
                <Table.Td>
                  {a.entityType} {a.entityId}
                </Table.Td>
              </Table.Tr>
            ))}
            {!d.recentActivity.length && (
              <Table.Tr>
                <Table.Td colSpan={4}>
                  <Text c="dimmed" size="sm">
                    No activity yet. Start on <Anchor component={Link} to="/stories">User Story Testing</Anchor>.
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Section>
    </Stack>
  );
}
