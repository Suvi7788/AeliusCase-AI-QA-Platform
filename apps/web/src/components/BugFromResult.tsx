import { ActionIcon, Alert, Badge, Button, Checkbox, Group, Image, Modal, Paper, Select, SimpleGrid, Stack, Text, TextInput, Textarea, Tooltip } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { IconArrowDown, IconArrowUp, IconBug, IconExternalLink, IconPlus, IconTrash } from '@tabler/icons-react';
import { get, post, notifyError, notifyOk, withToken } from '../api';

type Evidence = { id: number; kind: string; name: string; file: string; size: number; attemptNo: number | null; selected: boolean };
type Proposal = {
  resultId: number;
  runId: string;
  environment: string;
  storyId: number | null;
  testCaseId: number | null;
  testCaseTitle: string;
  analysisId: number | null;
  analysisReviewStatus: string | null;
  failedStep: number | null;
  failedStepSource: 'page' | 'ai' | null;
  draft: { title: string; reproSteps: string[]; expectedResult: string; actualResult: string; severity: string; priority: number };
  evidence: Evidence[];
  existingBug: null | { id: number; status: string; adoBugId: number | null; adoUrl: string | null; title: string; reproSteps: string[]; expectedResult: string; actualResult: string; severity: string; priority: number };
  ado: { writeEnabled: boolean; orgUrl: string | null; project: string | null };
};

/** The Severity / Priority values the Azure DevOps project accepts for bugs (they differ by process). */
export function useBugFields() {
  return useQuery<{ severity: string[]; priority: string[]; source: string }>({ queryKey: ['bug-fields'], queryFn: () => get('/api/azure/bug-fields'), staleTime: 600_000 });
}
/** The allowed value with the same leading number ("3 - Medium" -> "3 - Moderate"), else the value itself. */
export const toAllowed = (value: string, allowed: string[] | undefined) =>
  allowed?.find((a) => a.toLowerCase() === value.toLowerCase()) ?? allowed?.find((a) => a.split(' ')[0] === value.split(' ')[0]) ?? value;

const FAIL_MARK = '<-- fails here';
const PRE = /^precondition:\s*/i;
const kb = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fileUrl = (id: number) => withToken(`/api/attachments/${id}`);

/**
 * "Confirm defect & draft bug" on a failed result: opens the bug prefilled from the test case steps (failed step marked),
 * the expected and actual results and the evidence, for QA to edit. Save draft keeps it in the platform; Approve & report
 * approves it and creates the Azure DevOps Bug as a child of the user story, with the chosen evidence attached.
 */
export function BugFromResultButton({ resultId, failedStep, adoTestCaseId }: { resultId: number; failedStep: number | null; adoTestCaseId: number | null }) {
  const key = ['result-bug', resultId, failedStep];
  const q = useQuery<Proposal>({ queryKey: key, queryFn: () => get(`/api/results/${resultId}/bug${failedStep ? `?failedStep=${failedStep}` : ''}`) });
  const [open, setOpen] = useState(false);
  const b = q.data?.existingBug;
  if (!q.data) return null;
  if (b?.status === 'published')
    return (
      <Button color="red" variant="light" leftSection={<IconBug size={16} />} rightSection={<IconExternalLink size={14} />} component="a" href={b.adoUrl ?? undefined} target="_blank" disabled={!b.adoUrl}>
        Azure DevOps bug {b.adoBugId}
      </Button>
    );
  return (
    <>
      <Button color="red" leftSection={<IconBug size={16} />} onClick={() => setOpen(true)}>
        {b ? `Bug draft #${b.id} (${b.status}): review & report` : 'Confirm defect & draft bug'}
      </Button>
      {open && <BugModal p={q.data} adoTestCaseId={adoTestCaseId} onClose={() => setOpen(false)} queryKey={key} />}
    </>
  );
}

function BugModal({ p, adoTestCaseId, onClose, queryKey }: { p: Proposal; adoTestCaseId: number | null; onClose: () => void; queryKey: unknown[] }) {
  const qc = useQueryClient();
  const src = p.existingBug ?? p.draft;
  const [title, setTitle] = useState(src.title);
  // Preconditions are not actions: they get their own list and are sent as "Precondition: …" lines.
  const [pre, setPre] = useState<string[]>(src.reproSteps.filter((x) => PRE.test(x)).map((x) => x.replace(PRE, '')));
  const [steps, setSteps] = useState<string[]>(src.reproSteps.filter((x) => !PRE.test(x)));
  const [expected, setExpected] = useState(src.expectedResult);
  const [actual, setActual] = useState(src.actualResult);
  const fields = useBugFields();
  const [severity, setSeverity] = useState<string>(src.severity);
  useEffect(() => { if (fields.data) setSeverity((v) => toAllowed(v, fields.data!.severity)); }, [fields.data]);
  const [priority, setPriority] = useState<string>(String(src.priority));
  const [comment, setComment] = useState('');
  const [picked, setPicked] = useState<number[]>(p.evidence.filter((e) => e.selected).map((e) => e.id));
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<{ adoBugId: number; url: string | null } | null>(null);
  useEffect(() => setDone(null), [p.resultId]);

  const refresh = () => ['result', 'failures', 'failure-counts', 'bugs', 'dashboard'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const body = () => ({ title: title.trim(), reproSteps: [...pre.map((x) => x.trim()).filter(Boolean).map((x) => `Precondition: ${x}`), ...steps.map((s) => s.trim()).filter(Boolean)], expectedResult: expected.trim(), actualResult: actual.trim(), severity, priority: Number(priority), comment: comment.trim() || undefined });
  const valid = title.trim().length >= 5 && steps.some((s) => s.trim()) && expected.trim() && actual.trim();
  const adoUrl = (id: number) => (p.ado.orgUrl && p.ado.project ? `${p.ado.orgUrl}/${encodeURIComponent(p.ado.project)}/_workitems/edit/${id}` : null);

  const save = async () => {
    setBusy('save');
    try {
      const r = await post(`/api/results/${p.resultId}/bug`, body());
      notifyOk(`Bug draft #${r.bug.id} saved${r.analysisConfirmed ? `; defect confirmed on AI analysis #${p.analysisId}` : ''}. Nothing was sent to Azure DevOps.`);
      refresh();
      await qc.invalidateQueries({ queryKey });
      onClose();
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(null);
    }
  };

  const report = async () => {
    const files = p.evidence.filter((e) => picked.includes(e.id));
    const ok = window.confirm(
      `Create this Bug in Azure DevOps project "${p.ado.project}"?\n\n` +
        `• Child of User Story ${p.storyId}\n` +
        `• ${adoTestCaseId ? `Tested By Azure test case ${adoTestCaseId}` : 'No Azure test case link (the test case is not published to Azure)'}\n` +
        `• ${files.length} evidence file(s) attached: ${files.map((f) => f.file).join(', ') || 'none'}\n\n` +
        'Your approval is recorded. The bug is visible to the team in Azure DevOps.',
    );
    if (!ok) return;
    setBusy('report');
    try {
      const r = await post(`/api/results/${p.resultId}/bug`, body());
      await post(`/api/bugs/${r.bug.id}/approve`);
      const pub = await post(`/api/bugs/${r.bug.id}/publish`, { confirm: true, attachmentIds: picked });
      setDone({ adoBugId: pub.adoBugId, url: adoUrl(pub.adoBugId) });
      notifyOk(pub.reused ? `An open Azure DevOps bug with this title already exists (#${pub.adoBugId}); linked to it instead of creating a duplicate.` : `Azure DevOps bug ${pub.adoBugId} created as a child of User Story ${p.storyId} with ${pub.attachments} attachment(s).`);
      refresh();
      await qc.invalidateQueries({ queryKey });
    } catch (e) {
      notifyError(e);
      refresh();
      await qc.invalidateQueries({ queryKey });
    } finally {
      setBusy(null);
    }
  };

  const failIdx = steps.findIndex((s) => s.includes(FAIL_MARK));
  const shots = p.evidence.filter((e) => e.kind === 'screenshot');
  const others = p.evidence.filter((e) => e.kind !== 'screenshot');
  const move = (i: number, by: -1 | 1) =>
    setSteps((s) => {
      const j = i + by;
      if (j < 0 || j >= s.length) return s;
      const c = [...s];
      [c[i], c[j]] = [c[j]!, c[i]!];
      return c;
    });
  const toggle = (id: number) => setPicked((x) => (x.includes(id) ? x.filter((i) => i !== id) : [...x, id]));

  return (
    <Modal opened onClose={onClose} size="xl" title={<Group gap={6}><IconBug size={18} color="var(--mantine-color-red-6)" /><Text fw={700}>Confirm defect & draft bug</Text></Group>}>
      {done ? (
        <Stack>
          <Alert color="teal" title={`Azure DevOps bug ${done.adoBugId} reported`}>
            Created as a child of User Story {p.storyId}{adoTestCaseId ? `, tested by test case ${adoTestCaseId}` : ''}, with the selected evidence attached.
          </Alert>
          <Group>
            {done.url && <Button component="a" href={done.url} target="_blank" rightSection={<IconExternalLink size={14} />}>Open in Azure DevOps</Button>}
            <Button variant="default" onClick={onClose}>Close</Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            Prefilled from AQA-{p.testCaseId} in {p.runId} ({p.environment.toUpperCase()})
            {p.failedStep ? `: step ${p.failedStep} failed (${p.failedStepSource === 'page' ? 'from the run' : 'as identified by the AI analysis'})` : ''}. Check and edit everything before reporting.
            {p.existingBug && <> This failure already has bug draft #{p.existingBug.id} ({p.existingBug.status}); you are editing it.</>}
          </Text>
          <Paper withBorder p="xs" bg="var(--mantine-color-gray-0)">
            <Text size="xs">
              <b>Azure DevOps:</b> Bug in project {p.ado.project ?? '—'} · <b>child of User Story {p.storyId}</b> · {adoTestCaseId ? `Tested By test case ${adoTestCaseId}` : 'test case not in Azure (no Tested By link)'} · tags AQA, AI-Detected, Regression
            </Text>
          </Paper>

          <TextInput label="Title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} maxLength={250} required />

          <div>
            <Group justify="space-between" mb={4}>
              <Text size="sm" fw={500}>Preconditions</Text>
              <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} onClick={() => setPre((x) => [...x, ''])}>Add precondition</Button>
            </Group>
            <Stack gap={4}>
              {pre.map((x, i) => (
                <Group key={i} gap={6} wrap="nowrap" align="flex-start">
                  <Text mt={6} size="sm" c="dimmed">•</Text>
                  <Textarea style={{ flex: 1 }} autosize minRows={1} value={x} onChange={(e) => { const v = e.currentTarget.value; setPre((p) => p.map((y, j) => (j === i ? v : y))); }} />
                  <ActionIcon mt={4} variant="subtle" color="gray" aria-label={`Remove precondition ${i + 1}`} onClick={() => setPre((p) => p.filter((_, j) => j !== i))}><IconTrash size={14} /></ActionIcon>
                </Group>
              ))}
              {!pre.length && <Text size="xs" c="dimmed">None.</Text>}
            </Stack>
          </div>

          <div>
            <Group justify="space-between" mb={4}>
              <Text size="sm" fw={500}>Steps to reproduce <Text span size="xs" c="dimmed">(one action per step; use ↑ ↓ to reorder)</Text></Text>
              <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} onClick={() => setSteps((s) => [...s, ''])}>Add step</Button>
            </Group>
            <Stack gap={6}>
              {steps.map((st, i) => {
                const red = i === failIdx;
                return (
                  <Group key={i} gap={6} wrap="nowrap" align="flex-start">
                    <Badge mt={8} size="sm" circle color={red ? 'red' : 'gray'} variant={red ? 'filled' : 'light'}>{i + 1}</Badge>
                    <Textarea
                      style={{ flex: 1 }}
                      autosize
                      minRows={1}
                      value={st}
                      onChange={(e) => { const v = e.currentTarget.value; setSteps((s) => s.map((x, j) => (j === i ? v : x))); }}
                      styles={red ? { input: { borderColor: 'var(--mantine-color-red-6)', background: 'var(--mantine-color-red-0)', color: 'var(--mantine-color-red-9)' } } : undefined}
                    />
                    <Group gap={0} wrap="nowrap" mt={4}>
                      <ActionIcon variant="subtle" color="gray" disabled={i === 0} aria-label={`Move step ${i + 1} up`} onClick={() => move(i, -1)}><IconArrowUp size={14} /></ActionIcon>
                      <ActionIcon variant="subtle" color="gray" disabled={i === steps.length - 1} aria-label={`Move step ${i + 1} down`} onClick={() => move(i, 1)}><IconArrowDown size={14} /></ActionIcon>
                      <ActionIcon variant="subtle" color="gray" aria-label={`Remove step ${i + 1}`} onClick={() => setSteps((s) => s.filter((_, j) => j !== i))}><IconTrash size={14} /></ActionIcon>
                    </Group>
                  </Group>
                );
              })}
            </Stack>
            {failIdx >= 0 && <Text size="xs" c="red" mt={4}>Step {failIdx + 1} is where the test failed (marked “{FAIL_MARK}”).</Text>}
          </div>

          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <Textarea label="Expected result" autosize minRows={3} maxRows={10} value={expected} onChange={(e) => setExpected(e.currentTarget.value)} required />
            <Textarea
              label="Actual result"
              autosize
              minRows={3}
              maxRows={10}
              value={actual}
              onChange={(e) => setActual(e.currentTarget.value)}
              required
              styles={{ input: { borderColor: 'var(--mantine-color-red-4)' } }}
            />
          </SimpleGrid>

          <Group grow>
            <Select label="Severity" description={fields.data?.source === 'azure-devops' ? 'Values of your Azure DevOps project' : undefined} data={fields.data?.severity ?? [severity]} value={severity} onChange={(v) => v && setSeverity(v)} allowDeselect={false} />
            <Select label="Priority" description={fields.data?.source === 'azure-devops' ? ' ' : undefined} data={fields.data?.priority ?? ['1', '2', '3', '4']} value={priority} onChange={(v) => v && setPriority(v)} allowDeselect={false} />
          </Group>

          <div>
            <Text size="sm" fw={500} mb={4}>Proof (evidence attached to the bug): {picked.length} selected</Text>
            {shots.length > 0 && (
              <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs" mb="xs">
                {shots.map((e) => (
                  <Paper key={e.id} withBorder p={4} style={{ outline: picked.includes(e.id) ? '2px solid var(--mantine-color-blue-5)' : undefined, cursor: 'pointer' }} onClick={() => toggle(e.id)}>
                    <Image src={fileUrl(e.id)} alt={e.name} h={90} fit="contain" />
                    <Checkbox mt={4} size="xs" checked={picked.includes(e.id)} onChange={() => toggle(e.id)} onClick={(ev) => ev.stopPropagation()} label={`${e.file}${e.attemptNo ? ` · attempt ${e.attemptNo}` : ''}`} />
                  </Paper>
                ))}
              </SimpleGrid>
            )}
            <Stack gap={4}>
              {others.map((e) => (
                <Checkbox key={e.id} size="xs" checked={picked.includes(e.id)} onChange={() => toggle(e.id)} label={`${e.kind === 'video' ? 'Recording' : e.kind === 'trace' ? 'Playwright trace' : e.kind}: ${e.file}${e.attemptNo ? ` · attempt ${e.attemptNo}` : ''} · ${kb(e.size)}`} />
              ))}
            </Stack>
            {!p.evidence.length && <Text size="xs" c="dimmed">No evidence files are available for this result.</Text>}
          </div>

          <Textarea label="Verification note (optional)" description="How you confirmed it is a real defect, e.g. reproduced by hand in UAT. Saved with the decision." autosize minRows={1} value={comment} onChange={(e) => setComment(e.currentTarget.value)} />

          {!p.ado.writeEnabled && <Alert color="yellow">Azure DevOps writes are disabled (AZURE_DEVOPS_WRITE_ENABLED), so the bug can be saved as a draft but not reported.</Alert>}

          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>Cancel</Button>
            <Button variant="light" loading={busy === 'save'} disabled={!valid || Boolean(busy)} onClick={save}>Save draft</Button>
            <Tooltip label="Approves this content and creates the Bug in Azure DevOps" disabled={!p.ado.writeEnabled}>
              <Button color="red" loading={busy === 'report'} disabled={!valid || Boolean(busy) || !p.ado.writeEnabled} onClick={report}>
                Approve &amp; report to Azure DevOps
              </Button>
            </Tooltip>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

