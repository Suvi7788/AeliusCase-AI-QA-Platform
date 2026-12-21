import { Button, Group, SegmentedControl, Text } from '@mantine/core';
import { IconFilterOff } from '@tabler/icons-react';

export type OutcomeFilterValue = 'all' | 'passed' | 'failed';

/** Failed includes Timed Out: both are failed tests. */
const FAILED = new Set(['Failed', 'Timed Out']);

export function matchesOutcome(status: string | null | undefined, filter: OutcomeFilterValue): boolean {
  if (filter === 'passed') return status === 'Passed';
  if (filter === 'failed') return FAILED.has(status ?? '');
  return true;
}

/** Show all / only passed / only failed results of one run, with a button to clear back to the full list. */
export function OutcomeFilter({ statuses, value, onChange }: { statuses: (string | null | undefined)[]; value: OutcomeFilterValue; onChange: (v: OutcomeFilterValue) => void }) {
  const passed = statuses.filter((s) => matchesOutcome(s, 'passed')).length;
  const failed = statuses.filter((s) => matchesOutcome(s, 'failed')).length;
  return (
    <Group gap="xs">
      <Text size="sm" c="dimmed">Show</Text>
      <SegmentedControl
        size="xs"
        value={value}
        onChange={(v) => onChange(v as OutcomeFilterValue)}
        data={[
          { value: 'all', label: `All (${statuses.length})` },
          { value: 'passed', label: `Passed only (${passed})` },
          { value: 'failed', label: `Failed only (${failed})` },
        ]}
      />
      <Button size="xs" variant="subtle" color="gray" leftSection={<IconFilterOff size={14} />} disabled={value === 'all'} onClick={() => onChange('all')}>
        Clear filter
      </Button>
    </Group>
  );
}
