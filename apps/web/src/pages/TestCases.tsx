import { Anchor, Badge, Group, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { AUTOMATION_STATUSES, type TestCaseDto } from '@aqa/shared';
import { get } from '../api';
import { AutomationBadge, DuplicateBadge, ExecBadge, ReviewBadge } from '../components/common';
import { StorySelect } from '../components/StorySelect';

export function TestCasesPage() {
  const [storyId, setStoryId] = useState<number | ''>('');
  const [reviewStatus, setReview] = useState<string | null>(null);
  const [automationStatus, setAuto] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const navigate = useNavigate();
  const qs = new URLSearchParams();
  if (storyId) qs.set('storyId', String(storyId));
  if (reviewStatus) qs.set('reviewStatus', reviewStatus);
  if (automationStatus) qs.set('automationStatus', automationStatus);
  if (search) qs.set('search', search);
  const { data = [] } = useQuery<TestCaseDto[]>({ queryKey: ['test-cases', qs.toString()], queryFn: () => get(`/api/test-cases?${qs}`) });
  const existing = useQuery({ queryKey: ['stories'], queryFn: () => get('/api/stories') });

  return (
    <Stack>
      <Title order={2}>Test Case Management</Title>
      <Group>
        <StorySelect placeholder="User story (search ID or title)" value={storyId} onChange={(v) => setStoryId(v ?? '')} w={320} />
        <Select placeholder="Review status" clearable data={['draft', 'approved', 'rejected']} value={reviewStatus} onChange={setReview} w={160} />
        <Select placeholder="Automation status" clearable data={[...AUTOMATION_STATUSES]} value={automationStatus} onChange={setAuto} w={190} />
        <TextInput placeholder="Search title, module, Azure id" value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={260} />
        <Text size="sm" c="dimmed">{data.length} generated test case(s)</Text>
      </Group>
      <Table striped highlightOnHover withTableBorder>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Test Case ID</Table.Th>
            <Table.Th>Azure TC</Table.Th>
            <Table.Th>Title</Table.Th>
            <Table.Th>User Story</Table.Th>
            <Table.Th>Module</Table.Th>
            <Table.Th>Priority</Table.Th>
            <Table.Th>Test Type</Table.Th>
            <Table.Th>Duplicate</Table.Th>
            <Table.Th>Review</Table.Th>
            <Table.Th>Automation Status</Table.Th>
            <Table.Th>Execution Status</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {data.map((c) => (
            <Table.Tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/test-cases/${c.id}`)}>
              <Table.Td><Anchor component={Link} to={`/test-cases/${c.id}`} size="sm" onClick={(e) => e.stopPropagation()}>AQA-{c.id}</Anchor></Table.Td>
              <Table.Td>{c.adoTestCaseId ?? '—'}</Table.Td>
              <Table.Td maw={420}><Text size="sm">{c.title}</Text></Table.Td>
              <Table.Td><Anchor component={Link} to={`/stories/${c.storyId}`} size="sm" onClick={(e) => e.stopPropagation()}>US{c.storyId}</Anchor></Table.Td>
              <Table.Td><Text size="xs">{c.module}</Text></Table.Td>
              <Table.Td>{c.priority}</Table.Td>
              <Table.Td><Badge variant="outline" size="sm">{c.testType}</Badge></Table.Td>
              <Table.Td><DuplicateBadge status={c.duplicateStatus} reason={c.duplicateReason} /></Table.Td>
              <Table.Td><ReviewBadge status={c.reviewStatus} /></Table.Td>
              <Table.Td><AutomationBadge status={c.automationStatus} /></Table.Td>
              <Table.Td><ExecBadge status={c.lastExecutionStatus} /></Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <Text size="sm" c="dimmed">
        Existing Azure DevOps test cases are shown per story under <Anchor component={Link} to="/stories">User Story Testing</Anchor> (coverage tab).
        {existing.data ? ` ${existing.data.length} stories retrieved.` : ''}
      </Text>
    </Stack>
  );
}
