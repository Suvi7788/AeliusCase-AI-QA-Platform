import { Anchor, Badge, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { get } from '../api';

/** One accepted script fix ("Accept script fix" in AI Analysis), tracked to verification. Mirrors AutomationService.acceptedFixStatus. */
export type FixStage = 'waiting' | 'in_review' | 'live' | 'verified' | 'still_failing' | 'resolved' | 'superseded';
export type AcceptedFix = {
  analysisId: number;
  testCaseId: number;
  storyId: number | null;
  runId: string;
  resultId: number;
  description: string;
  acceptedBy: string | null;
  acceptedAt: string | null;
  stage: FixStage;
  appliedInScriptIds: number[];
  reviewScriptId: number | null;
  reviewScriptStatus: string | null;
  liveScriptId: number | null;
  liveSince: string | null;
  check: { runId: string; executionId: number; resultId: number; status: string } | null;
  targetScriptId: number | null;
  targetScriptStatus: string | null;
};

export const STAGE_COLOR: Record<FixStage, string> = { waiting: 'orange', in_review: 'yellow', live: 'blue', verified: 'teal', still_failing: 'red', resolved: 'gray', superseded: 'gray' };
export const STAGE_LABEL: Record<FixStage, string> = {
  waiting: '1 · Regenerate',
  in_review: '2 · Review & promote',
  live: '3 · Rerun the test',
  verified: 'Verified',
  still_failing: 'Still failing',
  resolved: 'Not needed',
  superseded: 'Superseded',
};
/** Stages that need a QA action. */
export const TODO_STAGES: FixStage[] = ['waiting', 'in_review', 'live', 'still_failing'];

export function useAcceptedFixes() {
  return useQuery<AcceptedFix[]>({ queryKey: ['accepted-fixes'], queryFn: () => get('/api/automation/accepted-fixes'), refetchInterval: 15000 });
}

export const scriptLink = (id: number) => `/automation?script=${id}`;
export const FIXES_TAB = '/automation?tab=fixes';

/** One line under an accepted fix in AI Analysis: where it is and where to continue. */
export function FixStatusNote({ s }: { s: AcceptedFix | undefined }) {
  if (!s) return <Text size="xs" c="dimmed" mt={4}>Fix status loading…</Text>;
  const badge = <Badge size="xs" color={STAGE_COLOR[s.stage]} mr={6}>{STAGE_LABEL[s.stage]}</Badge>;
  const track = <Anchor component={Link} to={`${FIXES_TAB}&fix=${s.analysisId}`} size="xs">Track in Automation Management › Script fixes</Anchor>;
  const text: Record<FixStage, React.ReactNode> = {
    waiting: <>Not in any script yet. Next: regenerate the script with this fix. {track}</>,
    in_review: <>In new script version #{s.reviewScriptId} ({s.reviewScriptStatus?.replace('_', ' ')}). Next: review and promote it. {track}</>,
    live: <>Live in the regression pack since script #{s.liveScriptId}. Next: rerun AQA-{s.testCaseId} to confirm the fix. {track}</>,
    verified: <>Fix confirmed: AQA-{s.testCaseId} passed in {s.check?.runId} after script #{s.liveScriptId} went live. {track}</>,
    still_failing: <>AQA-{s.testCaseId} failed again in {s.check?.runId} after the fix went live (script #{s.liveScriptId}). Check its newest analysis. {track}</>,
    resolved: <>AQA-{s.testCaseId} has passed since this failure, so the fix is not needed. Nothing to do.</>,
    superseded: <>AQA-{s.testCaseId} failed again after {s.runId}, so regeneration skips this older fix. Accept the fix on the newest analysis if one is still needed.</>,
  };
  return (
    <Text size="xs" mt={4} c={s.stage === 'resolved' || s.stage === 'superseded' ? 'dimmed' : undefined}>
      {badge}
      {text[s.stage]}
    </Text>
  );
}
