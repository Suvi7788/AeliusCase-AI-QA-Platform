import { useState } from 'react';
import { Badge, Button, Group, Modal, Stack, Text, Textarea, Tooltip } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { IconArrowBackUp, IconEyeOff } from '@tabler/icons-react';
import { get, notifyError, notifyOk, post, reviewer } from '../api';
import { fmtDate } from './common';

/** Displayed Run ID. */
export const runLabel = (id: number) => `RUN-${String(id).padStart(6, '0')}`;

const RUN_COLOR: Record<string, string> = {
  Passed: 'teal',
  Failed: 'red',
  Blocked: 'orange',
  Incomplete: 'yellow',
  Running: 'blue',
  Queued: 'gray',
  'Pending approval': 'gray',
  Cancelled: 'gray',
  Error: 'red',
};

/** Overall status of a test run (always a text label). */
export function RunStatusBadge({ status }: { status: string }) {
  return <Badge variant="light" color={RUN_COLOR[status] ?? 'gray'} style={{ overflow: 'visible', flexShrink: 0 }}>{status}</Badge>;
}

export interface Exclusion {
  id: number;
  reason: string;
  excludedBy: string;
  excludedAt: string;
  revokedBy?: string | null;
  revokedAt?: string | null;
  revokeReason?: string | null;
}

/** Marks a record that is excluded from reporting (it stays visible in every history view). */
export function ExcludedBadge({ e }: { e: Exclusion | null | undefined }) {
  if (!e) return null;
  return (
    <Tooltip multiline w={320} label={`Excluded from reporting by ${e.excludedBy} on ${fmtDate(e.excludedAt)}: ${e.reason}`}>
      <Badge size="sm" color="gray" variant="outline" leftSection={<IconEyeOff size={12} />}>excluded</Badge>
    </Tooltip>
  );
}

/** Whether the current reviewer may exclude / restore results and merge identities (QA_LEADS). */
export function usePermissions() {
  return useQuery<{ actor: string; canManage: boolean; qaLeadsConfigured: boolean }>({ queryKey: ['history-permissions', reviewer.get()], queryFn: () => get('/api/history/permissions') });
}

/**
 * Exclude a result from reporting, or restore it. Always asks for a reason; the server checks the QA-lead permission
 * and records both in the audit trail. The result itself is never changed or hidden.
 */
export function ExclusionControl({ resultId, excluded, size = 'xs' }: { resultId: number; excluded: Exclusion | null | undefined; size?: 'xs' | 'sm' }) {
  const perms = usePermissions();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const restoring = Boolean(excluded);
  if (!perms.data?.canManage) {
    return perms.data && !perms.data.qaLeadsConfigured ? null : (
      <Tooltip label="Only QA leads (QA_LEADS) can exclude or restore results.">
        <Button size={size} variant="subtle" color="gray" disabled>{restoring ? 'Restore' : 'Exclude'}</Button>
      </Tooltip>
    );
  }
  const submit = async () => {
    setBusy(true);
    try {
      await post(`/api/results/${resultId}/${restoring ? 'restore' : 'exclude'}`, { confirm: true, reason });
      notifyOk(restoring ? `Result #${resultId} counts in reporting again` : `Result #${resultId} excluded from reporting (still in history)`);
      setOpen(false);
      setReason('');
      qc.invalidateQueries();
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size={size} variant="light" color={restoring ? 'teal' : 'gray'} leftSection={restoring ? <IconArrowBackUp size={14} /> : <IconEyeOff size={14} />} onClick={(ev) => { ev.stopPropagation(); setOpen(true); }}>
        {restoring ? 'Restore to reporting' : 'Exclude from reporting'}
      </Button>
      <Modal opened={open} onClose={() => setOpen(false)} title={restoring ? `Restore result #${resultId} to reporting` : `Exclude result #${resultId} from reporting`} onClick={(ev) => ev.stopPropagation()}>
        <Stack>
          <Text size="sm">
            {restoring
              ? 'The result will count again in the latest status and the historical statistics.'
              : 'The result stays in every history view, flagged as excluded, with its evidence and AI analysis. It no longer counts in the latest status or the historical statistics. This can be reversed.'}
          </Text>
          {excluded && <Text size="xs" c="dimmed">Excluded by {excluded.excludedBy} on {fmtDate(excluded.excludedAt)}: {excluded.reason}</Text>}
          <Textarea label="Reason (required, recorded in the audit trail)" minRows={3} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={reason.trim().length < 10} onClick={submit}>{restoring ? 'Restore' : 'Exclude'}</Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

/** "Resolved in RUN-x": the failure passed in a later execution (the failure itself is kept as it was). */
export function ResolvedNote({ by }: { by: { runId: string; at?: string } | null | undefined }) {
  if (!by) return null;
  return (
    <Tooltip label={`Passed in a later execution (${by.runId}${by.at ? `, ${fmtDate(by.at)}` : ''}). This failure, its evidence and AI analysis are kept as they were.`}>
      <Text size="xs" c="teal.8" fw={600} style={{ whiteSpace: 'nowrap' }}>✓ resolved in {by.runId}</Text>
    </Tooltip>
  );
}
