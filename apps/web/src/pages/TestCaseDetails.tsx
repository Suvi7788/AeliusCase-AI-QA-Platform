import { Alert, Anchor, Badge, Button, Group, RingProgress, Select, SimpleGrid, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { IconArrowBackUp, IconCheck, IconCode, IconCloudUpload, IconEdit, IconHistory, IconPlayerPlay, IconTrash, IconX } from '@tabler/icons-react';
import type { TestCaseDto } from '@aqa/shared';
import { del, get, notifyError, notifyOk, post } from '../api';
import { AutomationBadge, DuplicateBadge, ExecBadge, ReviewBadge, Section, fmtDate } from '../components/common';
import { TestCaseEditor } from '../components/TestCaseEditor';
import { PublishModal } from './StoryTesting';

type GenProgress = { step: number; total: number; label: string; stepStartedAt: string };

/** Small ring + text beside the button: how many generation stages are done and what is happening now. */
function GenerationProgress({ p }: { p: GenProgress }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, []);
  const done = Math.max(0, p.step - 1);
  const pct = p.label === 'Done' ? 100 : Math.round((done / p.total) * 100);
  const secs = Math.max(0, Math.round((Date.now() - new Date(p.stepStartedAt).getTime()) / 1000));
  return (
    <Group gap={6} wrap="nowrap">
      <RingProgress size={30} thickness={3} roundCaps sections={[{ value: pct, color: 'blue' }]} label={<Text fz={8} ta="center" fw={700}>{pct}%</Text>} />
      <Text size="xs" c="dimmed">
        {p.label === 'Done' ? 'Done' : `${p.label}…`}
        {p.label !== 'Done' && secs >= 3 ? ` (${secs}s)` : ''}
      </Text>
    </Group>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>{label}</Text>
      <Text size="sm" component="div">{children}</Text>
    </div>
  );
}

/** One test case: its full content, status, review history and the actions QA can take on it. */
export function TestCaseDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: c, error, refetch } = useQuery<TestCaseDto & { history: any[] }>({ queryKey: ['test-case', id], queryFn: () => get(`/api/test-cases/${id}`) });
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => get('/api/config') });
  const [editing, setEditing] = useState<TestCaseDto | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [env, setEnv] = useState<string | null>('uat');
  const [busy, setBusy] = useState<string | null>(null);
  const [genProgress, setGenProgress] = useState<GenProgress | null>(null);

  if (error) return <Alert color="red">{(error as Error).message}</Alert>;
  if (!c) return null;

  const refresh = () => {
    refetch();
    qc.invalidateQueries({ queryKey: ['test-cases'] });
  };
  const act = async (key: string, fn: () => Promise<any>, msg: string, after?: (r: any) => void) => {
    setBusy(key);
    try {
      const r = await fn();
      notifyOk(msg);
      if (after) after(r);
      else refresh();
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(null);
    }
  };

  const approve = () => {
    let comment: string | undefined;
    if (c.duplicateStatus === 'duplicate') {
      comment = window.prompt(`AQA-${c.id} looks like a duplicate of ${c.duplicateOf}. Why is it still needed?`) ?? undefined;
      if (!comment) return;
    }
    act('approve', () => post(`/api/test-cases/${c.id}/approve`, { comment }), `AQA-${c.id} approved`);
  };
  const reject = () => {
    const comment = window.prompt('Reason for rejecting (optional)');
    if (comment === null) return;
    act('reject', () => post(`/api/test-cases/${c.id}/reject`, { comment: comment || undefined }), `AQA-${c.id} rejected`);
  };
  const remove = () =>
    window.confirm(`Delete AQA-${c.id}? (history is kept)`) &&
    act('delete', () => del(`/api/test-cases/${c.id}`), `AQA-${c.id} deleted`, () => {
      qc.invalidateQueries({ queryKey: ['test-cases'] });
      navigate('/test-cases');
    });
  const generate = async () => {
    const key = `gen-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    setGenProgress({ step: 0, total: 6, label: 'Starting', stepStartedAt: new Date().toISOString() });
    const timer = window.setInterval(async () => {
      try {
        const r = await get(`/api/automation/generate/progress/${key}`);
        if (r.progress && !r.progress.done) setGenProgress(r.progress);
      } catch {
        /* polling is best-effort; the request itself reports errors */
      }
    }, 800);
    try {
      await act('generate', () => post('/api/automation/generate', { testCaseIds: [c.id], progressKey: key }), `Playwright script generated for AQA-${c.id}`, () => {
        setGenProgress({ step: 6, total: 6, label: 'Done', stepStartedAt: new Date().toISOString() });
        window.setTimeout(() => navigate('/automation'), 600);
      });
    } finally {
      window.clearInterval(timer);
    }
  };
  const run = () =>
    env &&
    window.confirm(`Request a run of AQA-${c.id} on ${env.toUpperCase()}? It needs approval before it runs.`) &&
    act('run', () => post('/api/executions', { scope: 'story', storyId: c.storyId, environment: env, testCaseIds: [c.id] }), `Execution requested for AQA-${c.id} — it needs approval before it runs.`, (r) => {
      qc.invalidateQueries({ queryKey: ['executions'] });
      navigate(`/executions/${r.id}`);
    });

  const approved = c.reviewStatus === 'approved';
  const automated = c.automationStatus === 'Automated';

  return (
    <Stack>
      <div>
        <Text size="sm" c="dimmed"><Anchor component={Link} to="/test-cases" size="sm">Test Case Management</Anchor> › AQA-{c.id}</Text>
        <Group gap="sm">
          <Title order={2}>AQA-{c.id}</Title>
          <ReviewBadge status={c.reviewStatus} />
          <AutomationBadge status={c.automationStatus} />
          <ExecBadge status={c.lastExecutionStatus} />
          <DuplicateBadge status={c.duplicateStatus} reason={c.duplicateReason} />
        </Group>
        <Text fw={500}>{c.title}</Text>
      </div>

      <Section title="Actions">
        <Stack gap="xs">
          <Group gap="xs">
            <Button size="xs" variant="light" leftSection={<IconEdit size={14} />} onClick={() => setEditing(c)}>Edit</Button>
            {!approved && <Button size="xs" color="teal" leftSection={<IconCheck size={14} />} loading={busy === 'approve'} disabled={Boolean(busy)} onClick={approve}>Approve</Button>}
            {c.reviewStatus !== 'rejected' && !c.adoTestCaseId && <Button size="xs" color="orange" variant="light" leftSection={<IconX size={14} />} loading={busy === 'reject'} disabled={Boolean(busy)} onClick={reject}>Reject</Button>}
            {c.reviewStatus !== 'draft' && <Button size="xs" variant="default" leftSection={<IconArrowBackUp size={14} />} loading={busy === 'reopen'} disabled={Boolean(busy)} onClick={() => act('reopen', () => post(`/api/test-cases/${c.id}/reopen`, {}), `AQA-${c.id} back to draft`)}>Back to draft</Button>}
            <Tooltip label={approved ? 'Create or update the Azure DevOps Test Case' : 'Approve the test case first'}>
              <Button size="xs" variant="light" leftSection={<IconCloudUpload size={14} />} disabled={!approved || Boolean(busy)} onClick={() => setPublishOpen(true)}>Publish to Azure DevOps</Button>
            </Tooltip>
            <Tooltip label={approved ? 'Generate a Playwright script for this test case' : 'Approve the test case first'}>
              <Button size="xs" variant="light" leftSection={<IconCode size={14} />} loading={busy === 'generate'} disabled={!approved || Boolean(busy)} onClick={generate}>Generate Playwright script</Button>
            </Tooltip>
            {busy === 'generate' && genProgress && <GenerationProgress p={genProgress} />}
            {!c.adoTestCaseId && <Button size="xs" color="red" variant="subtle" leftSection={<IconTrash size={14} />} loading={busy === 'delete'} disabled={Boolean(busy)} onClick={remove}>Delete</Button>}
          </Group>
          <Group gap="xs" align="flex-end">
            <Select size="xs" label="Environment" w={120} data={cfg.data?.regression.allowedEnvs ?? ['uat']} value={env} onChange={setEnv} />
            <Tooltip label={!approved ? 'Approve the test case first' : !automated ? 'Needs a promoted automation script first' : 'Request a run (needs approval)'}>
              <Button size="xs" color="indigo" leftSection={<IconPlayerPlay size={14} />} loading={busy === 'run'} disabled={!approved || !automated || !env || Boolean(busy)} onClick={run}>Run test</Button>
            </Tooltip>
            <Button size="xs" variant="subtle" component={Link} to={`/results?view=executions&testCaseId=${c.id}`} leftSection={<IconHistory size={14} />}>Execution history</Button>
          </Group>
          <Text size="xs" c="dimmed">Only approved test cases can be published, automated or executed. Editing an approved case returns it to draft.</Text>
        </Stack>
      </Section>

      <Section title="Details">
        <SimpleGrid cols={{ base: 2, md: 4 }} spacing="xs">
          <Field label="User story"><Anchor component={Link} to={`/stories/${c.storyId}`}>US {c.storyId}</Anchor></Field>
          <Field label="Azure test case">{c.adoTestCaseId ?? 'not published'}</Field>
          <Field label="Module">{c.module || '—'}</Field>
          <Field label="Priority">{c.priority}</Field>
          <Field label="Test type"><Badge variant="outline" size="sm">{c.testType}</Badge></Field>
          <Field label="Case type">{c.caseType}</Field>
          <Field label="Origin">{c.origin}</Field>
          <Field label="Covers criteria">{c.coversCriteria.join(', ') || '—'}</Field>
          <Field label="Automation feasibility">{c.automationFeasibility}</Field>
          <Field label="Duplicate of">{c.duplicateOf ?? '—'}</Field>
          <Field label="Created">{fmtDate(c.createdAt)}</Field>
          <Field label="Updated">{fmtDate(c.updatedAt)}</Field>
        </SimpleGrid>
        {c.feasibilityReason && <Text size="xs" c="dimmed" mt="xs">Feasibility: {c.feasibilityReason}</Text>}
        {c.duplicateReason && <Text size="xs" c="dimmed">Duplicate check: {c.duplicateReason}</Text>}
      </Section>

      <Section title="Test content">
        <Stack gap="xs">
          {c.description && <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{c.description}</Text>}
          {c.preconditions.length > 0 && (
            <div>
              <Text size="sm" fw={600}>Preconditions</Text>
              {c.preconditions.map((p, i) => <Text key={i} size="sm">• {p}</Text>)}
            </div>
          )}
          {c.testData.length > 0 && (
            <div>
              <Text size="sm" fw={600}>Test data</Text>
              {c.testData.map((p, i) => <Text key={i} size="sm">• {p}</Text>)}
            </div>
          )}
          <Table withTableBorder striped>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={40}>#</Table.Th>
                <Table.Th>Action</Table.Th>
                <Table.Th>Expected result</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {c.steps.map((s, i) => (
                <Table.Tr key={i}>
                  <Table.Td>{i + 1}</Table.Td>
                  <Table.Td><Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{s.action}</Text></Table.Td>
                  <Table.Td><Text size="sm" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>{s.expected}</Text></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Stack>
      </Section>

      <Section title={`Review history (${c.history.length})`}>
        {c.history.length === 0 ? (
          <Text size="sm" c="dimmed">No review actions yet.</Text>
        ) : (
          <Table striped>
            <Table.Tbody>
              {c.history.map((h) => (
                <Table.Tr key={h.id}>
                  <Table.Td w={170}><Text size="xs">{fmtDate(h.createdAt)}</Text></Table.Td>
                  <Table.Td w={90}><Badge size="sm" variant="light">{h.action}</Badge></Table.Td>
                  <Table.Td w={180}><Text size="sm">{h.actor}</Text></Table.Td>
                  <Table.Td><Text size="sm" c="dimmed">{h.comment ?? ''}</Text></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Section>

      <TestCaseEditor testCase={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      <PublishModal opened={publishOpen} ids={[c.id]} storyId={c.storyId} onClose={() => setPublishOpen(false)} onDone={refresh} />
    </Stack>
  );
}
