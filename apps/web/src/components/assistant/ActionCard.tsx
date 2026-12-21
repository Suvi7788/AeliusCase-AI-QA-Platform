import { ActionIcon, Alert, Anchor, Badge, Button, Code, Collapse, Group, NumberInput, Paper, Select, SimpleGrid, Stack, Table, Text, TextInput, Textarea } from '@mantine/core';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { IconArrowDown, IconArrowUp, IconCheck, IconChevronDown, IconChevronRight, IconExternalLink, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import { AUTOMATION_FEASIBILITY, CASE_TYPES, TEST_TYPES } from '@aqa/shared';
import { fmtDate } from '../common';
import { useBugFields } from '../BugFromResult';

export type ChatAction = {
  id: number;
  messageId: number;
  tool: string;
  kind: 'read' | 'write';
  input: any;
  reason: string | null;
  status: 'running' | 'completed' | 'failed' | 'proposed' | 'rejected';
  summary: string | null;
  output: any;
  error: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  confirmText: string | null;
};

const TOOL_LABEL: Record<string, string> = {
  create_test_case: 'Create test case',
  edit_test_case: 'Edit test case',
  approve_test_case: 'Approve test case',
  publish_test_cases: 'Publish test cases to Azure DevOps',
  generate_automation: 'Generate Playwright automation',
  promote_script: 'Promote script to the regression pack',
  accept_script_fix: 'Accept script fix',
  draft_bug_from_result: 'Draft bug from a failed result',
  draft_bug: 'Draft bug',
  report_bug: 'Report bug to Azure DevOps',
  run_tests: 'Run tests on UAT',
};
const label = (tool: string) => TOOL_LABEL[tool] ?? tool.replace(/_/g, ' ');

/** Reads Claude did while answering: one compact, expandable line each. */
export function ReadActions({ actions }: { actions: ChatAction[] }) {
  const [open, setOpen] = useState(false);
  if (!actions.length) return null;
  const failed = actions.filter((a) => a.status === 'failed').length;
  return (
    <Paper withBorder p={6} radius="sm" bg="var(--mantine-color-gray-0)">
      <Group gap={4} style={{ cursor: 'pointer' }} onClick={() => setOpen((o) => !o)}>
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        <Text size="xs" c="dimmed">
          Read {actions.length} record set(s) from the platform{failed ? `, ${failed} failed` : ''}
        </Text>
      </Group>
      <Collapse expanded={open}>
        <Stack gap={4} mt={4}>
          {actions.map((a) => (
            <div key={a.id}>
              <Text size="xs">
                {a.status === 'completed' ? <IconCheck size={12} color="var(--mantine-color-teal-6)" /> : a.status === 'running' ? '…' : <IconX size={12} color="var(--mantine-color-red-6)" />} <b>{a.tool}</b> {a.input ? <Code>{JSON.stringify(a.input).slice(0, 120)}</Code> : null} — {a.status === 'failed' ? <Text span c="red" size="xs">{a.error}</Text> : a.summary}
              </Text>
              {a.tool === 'get_execution_result' && a.status === 'completed' && <InvestigationCard d={a.output} />}
            </div>
          ))}
        </Stack>
      </Collapse>
      {!open && actions.filter((a) => a.tool === 'get_execution_result' && a.status === 'completed').map((a) => <InvestigationCard key={a.id} d={a.output} />)}
    </Paper>
  );
}

/** The record an investigation was based on: run, test, classification, evidence reviewed, recommended action. */
function InvestigationCard({ d }: { d: any }) {
  if (!d) return null;
  const a = d.aiAnalysis;
  return (
    <Paper withBorder p="xs" mt={6} radius="sm">
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing={6}>
        <Field label="Execution"><Anchor component={Link} to={`/results/${d.resultId}`} size="sm">{d.run} · result #{d.resultId}</Anchor></Field>
        <Field label="Test case">{d.testCase ?? '—'}</Field>
        <Field label="Status"><Badge size="sm" color={d.status === 'Failed' ? 'red' : d.status === 'Passed' ? 'teal' : 'gray'}>{d.status}</Badge></Field>
        <Field label="Classification">{a ? `${a.classification}${a.inconclusive ? ' (inconclusive)' : ''} · ${Math.round(a.confidence * 100)}%` : 'Not analysed'}</Field>
      </SimpleGrid>
      <Text size="xs" mt={6}>
        <b>Evidence reviewed:</b> error and stack trace{d.attempts?.length > 1 ? ` of ${d.attempts.length} attempts` : ''}
        {d.evidence?.length ? ', ' : ''}
        {(d.evidence ?? []).slice(0, 8).map((e: any, i: number) => (
          <span key={i}>
            {i ? ', ' : ''}
            <Anchor href={e.url} target="_blank" size="xs">{e.kind} ({e.file}{e.attempt ? `, attempt ${e.attempt}` : ''})</Anchor>
          </span>
        ))}
        {a ? ', existing AI failure analysis' : ''}.
      </Text>
      {a?.recommendedAction && <Text size="xs" mt={4}><b>Recommended action (AI analysis #{a.analysisId}):</b> {a.recommendedAction}</Text>}
    </Paper>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <Text size="10px" c="dimmed" fw={600} tt="uppercase">{label}</Text>
      <Text size="sm" component="div">{children}</Text>
    </div>
  );
}

/**
 * A write action Claude proposed. While proposed: a review panel (editable for test cases and bugs, JSON for the rest)
 * with Confirm / Reject. Afterwards: the real outcome from the server, never Claude's description of it.
 */
export function WriteActionCard({ a, onConfirm, onReject, busy }: { a: ChatAction; onConfirm: (input: unknown) => void; onReject: (reason?: string) => void; busy: boolean }) {
  const [input, setInput] = useState<any>(a.input);
  const [json, setJson] = useState(JSON.stringify(a.input, null, 2));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [showJson, setShowJson] = useState(false);
  const color = { proposed: 'yellow', running: 'blue', completed: 'teal', failed: 'red', rejected: 'gray' }[a.status];
  const statusText = { proposed: 'Waiting for your review', running: 'Running…', completed: 'Done', failed: 'Failed', rejected: 'Rejected' }[a.status];

  const confirm = () => {
    if (showJson) {
      try {
        onConfirm(JSON.parse(json));
      } catch (e) {
        setJsonError((e as Error).message);
      }
      return;
    }
    onConfirm(input);
  };

  return (
    <Paper withBorder p="sm" radius="md" style={{ borderLeft: `4px solid var(--mantine-color-${color}-6)` }}>
      <Group justify="space-between" mb={6} wrap="nowrap">
        <Group gap={6}>
          <Text fw={600} size="sm">{label(a.tool)}</Text>
          <Badge size="sm" color={color} variant="light">{statusText}</Badge>
        </Group>
        <Text size="xs" c="dimmed">{a.decidedBy ? `${a.status === 'rejected' ? 'Rejected' : 'Confirmed'} by ${a.decidedBy} · ${fmtDate(a.decidedAt)}` : `Proposal #${a.id}`}</Text>
      </Group>
      {a.reason && a.status === 'proposed' && <Text size="xs" c="dimmed" mb={6}>Why: {a.reason}</Text>}

      {a.status === 'proposed' && (
        <Stack gap="xs">
          {a.confirmText && <Alert color="yellow" p={8}><Text size="sm">{a.confirmText}</Text></Alert>}
          {!showJson && a.tool === 'create_test_case' && <TestCaseEditor value={input} onChange={setInput} />}
          {!showJson && a.tool === 'draft_bug' && <BugEditor value={input} onChange={setInput} />}
          {!showJson && a.tool === 'edit_test_case' && <TestCaseChangesEditor value={input} onChange={setInput} />}
          {!showJson && !['create_test_case', 'draft_bug', 'edit_test_case'].includes(a.tool) && <InputSummary input={input} />}
          {showJson && (
            <Textarea label="Action input (JSON)" description="Edited input is validated again on the server before anything runs." autosize minRows={4} maxRows={18} value={json} onChange={(e) => { setJson(e.currentTarget.value); setJsonError(null); }} error={jsonError} styles={{ input: { fontFamily: 'monospace', fontSize: 12 } }} />
          )}
          <Group justify="space-between">
            <Button size="compact-xs" variant="subtle" onClick={() => { if (!showJson) setJson(JSON.stringify(input, null, 2)); setShowJson((s) => !s); }}>{showJson ? 'Back to form' : 'Edit as JSON'}</Button>
            <Group gap="xs">
              <Button size="xs" variant="default" color="gray" disabled={busy} onClick={() => onReject(window.prompt('Reason for rejecting (optional)') ?? undefined)}>Reject</Button>
              <Button size="xs" color="teal" loading={busy} onClick={confirm}>Confirm</Button>
            </Group>
          </Group>
        </Stack>
      )}
      {a.status === 'running' && <Text size="sm" c="dimmed">Running {label(a.tool).toLowerCase()}…</Text>}
      {a.status === 'failed' && <Alert color="red" p={8}><Text size="sm">{a.error}</Text></Alert>}
      {a.status === 'rejected' && <Text size="sm" c="dimmed">Not run{a.error ? `: ${a.error}` : ''}.</Text>}
      {a.status === 'completed' && <ResultCard a={a} />}
    </Paper>
  );
}

function InputSummary({ input }: { input: any }) {
  const rows = Object.entries(input ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return (
    <Table withRowBorders={false} verticalSpacing={2}>
      <Table.Tbody>
        {rows.map(([k, v]) => (
          <Table.Tr key={k}>
            <Table.Td w={160}><Text size="xs" c="dimmed">{k}</Text></Table.Td>
            <Table.Td><Text size="sm">{Array.isArray(v) ? v.map((x) => (typeof x === 'number' && /testCaseIds/.test(k) ? `AQA-${x}` : typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}</Text></Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function lines(v: string[] | undefined) {
  return (v ?? []).join('\n');
}
const toLines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function StepsEditor({ steps, onChange }: { steps: { action: string; expected: string }[]; onChange: (s: { action: string; expected: string }[]) => void }) {
  const set = (i: number, k: 'action' | 'expected', v: string) => onChange(steps.map((s, j) => (j === i ? { ...s, [k]: v } : s)));
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= steps.length) return;
    const c = [...steps];
    [c[i], c[j]] = [c[j]!, c[i]!];
    onChange(c);
  };
  return (
    <div>
      <Group justify="space-between" mb={4}>
        <Text size="sm" fw={500}>Steps <Text span size="xs" c="dimmed">(one action each, with its expected result)</Text></Text>
        <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} onClick={() => onChange([...steps, { action: '', expected: '' }])}>Add step</Button>
      </Group>
      <Stack gap={6}>
        {steps.map((s, i) => (
          <Group key={i} gap={6} wrap="nowrap" align="flex-start">
            <Badge mt={8} size="sm" circle variant="light">{i + 1}</Badge>
            <Textarea style={{ flex: 1 }} autosize minRows={1} placeholder="Action" value={s.action} onChange={(e) => set(i, 'action', e.currentTarget.value)} />
            <Textarea style={{ flex: 1 }} autosize minRows={1} placeholder="Expected result" value={s.expected} onChange={(e) => set(i, 'expected', e.currentTarget.value)} />
            <Group gap={0} wrap="nowrap" mt={4}>
              <ActionIcon variant="subtle" color="gray" disabled={i === 0} aria-label={`Move step ${i + 1} up`} onClick={() => move(i, -1)}><IconArrowUp size={14} /></ActionIcon>
              <ActionIcon variant="subtle" color="gray" disabled={i === steps.length - 1} aria-label={`Move step ${i + 1} down`} onClick={() => move(i, 1)}><IconArrowDown size={14} /></ActionIcon>
              <ActionIcon variant="subtle" color="gray" aria-label={`Remove step ${i + 1}`} onClick={() => onChange(steps.filter((_, j) => j !== i))}><IconTrash size={14} /></ActionIcon>
            </Group>
          </Group>
        ))}
      </Stack>
    </div>
  );
}

function TestCaseEditor({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const tc = value.testCase ?? {};
  const set = (k: string, v: unknown) => onChange({ ...value, testCase: { ...tc, [k]: v } });
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">User story: US{value.storyId}</Text>
      <TextInput label="Title" value={tc.title ?? ''} onChange={(e) => set('title', e.currentTarget.value)} />
      <Textarea label="Description" autosize minRows={1} value={tc.description ?? ''} onChange={(e) => set('description', e.currentTarget.value)} />
      <Textarea label="Preconditions (one per line)" autosize minRows={1} value={lines(tc.preconditions)} onChange={(e) => set('preconditions', toLines(e.currentTarget.value))} />
      <StepsEditor steps={tc.steps ?? []} onChange={(s) => set('steps', s)} />
      <SimpleGrid cols={{ base: 2, sm: 5 }} spacing="xs">
        <Select label="Type" data={[...TEST_TYPES]} value={tc.testType ?? 'Positive'} onChange={(v) => v && set('testType', v)} allowDeselect={false} />
        <NumberInput label="Priority" min={1} max={4} value={tc.priority ?? 2} onChange={(v) => set('priority', Number(v) || 2)} />
        <TextInput label="Module" value={tc.module ?? ''} onChange={(e) => set('module', e.currentTarget.value)} />
        <Select label="Case type" data={[...CASE_TYPES]} value={tc.caseType ?? 'All'} onChange={(v) => v && set('caseType', v)} allowDeselect={false} />
        <Select label="Automation" data={[...AUTOMATION_FEASIBILITY]} value={tc.automationFeasibility ?? 'Medium'} onChange={(v) => v && set('automationFeasibility', v)} allowDeselect={false} />
      </SimpleGrid>
      <Text size="xs" c="dimmed">It is saved as a draft: approve it in Test Case Management (or ask me to) after review.</Text>
    </Stack>
  );
}

/** The changes Claude proposes for an existing test case: only the fields it changes, steps with the step editor. */
function TestCaseChangesEditor({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const ch = value.changes ?? {};
  const set = (k: string, v: unknown) => onChange({ ...value, changes: { ...ch, [k]: v } });
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">Changes to AQA-{value.testCaseId} (only these fields change; the full step list is replaced when steps are shown).</Text>
      {'title' in ch && <TextInput label="Title" value={ch.title ?? ''} onChange={(e) => set('title', e.currentTarget.value)} />}
      {'description' in ch && <Textarea label="Description" autosize minRows={1} value={ch.description ?? ''} onChange={(e) => set('description', e.currentTarget.value)} />}
      {'preconditions' in ch && <Textarea label="Preconditions (one per line)" autosize minRows={1} value={lines(ch.preconditions)} onChange={(e) => set('preconditions', toLines(e.currentTarget.value))} />}
      {'steps' in ch && <StepsEditor steps={ch.steps ?? []} onChange={(st) => set('steps', st)} />}
      {Object.keys(ch).filter((k) => !['title', 'description', 'preconditions', 'steps'].includes(k)).length > 0 && (
        <InputSummary input={Object.fromEntries(Object.entries(ch).filter(([k]) => !['title', 'description', 'preconditions', 'steps'].includes(k)))} />
      )}
    </Stack>
  );
}

function BugEditor({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const fields = useBugFields();
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <Stack gap="xs">
      <TextInput label="Title" value={value.title ?? ''} onChange={(e) => set('title', e.currentTarget.value)} />
      <Textarea label="Description" autosize minRows={1} value={value.description ?? ''} onChange={(e) => set('description', e.currentTarget.value)} />
      <Textarea label="Preconditions (one per line)" autosize minRows={1} value={lines(value.preconditions)} onChange={(e) => set('preconditions', toLines(e.currentTarget.value))} />
      <Textarea label="Steps to reproduce (one simple action per line)" autosize minRows={3} value={lines(value.reproSteps)} onChange={(e) => set('reproSteps', toLines(e.currentTarget.value))} />
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
        <Textarea label="Expected result" autosize minRows={2} value={value.expectedResult ?? ''} onChange={(e) => set('expectedResult', e.currentTarget.value)} />
        <Textarea label="Actual result" autosize minRows={2} value={value.actualResult ?? ''} onChange={(e) => set('actualResult', e.currentTarget.value)} styles={{ input: { borderColor: 'var(--mantine-color-red-4)' } }} />
      </SimpleGrid>
      <Group grow>
        <Select label="Severity" data={fields.data?.severity ?? [value.severity ?? '3 - Moderate']} value={value.severity ?? null} onChange={(v) => v && set('severity', v)} allowDeselect={false} />
        <Select label="Priority" data={fields.data?.priority ?? ['1', '2', '3', '4']} value={String(value.priority ?? 2)} onChange={(v) => v && set('priority', Number(v))} allowDeselect={false} />
      </Group>
      <Text size="xs" c="dimmed">Saved as a draft only. Reporting it to Azure DevOps is a separate, confirmed step.</Text>
    </Stack>
  );
}

/** The actual outcome returned by the platform. */
function ResultCard({ a }: { a: ChatAction }) {
  const d = a.output ?? {};
  const rows: [string, React.ReactNode][] = [];
  switch (a.tool) {
    case 'create_test_case':
      rows.push(['Test case', <Anchor component={Link} to={d.link ?? '/test-cases'} key="l">{d.ref} · {d.title}</Anchor>], ['Created', 'Yes'], ['Review status', <Badge key="s" size="sm" color="yellow">{d.reviewStatus}</Badge>], ['Approval', d.approvalRequired ? 'Still required (Test Case Management)' : 'Not required'], ['Azure DevOps', d.azureDevOps], ['Duplicate check', d.duplicate ? `${d.duplicate.status}${d.duplicate.matchedRef ? ` (closest: ${d.duplicate.matchedRef})` : ''}` : '—']);
      break;
    case 'generate_automation':
      rows.push(['Script', <Anchor component={Link} to={d.link ?? '/automation'} key="l">version {d.version} · {d.file}</Anchor>], ['Test cases', (d.testCases ?? []).join(', ')], ['Validation', <Badge key="v" size="sm" color={d.validation?.ok ? 'teal' : 'red'}>{d.status}</Badge>], ['Issues', (d.validation?.issues ?? []).map((x: any) => `${x.level}: ${x.message}`).join('; ') || 'none'], ['Accepted fixes applied', (d.appliedFixes ?? []).map((f: any) => `AQA-${f.testCaseId}`).join(', ') || 'none'], ['Promotion', 'Requires your review and approval (Automation Management)']);
      break;
    case 'promote_script':
      rows.push(['Script', `#${d.scriptId} · ${d.file}`], ['Status', d.status], ['Playwright', d.listNote ?? '—']);
      break;
    case 'draft_bug':
    case 'draft_bug_from_result':
      rows.push(['Bug draft', `#${d.bugId} · ${d.title}`], ['Status', d.status], ['Severity · priority', `${d.severity} · ${d.priority}`], ['Azure DevOps', d.azureDevOps]);
      if (d.link) rows.push(['Result', <Anchor component={Link} to={d.link} key="r">Open the failed result</Anchor>]);
      break;
    case 'report_bug':
      rows.push(['Azure DevOps bug', d.url ? <Anchor href={d.url} target="_blank" key="u">{d.azureBug} <IconExternalLink size={12} /></Anchor> : d.azureBug], ['Title', d.title], ['Status', d.reused ? 'An open bug with this title already existed: linked to it' : 'Published'], ['Parent story', d.parentStory ?? '—'], ['Attachments', d.attachments]);
      break;
    case 'run_tests':
      rows.push(['Test run', <Anchor component={Link} to={d.link ?? '/executions'} key="l">{d.run}</Anchor>], ['State', d.state], ['Environment', String(d.environment).toUpperCase()], ['Tests', (d.testCases ?? []).join(', ')]);
      break;
    default:
      rows.push(['Result', a.summary ?? 'Done']);
  }
  return (
    <Table withRowBorders={false} verticalSpacing={2}>
      <Table.Tbody>
        {rows.map(([k, v]) => (
          <Table.Tr key={k}>
            <Table.Td w={180}><Text size="xs" c="dimmed">{k}</Text></Table.Td>
            <Table.Td><Text size="sm" component="div">{v}</Text></Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
