import { Anchor, Button, Group, Select, Stack, Table, Text, Title, Alert } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { get, post, notifyError, notifyOk, withToken } from '../api';
import { Section } from '../components/common';

export function ReportsPage() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['reports'], queryFn: () => get('/api/reports') });
  const [storyId, setStoryId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const stories = (data?.stories ?? []).map((s: any) => ({ value: String(s.id), label: `US${s.id} — ${s.title} (${s.executions} execution(s))` }));
  return (
    <Stack>
      <Title order={2}>Reports</Title>
      <Section title="QA report for a user story">
        <Text size="sm" mb="sm">
          Includes user story details, regression scope, test cases generated and approved, coverage matrix, automation coverage, the latest execution summary, failed test details with AI root cause, defect references and evidence links.
        </Text>
        <Group align="flex-end">
          <Select label="User story" data={stories} value={storyId} onChange={setStoryId} searchable w={460} />
          <Button variant="default" disabled={!storyId} component="a" href={storyId ? withToken(`/api/reports/story/${storyId}?format=html`) : undefined} target="_blank">
            View
          </Button>
          <Button
            disabled={!storyId}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await post(`/api/reports/story/${storyId}`);
                notifyOk(`Saved ${r.files.join(', ')}`);
                qc.invalidateQueries({ queryKey: ['reports'] });
              } catch (e) {
                notifyError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Generate &amp; save (HTML, Markdown, JSON)
          </Button>
        </Group>
      </Section>
      <Section title="Saved reports">
        {data?.files?.length ? (
          <Table striped>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>File</Table.Th>
                <Table.Th>Story</Table.Th>
                <Table.Th>Size</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.files.map((f: any) => (
                <Table.Tr key={f.file}>
                  <Table.Td><Anchor href={withToken(`/api/reports/files/${f.file}`)} target="_blank">{f.file}</Anchor></Table.Td>
                  <Table.Td>US{f.storyId}</Table.Td>
                  <Table.Td>{(f.size / 1024).toFixed(1)} KB</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        ) : (
          <Alert>No saved reports yet.</Alert>
        )}
      </Section>
    </Stack>
  );
}
