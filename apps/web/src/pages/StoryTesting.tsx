import {
  Accordion,
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  List,
  Modal,
  Paper,
  SimpleGrid,
  Stack,
  Table,
  Tabs,
  Text,
  TextInput,
  Textarea,
  NumberInput,
  Title,
  Tooltip,
  Menu,
  ActionIcon,
} from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { useState } from 'react';
import { IconSearch, IconSparkles, IconListCheck, IconCloudUpload, IconDots, IconCheck, IconX, IconEdit, IconTrash, IconCode, IconArrowBackUp } from '@tabler/icons-react';
import type { TestCaseDto } from '@aqa/shared';
import { get, post, del, notifyError, notifyOk } from '../api';
import { AutomationBadge, DuplicateBadge, ExecBadge, MockBadge, ReviewBadge, Section, fmtDate } from '../components/common';
import { TestCaseEditor } from '../components/TestCaseEditor';

const NOWRAP = { whiteSpace: "nowrap" as const };

export function StoryTestingPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [input, setInput] = useState(id ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const storyId = id ? Number(id) : null;
  const detail = useQuery({ queryKey: ['story', storyId], queryFn: () => get(`/api/stories/${storyId}`), enabled: Boolean(storyId) });
  const stories = useQuery({ queryKey: ['stories'], queryFn: () => get('/api/stories') });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['story', storyId] });
    qc.invalidateQueries({ queryKey: ['stories'] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const run = async (label: string, fn: () => Promise<any>, ok?: (r: any) => string) => {
    setBusy(label);
    try {
      const r = await fn();
      if (ok) notifyOk(ok(r));
      return r;
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(null);
    }
  };

  const retrieve = async () => {
    const r = await run('retrieve', () => post('/api/stories/retrieve', { storyId: input }));
    if (r) {
      qc.setQueryData(['story', r.story.id], r);
      navigate(`/stories/${r.story.id}`);
    }
  };

  /** One click: retrieve (if needed) -> analyse -> generate. */
  const analyseAll = async () => {
    let sid = storyId;
    if (!sid || String(sid) !== input.replace(/\D/g, '')) {
      const r = await run('retrieve', () => post('/api/stories/retrieve', { storyId: input }));
      if (!r) return;
      sid = r.story.id;
      navigate(`/stories/${sid}`);
    }
    const a = await run('analyze', () => post(`/api/stories/${sid}/analyze`));
    if (!a) return;
    await run('generate', () => post(`/api/stories/${sid}/generate`), (g) => `${g.generation.createdIds.length} test case(s) generated for review`);
    qc.invalidateQueries({ queryKey: ['story', sid] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const d = detail.data;
  return (
    <Stack>
      <Title order={2}>User Story Testing</Title>
      <Paper withBorder p="md">
        <Group align="flex-end">
          <TextInput label="User Story ID" description="Number, US12345, AB#12345 or a work item link" placeholder="e.g. 12345" value={input} onChange={(e) => setInput(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && retrieve()} w={320} />
          <Button leftSection={<IconSearch size={16} />} variant="default" loading={busy === 'retrieve'} onClick={retrieve} disabled={!input.trim()}>
            Retrieve
          </Button>
          <Button leftSection={<IconSparkles size={16} />} loading={busy === 'analyze' || busy === 'generate'} onClick={analyseAll} disabled={!input.trim() || Boolean(busy)}>
            Analyse User Story
          </Button>
          <Button variant="subtle" onClick={() => setManualOpen(true)}>
            Manual entry (offline)
          </Button>
        </Group>
        {busy && (
          <Text size="sm" c="dimmed" mt="xs">
            {busy === 'retrieve' ? 'Retrieving from Azure DevOps…' : busy === 'analyze' ? 'Agent 1 is analysing the story and existing coverage…' : busy === 'generate' ? 'Agent 2 is generating regression test cases and checking duplicates…' : 'Working…'}
          </Text>
        )}
        {!storyId && stories.data?.length > 0 && (
          <Group gap="xs" mt="md">
            <Text size="sm" c="dimmed">
              Recent:
            </Text>
            {stories.data.slice(0, 8).map((s: any) => (
              <Anchor key={s.id} size="sm" component={Link} to={`/stories/${s.id}`} onClick={() => setInput(String(s.id))}>
                US{s.id}
              </Anchor>
            ))}
          </Group>
        )}
      </Paper>
      <ManualStoryModal opened={manualOpen} onClose={() => setManualOpen(false)} onDone={(sid) => { setInput(String(sid)); navigate(`/stories/${sid}`); refresh(); }} />
      {detail.error && <Alert color="red">{(detail.error as Error).message}</Alert>}
      {d && <StoryDetail d={d} busy={busy} run={run} refresh={refresh} />}
    </Stack>
  );
}

function StoryDetail({ d, busy, run, refresh }: { d: any; busy: string | null; run: any; refresh: () => void }) {
  const s = d.story;
  const a = d.analysis?.data;
  return (
    <Stack>
      <Paper withBorder p="md">
        <Group justify="space-between" align="flex-start">
          <div>
            <Group gap="xs">
              <Title order={3}>
                US {s.id}: {s.title}
              </Title>
              {d.source === 'manual' && <Badge color="orange">manual entry — not from Azure DevOps</Badge>}
            </Group>
            <Text size="sm" c="dimmed">
              {s.type} · {s.state ?? '—'} · Priority {s.priority ?? '—'} · Assigned to {s.assignedTo ?? '—'} · {s.areaPath ?? ''} · retrieved {fmtDate(d.fetchedAt)}
              {s.url && (
                <>
                  {' · '}
                  <Anchor href={s.url} target="_blank" size="sm">
                    open in Azure DevOps
                  </Anchor>
                </>
              )}
            </Text>
            <Group gap={4} mt={4}>
              {s.tags.map((t: string) => (
                <Badge key={t} size="sm" variant="outline">
                  {t}
                </Badge>
              ))}
            </Group>
          </div>
          <Group>
            <Button variant="default" loading={busy === 'analyze'} onClick={() => run('analyze', () => post(`/api/stories/${s.id}/analyze`), () => 'New analysis version saved').then(refresh)}>
              Re-analyse
            </Button>
            <Button disabled={!d.analysis} loading={busy === 'generate'} onClick={() => run('generate', () => post(`/api/stories/${s.id}/generate`), (g: any) => `${g.generation.createdIds.length} test case(s) generated`).then(refresh)}>
              Generate test cases
            </Button>
          </Group>
        </Group>
        <SimpleGrid cols={{ base: 1, md: 2 }} mt="md">
          <div>
            <Text fw={600} size="sm">Description</Text>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{s.description || '—'}</Text>
          </div>
          <div>
            <Text fw={600} size="sm">Acceptance criteria</Text>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{s.acceptanceCriteria || '—'}</Text>
          </div>
        </SimpleGrid>
        <Group mt="sm" gap="lg">
          <Text size="sm">Parent: {s.parent ? `#${s.parent.id} ${s.parent.title ?? ''}` : '—'}</Text>
          <Text size="sm">Children: {s.children.length}</Text>
          <Text size="sm">Related: {s.related.length}</Text>
          <Text size="sm">Linked bugs: {s.bugs.map((b: any) => `#${b.id}`).join(', ') || '—'}</Text>
          <Text size="sm">Linked test cases: {s.testCases.length}</Text>
        </Group>
      </Paper>

      <Tabs defaultValue={d.testCases.length ? 'cases' : 'analysis'} keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="analysis">Impact analysis {a && <MockBadge isMock={d.analysis.isMock} />}</Tabs.Tab>
          <Tabs.Tab value="coverage">Existing &amp; missing coverage</Tabs.Tab>
          <Tabs.Tab value="cases">Generated test cases ({d.testCases.length})</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="analysis" pt="md">
          {a ? <AnalysisView d={d} /> : <Alert>Not analysed yet. Click “Analyse User Story”.</Alert>}
        </Tabs.Panel>
        <Tabs.Panel value="coverage" pt="md">
          <CoverageView d={d} />
        </Tabs.Panel>
        <Tabs.Panel value="cases" pt="md">
          <CaseReview d={d} refresh={refresh} />
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

function AnalysisView({ d }: { d: any }) {
  const a = d.analysis.data;
  return (
    <Stack>
      <Text size="xs" c="dimmed">
        Version {d.analysis.version} by {d.analysis.provider}
        {d.analysis.model ? ` (${d.analysis.model})` : ''} · {fmtDate(d.analysis.createdAt)} · {d.analysisVersions.length} version(s) kept
      </Text>
      <Section title="Summary">
        <Text size="sm">{a.summary}</Text>
      </Section>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Section title="Acceptance criteria">
          <List size="sm" spacing={4}>
            {a.acceptanceCriteria.map((x: any) => (
              <List.Item key={x.key}>
                <b>{x.key}</b> {x.text} {!x.testable && <Badge size="xs" color="yellow">not testable as written</Badge>}
              </List.Item>
            ))}
          </List>
        </Section>
        <Section title="Functional requirements">
          <List size="sm" spacing={4}>
            {a.functionalRequirements.map((x: any) => (
              <List.Item key={x.key}>
                <b>{x.key}</b> {x.text} <Badge size="xs" variant="outline">{x.source}</Badge>
              </List.Item>
            ))}
          </List>
        </Section>
        <Section title="Impacted modules">
          <List size="sm" spacing={4}>
            {a.impactedModules.map((m: any) => (
              <List.Item key={m.module}>
                <b>{m.module}</b> <Badge size="xs" variant="light">{m.impact}</Badge> — {m.reason}
              </List.Item>
            ))}
            {!a.impactedModules.length && <Text size="sm" c="dimmed">None identified.</Text>}
          </List>
          <Text size="sm" mt="sm">
            <b>Case types:</b> {a.impactedCaseTypes.map((c: any) => c.caseType).join(', ')}
          </Text>
        </Section>
        <Section title="Regression scope">
          <List size="sm" spacing={4}>
            {a.regressionScope.map((r: any, i: number) => (
              <List.Item key={i}>
                P{r.priority} <b>{r.area}</b> — {r.rationale}
              </List.Item>
            ))}
          </List>
        </Section>
        <Section title="Risks">
          <List size="sm">
            {a.risks.map((r: any, i: number) => (
              <List.Item key={i}>
                <Badge size="xs" color={r.severity === 'High' ? 'red' : r.severity === 'Medium' ? 'yellow' : 'gray'}>{r.severity}</Badge> {r.risk}
              </List.Item>
            ))}
            {!a.risks.length && <Text size="sm" c="dimmed">None identified.</Text>}
          </List>
        </Section>
        <Section title="Questions & assumptions">
          <List size="sm">
            {a.ambiguities.map((q: any, i: number) => (
              <List.Item key={i}>❓ {q.question} <Text span c="dimmed" size="xs">({q.relatesTo})</Text></List.Item>
            ))}
            {a.assumptions.map((x: string, i: number) => (
              <List.Item key={`a${i}`}>⚠ {x}</List.Item>
            ))}
          </List>
        </Section>
      </SimpleGrid>
    </Stack>
  );
}

function CoverageView({ d }: { d: any }) {
  const a = d.analysis?.data;
  return (
    <Stack>
      {d.coverage && (
        <Section title="Coverage matrix (acceptance criteria × test cases)">
          <Table withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Criterion</Table.Th>
                <Table.Th>Generated test cases</Table.Th>
                <Table.Th>Existing coverage</Table.Th>
                <Table.Th>Covered</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {d.coverage.rows.map((r: any) => (
                <Table.Tr key={r.criterion}>
                  <Table.Td>
                    <Tooltip label={d.coverage.criteria.find((c: any) => c.key === r.criterion)?.text} multiline w={360}>
                      <b>{r.criterion}</b>
                    </Tooltip>
                  </Table.Td>
                  <Table.Td>{r.generated.map((g: any) => `AQA-${g.id}${g.reviewStatus === 'approved' ? ' ✓' : ''}`).join(', ') || '—'}</Table.Td>
                  <Table.Td>
                    <Text size="xs">{r.existing.join('; ') || '—'}</Text>
                  </Table.Td>
                  <Table.Td>{r.covered ? <Badge color="teal" leftSection={<IconCheck size={12} />}>yes</Badge> : <Badge color="red" leftSection={<IconX size={12} />}>no</Badge>}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed" mt={4}>
            ✓ = approved. A criterion counts as covered by an approved generated case or by existing coverage.
          </Text>
        </Section>
      )}
      {a && (
        <SimpleGrid cols={{ base: 1, md: 2 }}>
          <Section title="Existing coverage found">
            <List size="sm" spacing={4}>
              {a.existingCoverage.map((e: any, i: number) => (
                <List.Item key={i}>
                  <b>{e.reference}</b> → {e.coversCriteria.join(', ') || '—'} <Text span c="dimmed" size="xs">{e.note}</Text>
                </List.Item>
              ))}
              {!a.existingCoverage.length && <Text size="sm" c="dimmed">No existing coverage identified.</Text>}
            </List>
          </Section>
          <Section title="Coverage gaps">
            <List size="sm" spacing={4}>
              {a.coverageGaps.map((g: any, i: number) => (
                <List.Item key={i}>
                  <b>{g.criteria.join(', ')}</b> {g.gap}
                </List.Item>
              ))}
            </List>
          </Section>
        </SimpleGrid>
      )}
      <Section title={`Existing Azure DevOps test cases (${d.existingTestCases.length})`}>
        <Accordion variant="contained">
          {d.existingTestCases.map((t: any) => (
            <Accordion.Item key={t.id} value={String(t.id)}>
              <Accordion.Control>
                TC {t.id} — {t.title} <Badge size="xs" variant="outline">{t.source}</Badge> {t.automationStatus && <Badge size="xs">{t.automationStatus}</Badge>}
              </Accordion.Control>
              <Accordion.Panel>
                <List type="ordered" size="sm">
                  {t.steps.map((s: any, i: number) => (
                    <List.Item key={i}>
                      {s.action} {s.expected && <Text span c="dimmed">→ {s.expected}</Text>}
                    </List.Item>
                  ))}
                </List>
              </Accordion.Panel>
            </Accordion.Item>
          ))}
        </Accordion>
        {!d.existingTestCases.length && <Text size="sm" c="dimmed">None found.</Text>}
      </Section>
    </Stack>
  );
}

function CaseReview({ d, refresh }: { d: any; refresh: () => void }) {
  const [selected, setSelected] = useState<number[]>([]);
  const [editing, setEditing] = useState<TestCaseDto | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const cases: TestCaseDto[] = d.testCases;
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const act = async (fn: () => Promise<any>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      notifyOk(msg);
      refresh();
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  };
  const approved = cases.filter((c) => c.reviewStatus === 'approved');
  const selApproved = selected.filter((id) => approved.some((c) => c.id === id));

  const approveOne = async (c: TestCaseDto) => {
    let comment: string | undefined;
    if (c.duplicateStatus === 'duplicate') {
      comment = window.prompt(`AQA-${c.id} looks like a duplicate of ${c.duplicateOf}. Why is it still needed?`) ?? undefined;
      if (!comment) return;
    }
    await act(() => post(`/api/test-cases/${c.id}/approve`, { comment }), `AQA-${c.id} approved`);
  };

  return (
    <Stack>
      <Group justify="space-between">
        <Group>
          <Button size="xs" variant="default" onClick={() => setSelected(selected.length === cases.length ? [] : cases.map((c) => c.id))}>
            {selected.length === cases.length && cases.length ? 'Clear selection' : 'Select all'}
          </Button>
          <Button size="xs" leftSection={<IconListCheck size={14} />} disabled={!selected.length || busy} onClick={() => act(async () => {
            const r = await post('/api/test-cases/approve', { testCaseIds: selected });
            const failed = r.filter((x: any) => !x.ok);
            if (failed.length) throw new Error(failed.map((f: any) => `AQA-${f.id}: ${f.error}`).join('\n'));
          }, `${selected.length} approved`)}>
            Approve selected
          </Button>
          <Button size="xs" color="teal" disabled={busy || !cases.some((c) => c.reviewStatus === 'draft' && c.duplicateStatus !== 'duplicate')} onClick={() => act(() => post('/api/test-cases/approve', { testCaseIds: cases.filter((c) => c.reviewStatus === 'draft' && c.duplicateStatus !== 'duplicate').map((c) => c.id) }), 'All non-duplicate drafts approved')}>
            Approve all (non-duplicates)
          </Button>
        </Group>
        <Group>
          <Button size="xs" variant="light" leftSection={<IconCloudUpload size={14} />} disabled={!selApproved.length} onClick={() => setPublishOpen(true)}>
            Publish to Azure DevOps ({selApproved.length})
          </Button>
          <Button size="xs" variant="light" leftSection={<IconCode size={14} />} disabled={!selApproved.length || busy} onClick={() => act(async () => {
            await post('/api/automation/generate', { testCaseIds: selApproved });
            navigate('/automation');
          }, 'Playwright script generated and staged')}>
            Generate Playwright script ({selApproved.length})
          </Button>
        </Group>
      </Group>
      <Text size="xs" c="dimmed">Only approved test cases can be published, automated or executed. Editing an approved case returns it to draft.</Text>
      <Table striped highlightOnHover withTableBorder>
        <Table.Thead>
          <Table.Tr>
            <Table.Th />
            <Table.Th>ID</Table.Th>
            <Table.Th>Title</Table.Th>
            <Table.Th>Type</Table.Th>
            <Table.Th>P</Table.Th>
            <Table.Th>Covers</Table.Th>
            <Table.Th>Duplicate check</Table.Th>
            <Table.Th>Review</Table.Th>
            <Table.Th>Automation</Table.Th>
            <Table.Th>Last run</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {cases.map((c) => (
            <CaseRow key={c.id} c={c} checked={selected.includes(c.id)} toggle={() => toggle(c.id)} onEdit={() => setEditing(c)} onApprove={() => approveOne(c)} act={act} />
          ))}
        </Table.Tbody>
      </Table>
      {!cases.length && <Alert>No test cases yet. Analyse the story, then generate test cases.</Alert>}
      <TestCaseEditor testCase={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      <PublishModal opened={publishOpen} ids={selApproved} storyId={d.story.id} onClose={() => setPublishOpen(false)} onDone={refresh} />
    </Stack>
  );
}

function CaseRow({ c, checked, toggle, onEdit, onApprove, act }: { c: TestCaseDto; checked: boolean; toggle: () => void; onEdit: () => void; onApprove: () => void; act: any }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Table.Tr>
        <Table.Td>
          <Checkbox checked={checked} onChange={toggle} aria-label={`select AQA-${c.id}`} />
        </Table.Td>
        <Table.Td>
          <Text size="sm" style={{ whiteSpace: "nowrap" }}>AQA-{c.id}</Text>
          {c.adoTestCaseId && <Text size="xs" c="dimmed">TC {c.adoTestCaseId}</Text>}
        </Table.Td>
        <Table.Td style={{ cursor: 'pointer', maxWidth: 420 }} onClick={() => setOpen(!open)}>
          <Text size="sm" fw={500}>{c.title}</Text>
          <Text size="xs" c="dimmed">{c.module} · {c.caseType}</Text>
        </Table.Td>
        <Table.Td><Badge variant="outline" size="sm">{c.testType}</Badge></Table.Td>
        <Table.Td>{c.priority}</Table.Td>
        <Table.Td><Text size="xs">{c.coversCriteria.join(', ')}</Text></Table.Td>
        <Table.Td style={NOWRAP}><DuplicateBadge status={c.duplicateStatus} reason={c.duplicateReason} /></Table.Td>
        <Table.Td style={NOWRAP}><ReviewBadge status={c.reviewStatus} /></Table.Td>
        <Table.Td style={NOWRAP}><AutomationBadge status={c.automationStatus} /></Table.Td>
        <Table.Td style={NOWRAP}><ExecBadge status={c.lastExecutionStatus} /></Table.Td>
        <Table.Td>
          <Group gap={4} wrap="nowrap">
            {c.reviewStatus !== 'approved' && (
              <Tooltip label="Approve">
                <ActionIcon color="teal" variant="light" onClick={onApprove} aria-label="Approve">
                  <IconCheck size={16} />
                </ActionIcon>
              </Tooltip>
            )}
            <Menu>
              <Menu.Target>
                <ActionIcon variant="subtle" aria-label="More">
                  <IconDots size={16} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconEdit size={14} />} onClick={onEdit}>Edit</Menu.Item>
                {c.reviewStatus !== 'rejected' && !c.adoTestCaseId && (
                  <Menu.Item leftSection={<IconX size={14} />} onClick={() => act(() => post(`/api/test-cases/${c.id}/reject`, { comment: window.prompt('Reason for rejecting (optional)') ?? undefined }), `AQA-${c.id} rejected`)}>Reject</Menu.Item>
                )}
                {c.reviewStatus !== 'draft' && (
                  <Menu.Item leftSection={<IconArrowBackUp size={14} />} onClick={() => act(() => post(`/api/test-cases/${c.id}/reopen`, {}), `AQA-${c.id} back to draft`)}>Back to draft</Menu.Item>
                )}
                {!c.adoTestCaseId && (
                  <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={() => window.confirm(`Delete AQA-${c.id}? (history is kept)`) && act(() => del(`/api/test-cases/${c.id}`), `AQA-${c.id} deleted`)}>Delete</Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Table.Td>
      </Table.Tr>
      {open && (
        <Table.Tr>
          <Table.Td />
          <Table.Td colSpan={10}>
            <Stack gap={4}>
              {c.description && <Text size="sm">{c.description}</Text>}
              {c.preconditions.length > 0 && <Text size="sm"><b>Preconditions:</b> {c.preconditions.join('; ')}</Text>}
              {c.testData.length > 0 && <Text size="sm"><b>Test data:</b> {c.testData.join('; ')}</Text>}
              <Table withTableBorder>
                <Table.Tbody>
                  {c.steps.map((s, i) => (
                    <Table.Tr key={i}>
                      <Table.Td w={30}>{i + 1}</Table.Td>
                      <Table.Td>{s.action}</Table.Td>
                      <Table.Td c="dimmed">{s.expected}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
              <Text size="xs" c="dimmed">Automation feasibility: {c.automationFeasibility} — {c.feasibilityReason}</Text>
            </Stack>
          </Table.Td>
        </Table.Tr>
      )}
    </>
  );
}

export function PublishModal({ opened, ids, storyId, onClose, onDone }: { opened: boolean; ids: number[]; storyId: number; onClose: () => void; onDone: () => void }) {
  const [planId, setPlanId] = useState<number | ''>('');
  const [planName, setPlanName] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await post('/api/test-cases/publish', { testCaseIds: ids, planId: planId || undefined, planName: planName || undefined, confirm: true });
      notifyOk(`Published to plan ${r.planId}${r.planCreated ? ' (created)' : ''}, suite ${r.suiteId}: ${r.testCases.map((t: any) => `TC ${t.adoTestCaseId} ${t.action}`).join(', ')}`);
      onDone();
      onClose();
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened={opened} onClose={onClose} title="Publish approved test cases to Azure DevOps Test Plans">
      <Stack>
        <Text size="sm">
          {ids.length} approved test case(s) of US {storyId} will be created as Azure DevOps Test Cases (once — existing ones are reused), linked to the story and added to the story's requirement-based suite.
        </Text>
        <NumberInput label="Existing test plan ID (optional)" value={planId} onChange={(v) => setPlanId(typeof v === 'number' ? v : '')} min={1} />
        <TextInput label="…or plan name to find/create" placeholder={`US ${storyId} - …`} value={planName} onChange={(e) => setPlanName(e.currentTarget.value)} disabled={Boolean(planId)} />
        <Alert color="yellow">This writes to Azure DevOps. It is recorded in the audit log under your name.</Alert>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={submit}>Publish</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function ManualStoryModal({ opened, onClose, onDone }: { opened: boolean; onClose: () => void; onDone: (id: number) => void }) {
  const [f, setF] = useState({ id: '' as number | '', title: '', description: '', acceptanceCriteria: '' });
  const [busy, setBusy] = useState(false);
  return (
    <Modal opened={opened} onClose={onClose} title="Manual user story entry" size="lg">
      <Stack>
        <Alert color="yellow">For use while Azure DevOps is not reachable. A manually entered story cannot be published to Azure DevOps until it is retrieved from there.</Alert>
        <NumberInput label="Work item ID" value={f.id} onChange={(v) => setF({ ...f, id: typeof v === 'number' ? v : '' })} min={1} />
        <TextInput label="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.currentTarget.value })} />
        <Textarea label="Description" autosize minRows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.currentTarget.value })} />
        <Textarea label="Acceptance criteria (one per line)" autosize minRows={4} value={f.acceptanceCriteria} onChange={(e) => setF({ ...f, acceptanceCriteria: e.currentTarget.value })} />
        <Group justify="flex-end">
          <Button loading={busy} disabled={!f.id || f.title.length < 3} onClick={async () => {
            setBusy(true);
            try {
              await post('/api/stories/manual', { ...f, id: Number(f.id) });
              onDone(Number(f.id));
              onClose();
            } catch (e) {
              notifyError(e);
            } finally {
              setBusy(false);
            }
          }}>
            Save story
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
