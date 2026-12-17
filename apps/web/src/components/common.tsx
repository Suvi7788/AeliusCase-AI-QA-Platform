import { Badge, Group, Paper, Stack, Text, Tooltip, Box } from '@mantine/core';
import {
  IconCircleCheck,
  IconCircleX,
  IconPlayerSkipForward,
  IconBan,
  IconCircleDashed,
  IconFlask,
  IconAlertTriangle,
  IconClockExclamation,
} from '@tabler/icons-react';
import type { ReactNode } from 'react';

/** Execution status: reserved status colours, always with an icon and a text label (never colour alone). */
const EXEC: Record<string, { color: string; icon: ReactNode }> = {
  Passed: { color: 'teal', icon: <IconCircleCheck size={14} /> },
  Failed: { color: 'red', icon: <IconCircleX size={14} /> },
  Skipped: { color: 'gray', icon: <IconPlayerSkipForward size={14} /> },
  Blocked: { color: 'orange', icon: <IconBan size={14} /> },
  'Not Run': { color: 'gray', icon: <IconCircleDashed size={14} /> },
  /** Reported outcome: stored as Failed with the time-out flag. */
  'Timed Out': { color: 'red', icon: <IconClockExclamation size={14} /> },
};

export function ExecBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <Text size="xs" c="dimmed">—</Text>;
  const s = EXEC[status] ?? { color: 'gray', icon: null };
  return (
    <Badge variant="light" color={s.color} leftSection={s.icon}>
      {status}
    </Badge>
  );
}

const REVIEW: Record<string, string> = { draft: 'yellow', approved: 'teal', rejected: 'gray' };
export function ReviewBadge({ status }: { status: string }) {
  return (
    <Badge variant="dot" color={REVIEW[status] ?? 'gray'} maw="none">
      {status}
    </Badge>
  );
}

const DUP: Record<string, string> = { new: 'blue', similar: 'yellow', duplicate: 'red' };
export function DuplicateBadge({ status, reason }: { status: string; reason?: string | null }) {
  if (status === 'new') return <Badge variant="outline" color="blue">new</Badge>;
  return (
    <Tooltip label={reason ?? ''} multiline w={320} disabled={!reason}>
      <Badge variant="filled" color={DUP[status]} leftSection={<IconAlertTriangle size={12} />}>
        {status}
      </Badge>
    </Tooltip>
  );
}

export function AutomationBadge({ status }: { status: string }) {
  const color = status === 'Automated' ? 'teal' : status === 'Script Validated' ? 'cyan' : status === 'Script Generated' ? 'blue' : status === 'Planned' ? 'gray' : 'dark';
  return (
    <Badge variant="light" color={color} style={{ overflow: "visible" }} maw="none">
      {status}
    </Badge>
  );
}

export function CategoryBadge({ category }: { category: string }) {
  const color = category === 'Application Defect' ? 'red' : category === 'Unknown Failure' ? 'gray' : category === 'Environment Failure' || category === 'Authentication Failure' ? 'orange' : 'indigo';
  return (
    <Badge variant="light" color={color} maw="none" style={{ overflow: "visible", flexShrink: 0 }} styles={{ label: { overflow: "visible", textOverflow: "clip" } }}>
      {category}
    </Badge>
  );
}

/** Shown on everything produced by the rule-based mock provider. */
export function MockBadge({ isMock }: { isMock: boolean | undefined }) {
  if (!isMock) return null;
  return (
    <Tooltip label="Produced by rule-based heuristics, not by an AI model. Configure an AI provider for real analysis." multiline w={280}>
      <Badge color="orange" variant="filled" leftSection={<IconFlask size={12} />}>
        MOCK
      </Badge>
    </Tooltip>
  );
}

/** KPI tile: value in the text ink, never coloured; the label says what it is. */
export function StatTile({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {label}
      </Text>
      <Text fz={30} fw={700} lh={1.2}>
        {value}
      </Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </Paper>
  );
}

/** Pass/fail proportion bar: status colours, 2px surface gaps, and text labels so it is not colour-only. */
export function ResultBar({ passed, failed, other, failedLabel = 'Failed', otherLabel = 'Other' }: { passed: number; failed: number; other: number; failedLabel?: string; otherLabel?: string }) {
  const total = passed + failed + other;
  if (!total) return <Text size="sm" c="dimmed">No executed tests yet.</Text>;
  const seg = [
    { label: 'Passed', n: passed, color: 'var(--mantine-color-teal-6)' },
    { label: failedLabel, n: failed, color: 'var(--mantine-color-red-6)' },
    { label: otherLabel, n: other, color: 'var(--mantine-color-gray-5)' },
  ].filter((s) => s.n > 0);
  return (
    <Stack gap={6}>
      <Box style={{ display: 'flex', gap: 2, height: 12 }} role="img" aria-label={seg.map((s) => `${s.label} ${s.n}`).join(', ')}>
        {seg.map((s, i) => (
          <Tooltip key={s.label} label={`${s.label}: ${s.n} (${Math.round((100 * s.n) / total)}%)`}>
            <Box
              style={{
                flex: s.n,
                background: s.color,
                borderRadius: `${i === 0 ? 4 : 0}px ${i === seg.length - 1 ? 4 : 0}px ${i === seg.length - 1 ? 4 : 0}px ${i === 0 ? 4 : 0}px`,
              }}
            />
          </Tooltip>
        ))}
      </Box>
      <Group gap="md">
        {seg.map((s) => (
          <Group key={s.label} gap={6}>
            <Box w={10} h={10} style={{ background: s.color, borderRadius: 2 }} />
            <Text size="xs">
              {s.label} {s.n} ({Math.round((100 * s.n) / total)}%)
            </Text>
          </Group>
        ))}
      </Group>
    </Stack>
  );
}

export function Section({ title, right, children }: { title: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" mb="sm">
        <Text fw={600} component="div">{title}</Text>
        {right}
      </Group>
      {children}
    </Paper>
  );
}

export const fmtDate = (s: string | null | undefined) => (s ? new Date(s).toLocaleString() : '—');
