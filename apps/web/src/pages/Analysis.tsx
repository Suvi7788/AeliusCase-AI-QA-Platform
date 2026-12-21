import { Alert, Anchor, Badge, Button, Code, Group, List, Modal, NumberInput, Paper, Select, Stack, Table, Tabs, Text, TextInput, Textarea, Title } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { FAILURE_CATEGORIES, type BugDto } from '@aqa/shared';
import { toAllowed, useBugFields } from '../components/BugFromResult';
import { get, post, patch, notifyError, notifyOk } from '../api';
import { MockBadge, fmtDate } from '../components/common';
import { AnalysisQueue } from './AnalysisQueue';

export function AnalysisPage() {
  const qc = useQueryClient();
  const counts = useQuery<{ pending: number }>({ queryKey: ['failure-counts', 'tab'], queryFn: () => get('/api/failures/counts') });
  const bugs = useQuery<BugDto[]>({ queryKey: ['bugs'], queryFn: () => get('/api/bugs') });
  const [editBug, setEditBug] = useState<BugDto | null>(null);
  const refresh = () => ['failures', 'failure-counts', 'bugs', 'dashboard'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => {
    try {
      notifyOk(msg(await fn()));
      refresh();
    } catch (e) {
      notifyError(e);
    }
  };

  return (
    <Stack>
      <Title order={2}>AI Analysis</Title>
      <Tabs defaultValue="failures">
        <Tabs.List>
          <Tabs.Tab value="failures">Review queue ({counts.data?.pending ?? 0} pending)</Tabs.Tab>
          <Tabs.Tab value="bugs">Defects ({bugs.data?.length ?? 0})</Tabs.Tab>
          <Tabs.Tab value="ai">AI activity log</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="failures" pt="md">
          <AnalysisQueue />
        </Tabs.Panel>
        <Tabs.Panel value="bugs" pt="md">
          <Table striped withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>#</Table.Th>
                <Table.Th>Title</Table.Th>
                <Table.Th>Severity</Table.Th>
                <Table.Th>P</Table.Th>
                <Table.Th>Story</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th>Azure Bug</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {(bugs.data ?? []).map((b) => (
                <Table.Tr key={b.id}>
                  <Table.Td>{b.id}</Table.Td>
                  <Table.Td maw={420}>{b.title}</Table.Td>
                  <Table.Td>{b.severity}</Table.Td>
                  <Table.Td>{b.priority}</Table.Td>
                  <Table.Td>{b.storyId ? `US${b.storyId}` : '—'}</Table.Td>
                  <Table.Td><Badge color={b.status === 'published' ? 'teal' : b.status === 'approved' ? 'blue' : b.status === 'rejected' ? 'gray' : 'yellow'}>{b.status}</Badge></Table.Td>
                  <Table.Td>{b.adoBugId ?? '—'}</Table.Td>
                  <Table.Td>
                    <Group gap={4} wrap="nowrap">
                      {b.status === 'draft' && <Button size="xs" variant="default" onClick={() => setEditBug(b)}>Edit</Button>}
                      {b.status === 'draft' && <Button size="xs" onClick={() => act(() => post(`/api/bugs/${b.id}/approve`), () => 'Bug approved')}>Approve</Button>}
                      {b.status === 'approved' && <Button size="xs" color="red" onClick={() => window.confirm('Create this bug in Azure DevOps?') && act(() => post(`/api/bugs/${b.id}/publish`, { confirm: true }), (r) => `Azure DevOps bug ${r.adoBugId}${r.reused ? ' (existing open bug with the same title reused)' : ''}`)}>Publish</Button>}
                      {(b.status === 'draft' || b.status === 'approved') && <Button size="xs" variant="subtle" color="gray" onClick={() => act(() => post(`/api/bugs/${b.id}/reject`, {}), () => 'Bug draft rejected')}>Reject</Button>}
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed" mt="xs">Existing Azure DevOps bugs are never closed or modified by the platform.</Text>
        </Tabs.Panel>
        <Tabs.Panel value="ai" pt="md">
          <AiLog />
        </Tabs.Panel>
      </Tabs>
      <BugEditor bug={editBug} onClose={() => setEditBug(null)} onSaved={refresh} />
    </Stack>
  );
}

function AiLog() {
  const { data = [] } = useQuery({ queryKey: ['ai-activity'], queryFn: () => get('/api/ai-activity') });
  return (
    <Table striped withTableBorder>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>When</Table.Th>
          <Table.Th>Agent</Table.Th>
          <Table.Th>Provider</Table.Th>
          <Table.Th>Story</Table.Th>
          <Table.Th>Status</Table.Th>
          <Table.Th>Output / error</Table.Th>
          <Table.Th>Tokens in/out</Table.Th>
          <Table.Th>Time</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {data.map((l: any) => (
          <Table.Tr key={l.id}>
            <Table.Td><Text size="xs">{fmtDate(l.createdAt)}</Text></Table.Td>
            <Table.Td>{l.agent}</Table.Td>
            <Table.Td>{l.provider}{l.model ? ` · ${l.model}` : ''} <MockBadge isMock={l.isMock} /></Table.Td>
            <Table.Td>{l.storyId ?? '—'}</Table.Td>
            <Table.Td><Badge color={l.status === 'success' ? 'teal' : 'red'}>{l.status}</Badge></Table.Td>
            <Table.Td maw={420}><Text size="xs">{l.error ?? l.outputSummary}</Text></Table.Td>
            <Table.Td>{l.inputTokens ?? '—'} / {l.outputTokens ?? '—'}</Table.Td>
            <Table.Td>{l.durationMs ? `${(l.durationMs / 1000).toFixed(1)}s` : '—'}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function BugEditor({ bug, onClose, onSaved }: { bug: BugDto | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<BugDto | null>(bug);
  const fields = useBugFields();
  if (bug && (!f || f.id !== bug.id)) setF(bug);
  if (!bug || !f) return null;
  return (
    <Modal opened onClose={onClose} title={`Bug draft #${f.id}`} size="lg">
      <Stack>
        <TextInput label="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.currentTarget.value })} />
        <Textarea label="Reproduction steps (one per line)" autosize minRows={4} value={f.reproSteps.join('\n')} onChange={(e) => setF({ ...f, reproSteps: e.currentTarget.value.split('\n') })} />
        <Textarea label="Expected result" autosize minRows={2} value={f.expectedResult} onChange={(e) => setF({ ...f, expectedResult: e.currentTarget.value })} />
        <Textarea label="Actual result" autosize minRows={2} value={f.actualResult} onChange={(e) => setF({ ...f, actualResult: e.currentTarget.value })} />
        <Group grow>
          <Select label="Severity" data={fields.data?.severity ?? [f.severity]} value={toAllowed(f.severity, fields.data?.severity)} onChange={(v) => v && setF({ ...f, severity: v as any })} />
          <NumberInput label="Priority" min={1} max={4} value={f.priority} onChange={(v) => setF({ ...f, priority: Number(v) || 2 })} />
        </Group>
        <Group justify="flex-end">
          <Button onClick={async () => {
            try {
              await patch(`/api/bugs/${f.id}`, { title: f.title, reproSteps: f.reproSteps.filter((s) => s.trim()), expectedResult: f.expectedResult, actualResult: f.actualResult, severity: f.severity, priority: f.priority });
              notifyOk('Bug draft saved');
              onSaved();
              onClose();
            } catch (e) {
              notifyError(e);
            }
          }}>Save</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
