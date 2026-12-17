import { Alert, Badge, Button, Code, Group, List, Modal, ScrollArea, SimpleGrid, Stack, Table, Tabs, Text, Textarea, TextInput, Title, Anchor } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ScriptDto } from '@aqa/shared';
import { get, post, notifyError, notifyOk } from '../api';
import { MockBadge, Section, StatTile, fmtDate } from '../components/common';

const STATUS_COLOR: Record<string, string> = { staged: 'gray', validated: 'teal', validation_failed: 'red', promoted: 'indigo', rejected: 'dark' };

export function AutomationPage() {
  const qc = useQueryClient();
  const fw = useQuery({ queryKey: ['framework'], queryFn: () => get('/api/automation/framework') });
  const scripts = useQuery<ScriptDto[]>({ queryKey: ['scripts'], queryFn: () => get('/api/automation/scripts') });
  const registry = useQuery({ queryKey: ['registry'], queryFn: () => get('/api/automation/registry') });
  const [view, setView] = useState<ScriptDto | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editNote, setEditNote] = useState('');
  const refresh = () => ['scripts', 'registry', 'framework', 'dashboard'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const act = async (key: string, fn: () => Promise<any>, msg: (r: any) => string) => {
    setBusy(key);
    try {
      const r = await fn();
      notifyOk(msg(r));
      refresh();
      return r;
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(null);
    }
  };
  const st = fw.data?.status;
  const cat = fw.data?.catalog;

  return (
    <Stack>
      <Title order={2}>Automation Management</Title>
      {st && (
        <Section title="Regression Automation Framework" right={<Badge color={st.promotionEnabled ? 'indigo' : 'gray'}>{st.promotionEnabled ? 'promotion enabled (approval-gated)' : 'promotion disabled'}</Badge>}>
          {st.problems.length > 0 && <Alert color="yellow" mb="sm">{st.problems.join(' ')}</Alert>}
          <Text size="sm">{st.path ?? 'REGRESSION_PROJECT_PATH not set'} · Playwright {st.playwrightVersion ?? '—'} · runner {st.hasRunner ? 'found' : 'missing'} · environments: {st.environments.join(', ') || '—'} · generated scripts go to <Code>{st.generatedDir}/US&lt;id&gt;/</Code></Text>
          {cat && !cat.error && (
            <SimpleGrid cols={{ base: 2, sm: 5 }} mt="sm">
              <StatTile label="Page objects" value={cat.pageObjects} />
              <StatTile label="Test utilities" value={cat.utilities} />
              <StatTile label="Spec files" value={cat.specs} />
              <StatTile label="Existing tests" value={cat.tests} />
              <StatTile label="Generated specs promoted" value={cat.generatedSpecs.length} />
            </SimpleGrid>
          )}
        </Section>
      )}
      <Tabs defaultValue="scripts">
        <Tabs.List>
          <Tabs.Tab value="scripts">Generated scripts &amp; history ({scripts.data?.length ?? 0})</Tabs.Tab>
          <Tabs.Tab value="registry">Mapping registry ({registry.data?.length ?? 0})</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="scripts" pt="md">
          <Table striped withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>#</Table.Th>
                <Table.Th>Story</Table.Th>
                <Table.Th>Target file</Table.Th>
                <Table.Th>Test cases</Table.Th>
                <Table.Th>Validation</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th>Generated</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {(scripts.data ?? []).map((s) => {
                const errors = s.validation?.issues.filter((i) => i.level === 'error').length ?? 0;
                const warnings = s.validation?.issues.filter((i) => i.level === 'warning').length ?? 0;
                return (
                  <Table.Tr key={s.id}>
                    <Table.Td>{s.id}</Table.Td>
                    <Table.Td><Anchor component={Link} to={`/stories/${s.storyId}`} size="sm">US{s.storyId}</Anchor></Table.Td>
                    <Table.Td><Code>{s.targetPath}</Code> <MockBadge isMock={s.isMock} /></Table.Td>
                    <Table.Td>{s.testCaseIds.map((i) => `AQA-${i}`).join(', ')}</Table.Td>
                    <Table.Td>{s.validation ? <Text size="sm" c={errors ? 'red' : undefined}>{errors} error(s), {warnings} warning(s)</Text> : '—'}</Table.Td>
                    <Table.Td><Badge color={STATUS_COLOR[s.status]}>{s.status.replace('_', ' ')}</Badge></Table.Td>
                    <Table.Td><Text size="xs">{fmtDate(s.createdAt)} · {s.provider}</Text></Table.Td>
                    <Table.Td>
                      <Button size="xs" variant="light" onClick={() => setView(s)}>Review</Button>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
          {!scripts.data?.length && <Alert mt="sm">No scripts yet. Approve test cases on a user story, select them and click “Generate Playwright script”.</Alert>}
        </Tabs.Panel>
        <Tabs.Panel value="registry" pt="md">
          <Table striped withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Azure Test Case ID</Table.Th>
                <Table.Th>User Story ID</Table.Th>
                <Table.Th>Test case</Table.Th>
                <Table.Th>Script</Table.Th>
                <Table.Th>Playwright test</Table.Th>
                <Table.Th>Automation Status</Table.Th>
                <Table.Th>Associated in Azure</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {(registry.data ?? []).map((m: any) => (
                <Table.Tr key={m.testCaseId}>
                  <Table.Td>{m.adoTestCaseId ?? 'not published'}</Table.Td>
                  <Table.Td>{m.storyId}</Table.Td>
                  <Table.Td><Text size="sm">AQA-{m.testCaseId} {m.title}</Text></Table.Td>
                  <Table.Td><Code>{m.script ?? '—'}</Code></Table.Td>
                  <Table.Td><Text size="xs">{m.playwrightTest ?? '—'}</Text></Table.Td>
                  <Table.Td>{m.automationStatus}</Table.Td>
                  <Table.Td>{m.adoAutomationAssociated ? 'yes' : 'no'}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Tabs.Panel>
      </Tabs>

      <Modal opened={Boolean(view)} onClose={() => setView(null)} size="90%" title={view ? `Script #${view.id} — ${view.targetPath}` : ''}>
        {view && (
          <Stack>
            <Group>
              <Badge color={STATUS_COLOR[view.status]}>{view.status}</Badge>
              <MockBadge isMock={view.isMock} />
              <Text size="sm">Staged at <Code>data/staging/{view.stagedPath}</Code> · target <Code>{view.targetPath}</Code></Text>
            </Group>
            {view.validation && (
              <Section title={`Validation: ${view.validation.ok ? 'passed' : 'FAILED'}`}>
                <List size="sm">
                  {view.validation.issues.map((i, n) => (
                    <List.Item key={n}>
                      <Badge size="xs" color={i.level === 'error' ? 'red' : 'yellow'}>{i.level}</Badge> <b>{i.rule}</b>{i.line ? ` (line ${i.line})` : ''}: {i.message}
                    </List.Item>
                  ))}
                  {!view.validation.issues.length && <Text size="sm">No issues.</Text>}
                </List>
                {view.validation.listNote && <Text size="sm" mt="xs">{view.validation.listNote}</Text>}
              </Section>
            )}
            {editing === null ? (
              <ScrollArea h={420}>
                <Code block>{view.code}</Code>
              </ScrollArea>
            ) : (
              <Stack gap="xs">
                <Alert color="blue">Your revision is saved as a new staged version (attributed to you), validated, and reaches the regression pack only through “Approve &amp; promote”. The platform header is kept automatically.</Alert>
                <Textarea value={editing} onChange={(e) => setEditing(e.currentTarget.value)} autosize minRows={18} maxRows={30} styles={{ input: { fontFamily: 'monospace', fontSize: 12 } }} />
                <TextInput placeholder="What did you change and why?" value={editNote} onChange={(e) => setEditNote(e.currentTarget.value)} />
              </Stack>
            )}
            <Group justify="flex-end">
              {editing === null ? (
                <Button variant="default" onClick={() => setEditing(view.code)}>Edit code</Button>
              ) : (
                <>
                  <Button variant="default" onClick={() => setEditing(null)}>Cancel edit</Button>
                  <Button loading={busy === 'rev'} onClick={() => act('rev', () => post(`/api/automation/scripts/${view.id}/revise`, { code: editing, comment: editNote || undefined, confirm: true }), (r) => `Saved as version #${r.id}: ${r.status}`).then((r) => { if (r) { setEditing(null); setEditNote(''); setView(r); } })}>Save as new version</Button>
                </>
              )}
              <Button variant="default" loading={busy === 'val'} onClick={() => act('val', () => post(`/api/automation/scripts/${view.id}/validate`), (r) => `Validation ${r.validation.ok ? 'passed' : 'failed'}`).then((r) => r && setView(r))}>Re-validate</Button>
              {view.status !== 'promoted' && view.status !== 'rejected' && (
                <Button color="gray" variant="light" loading={busy === 'rej'} onClick={() => act('rej', () => post(`/api/automation/scripts/${view.id}/reject`, { comment: window.prompt('Reason (optional)') ?? undefined }), () => 'Script rejected').then(() => setView(null))}>Reject</Button>
              )}
              {view.status === 'validated' && (
                <Button loading={busy === 'pro'} onClick={() => window.confirm(`Copy this script into the regression framework at ${view.targetPath}? This changes the regression repository.`) && act('pro', () => post(`/api/automation/scripts/${view.id}/promote`, { confirm: true }), (r) => `Promoted. ${r.validation?.listNote ?? ''}`).then(() => setView(null))}>
                  Approve &amp; promote to framework
                </Button>
              )}
              {(view.status === 'promoted' || view.status === 'validated') && (
                <Button variant="light" color="grape" loading={busy === 'regen'} onClick={() => act('regen', () => post('/api/automation/generate', { testCaseIds: view.testCaseIds, useExecutionFeedback: true }), (r) => `New version #${r.id} generated from UAT feedback: ${r.status}`).then(() => setView(null))}>
                  Regenerate with UAT feedback
                </Button>
              )}
              {view.status === 'promoted' && (
                <Button variant="light" loading={busy === 'ass'} onClick={() => window.confirm('Set the Associated Automation fields on the Azure DevOps test cases?') && act('ass', () => post(`/api/automation/scripts/${view.id}/associate`, { confirm: true }), (r) => r.map((x: any) => `AQA-${x.testCaseId}: ${x.associated ? 'associated' : x.reason}`).join('; '))}>
                  Associate with Azure test cases
                </Button>
              )}
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
