import { ActionIcon, Button, Group, Modal, NumberInput, Select, Stack, Text, TextInput, Textarea } from '@mantine/core';
import { IconPlus, IconTrash, IconArrowUp } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { TEST_TYPES, CASE_TYPES, AUTOMATION_FEASIBILITY, type TestCaseDto } from '@aqa/shared';
import { patch, notifyError, notifyOk } from '../api';

/** QA editing of a generated test case (title, description, preconditions, data, steps, expected results...). */
export function TestCaseEditor({ testCase, onClose, onSaved }: { testCase: TestCaseDto | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<TestCaseDto | null>(testCase);
  const [saving, setSaving] = useState(false);
  useEffect(() => setForm(testCase), [testCase]);
  if (!form) return null;
  const set = (k: keyof TestCaseDto, v: any) => setForm({ ...form, [k]: v });
  const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

  const save = async () => {
    setSaving(true);
    try {
      await patch(`/api/test-cases/${form.id}`, {
        title: form.title,
        description: form.description,
        preconditions: form.preconditions,
        testData: form.testData,
        steps: form.steps.filter((s) => s.action.trim()),
        priority: form.priority,
        testType: form.testType,
        module: form.module,
        caseType: form.caseType,
        automationFeasibility: form.automationFeasibility,
      });
      notifyOk(`AQA-${form.id} saved${testCase?.reviewStatus === 'approved' ? ' (returned to draft: approve it again)' : ''}`);
      onSaved();
      onClose();
    } catch (e) {
      notifyError(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal opened={Boolean(testCase)} onClose={onClose} title={`Edit AQA-${form.id}`} size="xl">
      <Stack gap="sm">
        <TextInput label="Title" value={form.title} onChange={(e) => set('title', e.currentTarget.value)} />
        <Textarea label="Description" autosize minRows={2} value={form.description} onChange={(e) => set('description', e.currentTarget.value)} />
        <Group grow>
          <Select label="Test type" data={[...TEST_TYPES]} value={form.testType} onChange={(v) => v && set('testType', v)} />
          <Select label="Case type" data={[...CASE_TYPES]} value={form.caseType} onChange={(v) => v && set('caseType', v)} />
          <NumberInput label="Priority" min={1} max={4} value={form.priority} onChange={(v) => set('priority', Number(v) || 2)} />
          <Select label="Automation feasibility" data={[...AUTOMATION_FEASIBILITY]} value={form.automationFeasibility} onChange={(v) => v && set('automationFeasibility', v)} />
        </Group>
        <TextInput label="Module" value={form.module} onChange={(e) => set('module', e.currentTarget.value)} />
        <Textarea label="Preconditions (one per line)" autosize minRows={2} value={form.preconditions.join('\n')} onChange={(e) => set('preconditions', lines(e.currentTarget.value))} />
        <Textarea label="Test data (one per line)" autosize minRows={1} value={form.testData.join('\n')} onChange={(e) => set('testData', lines(e.currentTarget.value))} />
        <Text fw={600} size="sm">
          Steps and expected results
        </Text>
        {form.steps.map((s, i) => (
          <Group key={i} align="flex-start" wrap="nowrap">
            <Text size="sm" w={20} mt={8}>
              {i + 1}.
            </Text>
            <Textarea style={{ flex: 1 }} autosize minRows={1} placeholder="Action" value={s.action} onChange={(e) => set('steps', form.steps.map((x, j) => (j === i ? { ...x, action: e.currentTarget.value } : x)))} />
            <Textarea style={{ flex: 1 }} autosize minRows={1} placeholder="Expected result" value={s.expected} onChange={(e) => set('steps', form.steps.map((x, j) => (j === i ? { ...x, expected: e.currentTarget.value } : x)))} />
            <ActionIcon variant="subtle" disabled={i === 0} onClick={() => { const a = [...form.steps]; [a[i - 1], a[i]] = [a[i]!, a[i - 1]!]; set('steps', a); }} aria-label="Move up">
              <IconArrowUp size={16} />
            </ActionIcon>
            <ActionIcon variant="subtle" color="red" disabled={form.steps.length === 1} onClick={() => set('steps', form.steps.filter((_, j) => j !== i))} aria-label="Remove step">
              <IconTrash size={16} />
            </ActionIcon>
          </Group>
        ))}
        <Group justify="space-between">
          <Button variant="subtle" leftSection={<IconPlus size={16} />} onClick={() => set('steps', [...form.steps, { action: '', expected: '' }])}>
            Add step
          </Button>
          <Group>
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button loading={saving} onClick={save}>
              Save
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
