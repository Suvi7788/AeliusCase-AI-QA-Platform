import { Alert, Anchor, Badge, Button, Checkbox, Group, SegmentedControl, Stack, Table, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ScriptDto } from '@aqa/shared';
import { get, post, notifyError, notifyOk } from '../api';
import { fmtDate } from '../components/common';
import { StorySelect } from '../components/StorySelect';
import { STAGE_COLOR, STAGE_LABEL, TODO_STAGES, type AcceptedFix, type FixStage } from '../components/fixes';

/** What each stage means, shown under the badge. */
function stageDetail(x: AcceptedFix): string {
  switch (x.stage) {
    case 'waiting':
      return `Not in any script yet. Regenerating script #${x.targetScriptId ?? '?'} applies it.`;
    case 'in_review':
      return `In new version #${x.reviewScriptId} (${x.reviewScriptStatus?.replace('_', ' ')}). Review the code, then promote.`;
    case 'live':
      return `Live since script #${x.liveScriptId} was promoted (${fmtDate(x.liveSince)}). Not rerun since.`;
    case 'verified':
      return `Passed in ${x.check?.runId} after script #${x.liveScriptId} went live.`;
    case 'still_failing':
      return `Failed again in ${x.check?.runId} after script #${x.liveScriptId} went live.`;
    case 'resolved':
      return 'The test has passed since this failure; the fix is not needed.';
    case 'superseded':
      return 'The test failed again later; regeneration skips this older fix.';
  }
}

type Filter = 'todo' | 'verified' | 'all';

/**
 * Every fix accepted in AI Analysis as its own item, tracked from acceptance to a confirming rerun:
 * 1 Regenerate (fix waiting) → 2 Review & promote (fix in a new version) → 3 Rerun (fix live) → Verified / Still failing.
 * Each row carries its next action. Nothing runs or changes without the confirmation shown for that action.
 */
export function ScriptFixesPanel({ scripts, fixes, onOpenScript, onChanged, highlight }: { scripts: ScriptDto[]; fixes: AcceptedFix[]; onOpenScript: (s: ScriptDto) => void; onChanged: () => void; highlight: number | null }) {
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => get('/api/config') });
  const [storyId, setStoryId] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>('todo');
  const [picked, setPicked] = useState<number[]>([]);
  const [headed, setHeaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!highlight) return;
    const x = fixes.find((f) => f.analysisId === highlight);
    if (x && !TODO_STAGES.includes(x.stage)) setFilter('all');
    const t = setTimeout(() => document.getElementById(`fix-${highlight}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
    return () => clearTimeout(t);
  }, [highlight, fixes.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const inStory = fixes.filter((x) => !storyId || x.storyId === storyId);
  const count = (f: Filter) => inStory.filter((x) => (f === 'todo' ? TODO_STAGES.includes(x.stage) : f === 'verified' ? x.stage === 'verified' : true)).length;
  const rows = inStory.filter((x) => (filter === 'todo' ? TODO_STAGES.includes(x.stage) : filter === 'verified' ? x.stage === 'verified' : true));
  const rerunnable = (x: AcceptedFix) => x.stage === 'live' || x.stage === 'still_failing' || x.stage === 'verified';
  const selected = rows.filter((x) => picked.includes(x.analysisId) && rerunnable(x));
  const scriptById = (id: number | null) => scripts.find((s) => s.id === id) ?? null;
  const env = (cfg.data?.regression?.allowedEnvs as string[] | undefined)?.includes('uat') ? 'uat' : (cfg.data?.regression?.allowedEnvs?.[0] as string | undefined);

  const regenerate = async (scriptId: number) => {
    const script = scriptById(scriptId);
    if (!script) return notifyError(new Error(`Script #${scriptId} not found`));
    const going = fixes.filter((x) => x.stage === 'waiting' && x.targetScriptId === scriptId);
    const ok = window.confirm(
      `Regenerate script #${scriptId} (US${script.storyId}) with UAT feedback?\n\n` +
        `${going.length} accepted fix(es) go into the new version: ${going.map((x) => `AQA-${x.testCaseId}`).join(', ')}.\n` +
        'The new version is staged for your review. The regression pack does not change until you promote it.',
    );
    if (!ok) return;
    setBusy(`regen-${scriptId}`);
    try {
      const r = await post('/api/automation/generate', { testCaseIds: script.testCaseIds, useExecutionFeedback: true });
      notifyOk(`New version #${r.id} (${r.status}) with ${r.appliedFixes?.length ?? 0} accepted fix(es). Next: review it and click Approve & promote to framework.`);
      onChanged();
      onOpenScript(r);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const rerun = async (items: AcceptedFix[]) => {
    if (!env) return notifyError(new Error('No test environment is configured.'));
    const byStory = new Map<number, number[]>();
    for (const x of items) if (x.storyId) byStory.set(x.storyId, [...new Set([...(byStory.get(x.storyId) ?? []), x.testCaseId])]);
    const tests = [...byStory.values()].flat();
    const ok = window.confirm(`Request and approve a ${env.toUpperCase()} run of ${tests.length} test(s): ${tests.map((t) => `AQA-${t}`).join(', ')}?\n\nIt runs ${headed ? 'with the browser visible' : 'headless'}, after any run already in progress. Results update this list.`);
    if (!ok) return;
    setBusy('rerun');
    try {
      const created: string[] = [];
      for (const [sid, ids] of byStory) {
        const e = await post('/api/executions', { storyId: sid, environment: env, scope: 'story', testCaseIds: ids, headed, executionType: 'Retest', name: `Verify accepted script fix(es): ${ids.map((t) => `AQA-${t}`).join(', ')}` });
        await post(`/api/executions/${e.id}/approve`, { confirm: true });
        created.push(e.runId ?? `#${e.id}`);
      }
      notifyOk(`${created.join(', ')} approved and queued. Follow it in Run Tests; this list updates when it finishes.`);
      setPicked([]);
      onChanged();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  };

  const action = (x: AcceptedFix) => {
    switch (x.stage) {
      case 'waiting':
        return x.targetScriptId ? (
          <Button size="xs" color="orange" loading={busy === `regen-${x.targetScriptId}`} disabled={Boolean(busy)} onClick={() => regenerate(x.targetScriptId!)}>
            Regenerate script #{x.targetScriptId}
          </Button>
        ) : (
          <Text size="xs" c="red">No current script covers AQA-{x.testCaseId}</Text>
        );
      case 'in_review':
        return (
          <Button size="xs" color="yellow" variant="light" onClick={() => { const s = scriptById(x.reviewScriptId); if (s) onOpenScript(s); }}>
            Review &amp; promote #{x.reviewScriptId}
          </Button>
        );
      case 'live':
        return <Button size="xs" color="blue" loading={busy === 'rerun'} disabled={Boolean(busy)} onClick={() => rerun([x])}>Rerun AQA-{x.testCaseId}</Button>;
      case 'verified':
        return <Anchor component={Link} to={`/results/${x.check!.resultId}`} size="sm">View passing result</Anchor>;
      case 'still_failing':
        return (
          <Group gap={6} wrap="nowrap">
            <Button size="xs" variant="light" color="red" component={Link} to={`/analysis?testCaseId=${x.testCaseId}`}>Open its analysis</Button>
            <Button size="xs" variant="subtle" loading={busy === 'rerun'} disabled={Boolean(busy)} onClick={() => rerun([x])}>Rerun</Button>
          </Group>
        );
      default:
        return <Text size="xs" c="dimmed">Nothing to do</Text>;
    }
  };

  const stageCount = (st: FixStage) => inStory.filter((x) => x.stage === st).length;
  return (
    <Stack>
      <Text size="sm" c="dimmed">
        Every fix you accept in AI Analysis (<b>Accept script fix</b>) appears here, one row per fix, and is tracked until a rerun confirms it:{' '}
        <b>1 Regenerate</b> → <b>2 Review &amp; promote</b> → <b>3 Rerun the test</b> → <b>Verified</b>. The button on each row is the next step.
      </Text>
      <Group align="flex-end" justify="space-between">
        <Group align="flex-end">
          <StorySelect label="User story" value={storyId} onChange={setStoryId} w={320} />
          <SegmentedControl
            value={filter}
            onChange={(v) => setFilter(v as Filter)}
            data={[
              { value: 'todo', label: `To do (${count('todo')})` },
              { value: 'verified', label: `Verified (${count('verified')})` },
              { value: 'all', label: `All (${count('all')})` },
            ]}
          />
        </Group>
        <Group gap="xs">
          {(['waiting', 'in_review', 'live', 'still_failing'] as FixStage[]).map((st) => (
            <Badge key={st} color={STAGE_COLOR[st]} variant={stageCount(st) ? 'filled' : 'outline'}>{STAGE_LABEL[st]}: {stageCount(st)}</Badge>
          ))}
        </Group>
      </Group>
      {selected.length > 0 && (
        <Group gap="sm">
          <Button size="xs" loading={busy === 'rerun'} disabled={Boolean(busy)} onClick={() => rerun(selected)}>Rerun selected ({selected.length})</Button>
          <Checkbox label="Show the browser (headed)" checked={headed} onChange={(e) => setHeaded(e.currentTarget.checked)} />
          <Button size="xs" variant="subtle" onClick={() => setPicked([])}>Clear</Button>
        </Group>
      )}
      {!rows.length ? (
        <Alert color={filter === 'todo' ? 'teal' : 'gray'}>
          {filter === 'todo' ? 'Nothing to do: every accepted fix is verified or no longer needed. Accept a fix in AI Analysis and it appears here.' : 'No accepted fixes match.'}
        </Alert>
      ) : (
        <Table withTableBorder verticalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={30} />
              <Table.Th w={90}>Test</Table.Th>
              <Table.Th>Accepted fix</Table.Th>
              <Table.Th w={150}>Accepted</Table.Th>
              <Table.Th w={260}>Stage</Table.Th>
              <Table.Th w={210}>Next step</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((x) => (
              <Table.Tr key={x.analysisId} id={`fix-${x.analysisId}`} bg={x.analysisId === highlight ? 'var(--mantine-color-yellow-0)' : undefined}>
                <Table.Td>
                  {rerunnable(x) && (
                    <Checkbox aria-label={`Select AQA-${x.testCaseId}`} checked={picked.includes(x.analysisId)} onChange={() => setPicked((p) => (p.includes(x.analysisId) ? p.filter((i) => i !== x.analysisId) : [...p, x.analysisId]))} />
                  )}
                </Table.Td>
                <Table.Td>
                  <Text fw={600} size="sm">AQA-{x.testCaseId}</Text>
                  <Text size="xs" c="dimmed">US{x.storyId}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" lineClamp={3}>{x.description || '(no description)'}</Text>
                  <Text size="xs" c="dimmed">
                    <Anchor component={Link} to={`/analysis?status=all&testCaseId=${x.testCaseId}`} size="xs">analysis #{x.analysisId}</Anchor> of the failure in{' '}
                    <Anchor component={Link} to={`/results/${x.resultId}`} size="xs">{x.runId}</Anchor>
                    {x.appliedInScriptIds.length > 0 && ` · in script #${[...x.appliedInScriptIds].sort((a, b) => a - b).join(', #')}`}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="xs">{x.acceptedBy ?? '—'}</Text>
                  <Text size="xs" c="dimmed">{fmtDate(x.acceptedAt)}</Text>
                </Table.Td>
                <Table.Td>
                  <Badge color={STAGE_COLOR[x.stage]}>{STAGE_LABEL[x.stage]}</Badge>
                  <Text size="xs" mt={4}>{stageDetail(x)}</Text>
                </Table.Td>
                <Table.Td>{action(x)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}
