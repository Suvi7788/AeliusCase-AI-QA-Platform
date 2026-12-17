import { useState } from 'react';
import { Alert, Anchor, Badge, Button, Checkbox, Group, Modal, Paper, ScrollArea, Select, SimpleGrid, Stack, Table, Text, Textarea, Title, Tooltip } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { IconDownload, IconExternalLink, IconGitCompare, IconGitMerge } from '@tabler/icons-react';
import { get, notifyError, notifyOk, post, withToken } from '../api';
import { CategoryBadge, ExecBadge, Section, fmtDate } from '../components/common';
import { ExcludedBadge, ExclusionControl, ResolvedNote, usePermissions } from '../components/history';

const fileUrl = (id: number, download = false) => withToken(`/api/attachments/${id}${download ? '?download=1' : ''}`);
const secs = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

type Ev = { id: number; name: string; kind: string; attemptNo: number | null; available: boolean; deletedAt: string | null };

/**
 * Execution history of one test, oldest first: every execution with its run, who executed it, outcome, duration,
 * failure reason, AI analysis and evidence. Any two executions can be compared side by side.
 */
export function TestHistoryPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const { data, error } = useQuery<any>({ queryKey: ['test-history', id], queryFn: () => get(`/api/history/tests/${id}`) });
  const tv = useQuery<any>({ queryKey: ['trace-viewer'], queryFn: () => get('/api/trace-viewer') });
  const compare = (params.get('compare') ?? '').split(',').filter(Boolean).map(Number);
  const toggle = (rid: number) => {
    const next = compare.includes(rid) ? compare.filter((x) => x !== rid) : [...compare, rid].slice(-2);
    const p = new URLSearchParams(params);
    if (next.length) p.set('compare', next.join(','));
    else p.delete('compare');
    setParams(p, { replace: true });
  };
  if (error) return <Alert color="red">{(error as Error).message}</Alert>;
  if (!data) return null;
  const t = data.test;
  const pos = data.position;
  const traceViewer = tv.data?.available ? tv.data.path : null;
  const traceViewerUrl = (e: Ev) => `${traceViewer}?trace=${encodeURIComponent(`${window.location.origin}${fileUrl(e.id)}`)}`;

  return (
    <Stack>
      <div>
        <Text size="sm" c="dimmed"><Anchor component={Link} to="/results" size="sm">Execution Centre</Anchor> › Test #{t.id}</Text>
        <Title order={2}>{t.testCaseId ? `AQA-${t.testCaseId} ` : ''}{t.testCaseTitle ?? t.title}</Title>
        {t.testCaseTitle && <Text size="sm" c="dimmed">Playwright: {t.title}</Text>}
        <Text size="xs" c="dimmed">
          {t.storyId ? <><Anchor component={Link} to={`/stories/${t.storyId}`} size="xs">US{t.storyId}</Anchor> · </> : null}{t.file ?? 'no file'}{t.automationId ? ` · automation id ${t.automationId}` : ''} · first seen {fmtDate(t.firstSeenAt)} · last seen {fmtDate(t.lastSeenAt)}
        </Text>
      </div>

      <SimpleGrid cols={{ base: 1, md: 3 }}>
        <Paper withBorder p="md">
          <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Latest execution</Text>
          {pos?.latest ? <Group gap={6} mt={4}><ExecBadge status={pos.latest.outcome} /><Anchor component={Link} to={`/results/${pos.latest.resultId}`} size="sm">{pos.latest.runId}</Anchor><Text size="xs" c="dimmed">{fmtDate(pos.latest.at)}</Text></Group> : <Text size="sm" c="dimmed">only excluded records</Text>}
        </Paper>
        <Paper withBorder p="md">
          <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Last valid execution</Text>
          {pos?.lastValid ? <Group gap={6} mt={4}><ExecBadge status={pos.lastValid.outcome} /><Anchor component={Link} to={`/results/${pos.lastValid.resultId}`} size="sm">{pos.lastValid.runId}</Anchor><Text size="xs" c="dimmed">{fmtDate(pos.lastValid.at)}</Text></Group> : <Text size="sm" c="dimmed">none</Text>}
        </Paper>
        <Paper withBorder p="md">
          <Text size="xs" c="dimmed" tt="uppercase" fw={600}>History</Text>
          <Text size="sm" mt={4}>{pos?.executions ?? 0} execution(s) · {pos?.passes ?? 0} passed · {pos?.failures ?? 0} failed / timed out{pos?.excluded ? ` · ${pos.excluded} excluded` : ''}</Text>
        </Paper>
      </SimpleGrid>

      {compare.length === 2 && <CompareView a={compare[0]!} b={compare[1]!} onClose={() => { const p = new URLSearchParams(params); p.delete('compare'); setParams(p, { replace: true }); }} />}

      <Section
        title={`Executions, oldest first (${data.executions.length})`}
        right={<Text size="xs" c="dimmed"><IconGitCompare size={14} style={{ verticalAlign: 'middle' }} /> tick two executions to compare them</Text>}
      >
        <ScrollArea>
          <Table striped verticalSpacing="xs" miw={1100}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Compare</Table.Th>
                <Table.Th>Run · record</Table.Th>
                <Table.Th>Executed</Table.Th>
                <Table.Th>Executed by</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th>Duration</Table.Th>
                <Table.Th>Failure reason · AI analysis</Table.Th>
                <Table.Th>Evidence</Table.Th>
                <Table.Th>Reporting</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.executions.map((x: any) => {
                const shot: Ev | undefined = x.evidence.screenshots.find((s: Ev) => s.available);
                return (
                  <Table.Tr key={x.resultId} style={{ opacity: x.excluded ? 0.65 : 1, verticalAlign: 'top' }}>
                    <Table.Td><Checkbox aria-label={`Compare record ${x.resultId}`} checked={compare.includes(x.resultId)} onChange={() => toggle(x.resultId)} /></Table.Td>
                    <Table.Td>
                      <Anchor component={Link} to={`/runs/${x.executionId}`} size="sm" style={{ whiteSpace: 'nowrap' }}>{x.runId}</Anchor>
                      <Text size="xs"><Anchor component={Link} to={`/results/${x.resultId}`}>record #{x.resultId}</Anchor></Text>
                      <Text size="xs" c="dimmed">{x.executionType} · {x.environment}</Text>
                    </Table.Td>
                    <Table.Td><Text size="xs">{fmtDate(x.executedAt)}</Text></Table.Td>
                    <Table.Td><Text size="xs">{x.executedBy ?? '—'}</Text></Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap', minWidth: 140 }}>
                      <Stack gap={2}>
                        <Group gap={4} wrap="nowrap"><ExecBadge status={x.outcome} />{x.flaky && <Badge size="xs" color="orange">flaky</Badge>}</Group>
                        <ResolvedNote by={x.resolvedBy} />
                      </Stack>
                    </Table.Td>
                    <Table.Td>{secs(x.durationMs)}{x.attempts > 1 ? <Text size="xs" c="dimmed">{x.attempts} attempts</Text> : null}</Table.Td>
                    <Table.Td maw={380}>
                      {x.failureReason && <Text size="xs" c="red" lineClamp={3}>{x.failureReason}</Text>}
                      {x.analysis && (
                        <Stack gap={2} mt={4}>
                          <Group gap={4}><CategoryBadge category={x.analysis.category} /><Text size="xs" c="dimmed">{Math.round(x.analysis.confidence * 100)}%{x.analysis.inconclusive ? ' · inconclusive' : ''}{x.analysis.isMock ? ' · MOCK' : ''}</Text></Group>
                          <Text size="xs" lineClamp={3}>{x.analysis.rootCause}</Text>
                        </Stack>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Stack gap={4}>
                        {shot && <a href={fileUrl(shot.id)} target="_blank" rel="noreferrer"><img src={fileUrl(shot.id)} alt={shot.name} style={{ width: 120, maxHeight: 70, objectFit: 'cover', objectPosition: 'top', borderRadius: 4, border: '1px solid var(--mantine-color-gray-3)' }} /></a>}
                        <Group gap={6}>
                          {x.evidence.videos.filter((v: Ev) => v.available).slice(-1).map((v: Ev) => <Anchor key={v.id} size="xs" href={fileUrl(v.id)} target="_blank">video</Anchor>)}
                          {x.evidence.traces.filter((v: Ev) => v.available).slice(-1).map((v: Ev) => (
                            <Group key={v.id} gap={4}>
                              <Anchor size="xs" href={fileUrl(v.id, true)}><IconDownload size={12} /> trace</Anchor>
                              {traceViewer && <Anchor size="xs" href={traceViewerUrl(v)} target="_blank"><IconExternalLink size={12} /> viewer</Anchor>}
                            </Group>
                          ))}
                          {x.evidence.logs.filter((v: Ev) => v.available).slice(0, 4).map((v: Ev) => <Anchor key={v.id} size="xs" href={fileUrl(v.id)} target="_blank" title={v.name}>{v.kind === 'page-snapshot' ? 'page snapshot' : 'log'}{v.attemptNo && x.attempts > 1 ? ` #${v.attemptNo}` : ''}</Anchor>)}
                        </Group>
                        {[...x.evidence.screenshots, ...x.evidence.videos, ...x.evidence.traces].some((v: Ev) => v.deletedAt) && <Text size="xs" c="dimmed">some files removed by retention</Text>}
                      </Stack>
                    </Table.Td>
                    <Table.Td>
                      <Stack gap={4} align="flex-start">
                        <ExcludedBadge e={x.excluded} />
                        <ExclusionControl resultId={x.resultId} excluded={x.excluded} />
                        {x.exclusionHistory?.length > 0 && <ExclusionTrail list={x.exclusionHistory} />}
                      </Stack>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      </Section>

      <Section title="Test identity" right={<MergeControl testId={t.id} />}>
        <Text size="sm">Results are matched to this test by a persistent automation id, the AQA test case id, the Playwright test id and finally file + title, so renaming or moving a test keeps its history when it carries an id.</Text>
        <Group gap={6} mt="xs">
          {t.aliases.map((a: any) => <Badge key={`${a.kind}:${a.value}`} variant="outline" color="gray" tt="none">{a.kind}: {a.value.length > 60 ? `${a.value.slice(0, 60)}…` : a.value}</Badge>)}
        </Group>
        {t.mergedIdentities.length > 0 && (
          <Stack gap={2} mt="sm">
            <Text size="sm" fw={600}>Merged identities</Text>
            {t.mergedIdentities.map((m: any) => <Text key={m.id} size="xs">#{m.id} “{m.title}” ({m.file ?? 'no file'}) — merged by {m.mergedBy} on {fmtDate(m.mergedAt)}: {m.mergeReason}</Text>)}
          </Stack>
        )}
      </Section>
    </Stack>
  );
}

function ExclusionTrail({ list }: { list: any[] }) {
  return (
    <Tooltip
      multiline
      w={360}
      label={list.map((e) => `Excluded by ${e.excludedBy} (${fmtDate(e.excludedAt)}): ${e.reason}${e.revokedAt ? ` — restored by ${e.revokedBy} (${fmtDate(e.revokedAt)}): ${e.revokeReason}` : ''}`).join('\n')}
    >
      <Text size="xs" c="dimmed" td="underline" style={{ cursor: 'help' }}>{list.length} exclusion change(s)</Text>
    </Tooltip>
  );
}

/** Side-by-side comparison of two executions of this test. */
function CompareView({ a, b, onClose }: { a: number; b: number; onClose: () => void }) {
  const qa = useQuery<any>({ queryKey: ['result', String(a)], queryFn: () => get(`/api/results/${a}`) });
  const qb = useQuery<any>({ queryKey: ['result', String(b)], queryFn: () => get(`/api/results/${b}`) });
  const [left, right] = [qa.data, qb.data].sort((x, y) => (x?.record?.executedAt ?? '') < (y?.record?.executedAt ?? '') ? -1 : 1);
  const col = (d: any) => {
    if (!d) return <Text size="sm" c="dimmed">Loading…</Text>;
    const last = d.attempts[d.attempts.length - 1];
    const failed = [...d.attempts].reverse().find((x: any) => x.status === 'Failed') ?? last;
    const shot = failed?.attachments.find((x: any) => x.kind === 'screenshot' && x.available);
    const video = failed?.attachments.find((x: any) => x.kind === 'video' && x.available);
    return (
      <Stack gap="xs">
        <Group gap={6}><ExecBadge status={d.record.outcome} /><Anchor component={Link} to={`/runs/${d.record.executionId}`}>{d.record.runId}</Anchor><Anchor component={Link} to={`/results/${d.record.resultId}`} size="xs">record #{d.record.resultId}</Anchor></Group>
        <Text size="xs">{fmtDate(d.record.executedAt)} · executed by {d.record.executedBy ?? '—'} · {d.record.executionType} · {secs(d.record.durationMs)} · {d.attempts.length} attempt(s)</Text>
        <ExcludedBadge e={d.record.excluded} />
        <div>
          <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Failure reason</Text>
          <ScrollArea.Autosize mah={140}><Text size="xs" style={{ whiteSpace: 'pre-wrap' }} c={failed?.errorMessage ? 'red' : 'dimmed'}>{failed?.errorMessage ?? 'none'}</Text></ScrollArea.Autosize>
        </div>
        <div>
          <Text size="xs" c="dimmed" tt="uppercase" fw={600}>AI analysis</Text>
          {d.analysis ? <><CategoryBadge category={d.analysis.category} /><Text size="xs" mt={4}>{d.analysis.rootCause}</Text></> : <Text size="xs" c="dimmed">none</Text>}
        </div>
        {shot && <a href={fileUrl(shot.id)} target="_blank" rel="noreferrer"><img src={fileUrl(shot.id)} alt={shot.name} style={{ width: '100%', maxHeight: 260, objectFit: 'contain', objectPosition: 'top', border: '1px solid var(--mantine-color-gray-3)', borderRadius: 4 }} /></a>}
        {video && <video controls preload="metadata" src={fileUrl(video.id)} style={{ width: '100%', background: '#000', borderRadius: 4 }} />}
      </Stack>
    );
  };
  return (
    <Section title="Compare executions" right={<Button size="xs" variant="subtle" onClick={onClose}>Close comparison</Button>}>
      <SimpleGrid cols={2}>
        <Paper withBorder p="sm">{col(left)}</Paper>
        <Paper withBorder p="sm">{col(right)}</Paper>
      </SimpleGrid>
    </Section>
  );
}

/** Merge this test into another identity (a renamed test that could not be matched). QA leads only. */
function MergeControl({ testId }: { testId: number }) {
  const perms = usePermissions();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [into, setInto] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const tests = useQuery<any[]>({ queryKey: ['history-tests'], queryFn: () => get('/api/history/tests'), enabled: open });
  if (!perms.data?.canManage) return null;
  const submit = async () => {
    setBusy(true);
    try {
      await post(`/api/history/tests/${testId}/merge`, { confirm: true, intoId: Number(into), reason });
      notifyOk('Identities merged; this history now continues under the selected test.');
      setOpen(false);
      qc.invalidateQueries();
      window.location.assign(`/tests/${into}`);
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="xs" variant="light" leftSection={<IconGitMerge size={14} />} onClick={() => setOpen(true)}>Merge into earlier identity…</Button>
      <Modal opened={open} onClose={() => setOpen(false)} title="Merge test identity" size="lg">
        <Stack>
          <Text size="sm">Use this when a test was renamed or moved without a persistent id, so its new results started a new history. Execution records are not changed; the two histories are shown as one.</Text>
          <Select
            label="Merge into"
            searchable
            data={(tests.data ?? []).filter((x) => x.id !== testId).map((x) => ({ value: String(x.id), label: `#${x.id} ${x.testCaseId ? `AQA-${x.testCaseId} ` : ''}${x.title}` }))}
            value={into}
            onChange={setInto}
          />
          <Textarea label="Reason (required, audited)" minRows={2} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setOpen(false)}>Cancel</Button>
            <Button loading={busy} disabled={!into || reason.trim().length < 10} onClick={submit}>Merge</Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
