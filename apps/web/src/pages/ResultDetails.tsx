import {
  Accordion,
  Alert,
  Anchor,
  Badge,
  Button,
  Code,
  Group,
  Image,
  List,
  Modal,
  Paper,
  ScrollArea,
  SimpleGrid,
  Stack,
  Table,
  Tabs,
  Text,
  Timeline,
  Title,
  Tooltip,
} from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { IconAlertTriangle, IconCheck, IconDownload, IconExternalLink, IconPlayerPlay, IconPhoto, IconTimeline, IconX } from '@tabler/icons-react';
import { get, post, notifyError, notifyOk, withToken } from '../api';
import { ExcludedBadge, ExclusionControl } from '../components/history';
import { CategoryBadge, ExecBadge, MockBadge, Section, fmtDate } from '../components/common';
import { BugFromResultButton } from '../components/BugFromResult';

type Att = { id: number; kind: string; name: string; size: number; contentType: string | null; file: string; path: string; deletedAt: string | null; available: boolean };
type Attempt = {
  id: number;
  attemptNo: number;
  status: string;
  rawStatus: string | null;
  startedAt: string | null;
  durationMs: number;
  errorMessage: string | null;
  errorStack: string | null;
  errorLocation: string | null;
  stdout: string | null;
  stderr: string | null;
  timeline: { callId: string; title: string; category: string; depth: number; startMs: number; durationMs: number | null; error: string | null; selector: string | null }[] | null;
  console: { type: string; text: string; atMs: number; location: string | null }[] | null;
  network: { total: number; failed: { method: string; url: string; status: number | null; statusText: string | null; failure: string | null; atMs: number | null }[] } | null;
  pageErrors: string[] | null;
  storageDir: string | null;
  attachments: Att[];
};

const fileUrl = (id: number, download = false) => withToken(`/api/attachments/${id}${download ? '?download=1' : ''}`);
const kb = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export function ResultDetailsPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const { data: d, error } = useQuery({ queryKey: ['result', id], queryFn: () => get(`/api/results/${id}`) });
  const tv = useQuery({ queryKey: ['trace-viewer'], queryFn: () => get('/api/trace-viewer') });
  const [busy, setBusy] = useState(false);
  if (error) return <Alert color="red">{(error as Error).message}</Alert>;
  if (!d) return null;
  const s = d.summary;
  const attempts: Attempt[] = d.attempts;
  const failedAttempts = attempts.filter((a) => a.status === 'Failed');
  const defaultAttempt = String((failedAttempts[failedAttempts.length - 1] ?? attempts[attempts.length - 1])?.attemptNo ?? 1);

  const reanalyse = async () => {
    setBusy(true);
    try {
      await post(`/api/results/${s.resultId}/analyze`);
      notifyOk('New AI analysis saved');
      qc.invalidateQueries({ queryKey: ['result', id] });
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack>
      <Group justify="space-between" align="flex-start">
        <div>
          <Text size="sm" c="dimmed">
            <Anchor component={Link} to="/results" size="sm">Execution Centre</Anchor> › Test run <Anchor component={Link} to={`/runs/${s.executionId}`} size="sm">{d.record.runId}</Anchor> › Record #{s.resultId}
          </Text>
          <Title order={2}>{s.testCaseId ? `AQA-${s.testCaseId} ` : ''}{s.testCaseTitle ?? s.title}</Title>
        </div>
        <Group>
          {s.status === 'Failed' && (
            <BugFromResultButton
              resultId={s.resultId}
              adoTestCaseId={s.adoTestCaseId ?? null}
              failedStep={(() => {
                const last = attempts[attempts.length - 1];
                return last && d.testCase?.steps?.length ? failedStepOf(last, d.testCase.steps.length, d.analysis, true).index : null;
              })()}
            />
          )}
          <ExecBadge status={d.record.outcome} />
          <ExcludedBadge e={d.record.excluded} />
          {s.flaky && (
            <Tooltip label="Failed at least once, then passed on retry. Both attempts are kept below.">
              <Badge color="orange" variant="filled" leftSection={<IconAlertTriangle size={12} />}>Flaky</Badge>
            </Tooltip>
          )}
        </Group>
      </Group>

      <HistoryContext r={d.record} />

      <Section title="Execution summary">
        <SimpleGrid cols={{ base: 2, md: 4 }} spacing="xs">
          <Field label="Test case">{s.testCaseId ? `AQA-${s.testCaseId}` : '—'}{s.adoTestCaseId ? ` · Azure TC ${s.adoTestCaseId}` : ''}</Field>
          <Field label="User story">{s.storyId ? <Anchor component={Link} to={`/stories/${s.storyId}`}>US {s.storyId}</Anchor> : '—'}</Field>
          <Field label="Module">{s.module ?? '—'}</Field>
          <Field label="Case type">{s.caseType ?? '—'}</Field>
          <Field label="Environment">{s.environment.toUpperCase()}{s.headed ? ' · headed' : ''}</Field>
          <Field label="Status"><ExecBadge status={d.record.outcome} /></Field>
          <Field label="Duration">{secs(s.durationMs)}</Field>
          <Field label="Attempts">{s.attempts} (final: attempt {s.finalAttempt})</Field>
          <Field label="Started">{fmtDate(s.startedAt)}</Field>
          <Field label="Completed">{fmtDate(s.finishedAt)}</Field>
          <Field label="Requested · approved by">{s.requestedBy} · {s.approvedBy ?? '—'}</Field>
          <Field label="Executed by">{d.record.executedBy ?? '—'}</Field>
          <Field label="Run type">{d.record.executionType}</Field>
          <Field label="Evidence folder"><Text size="xs" style={{ wordBreak: 'break-all' }}>{s.storageDir ?? 'legacy run folder'}</Text></Field>
        </SimpleGrid>
        <Text size="sm" mt="xs">
          Script: {s.script ? <Code>{s.script.path}</Code> : '—'}
          {s.playwrightTest && <Text span size="xs" c="dimmed"> · {s.playwrightTest}</Text>}
        </Text>
      </Section>

      {d.analysis ? <AnalysisPanel a={d.analysis} busy={busy} onReanalyse={reanalyse} /> : s.status === 'Failed' ? (
        <Alert color="yellow" title="Not analysed yet">
          <Button size="xs" mt="xs" loading={busy} onClick={reanalyse}>Run AI failure analysis</Button>
        </Alert>
      ) : null}

      <Tabs defaultValue={defaultAttempt} keepMounted={false}>
        <Tabs.List>
          {attempts.map((a) => (
            <Tabs.Tab key={a.attemptNo} value={String(a.attemptNo)} leftSection={a.status === 'Passed' ? <IconCheck size={14} color="var(--mantine-color-teal-6)" /> : a.status === 'Failed' ? <IconX size={14} color="var(--mantine-color-red-6)" /> : null}>
              Attempt {a.attemptNo}{a.attemptNo > 1 ? ' (retry)' : ''} · {a.status}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {attempts.map((a) => (
          <Tabs.Panel key={a.attemptNo} value={String(a.attemptNo)} pt="md">
            <AttemptView a={a} traceViewer={tv.data?.available ? tv.data.path : null} testCase={d.testCase} analysis={d.analysis} isLast={a.attemptNo === attempts[attempts.length - 1]?.attemptNo} />
          </Tabs.Panel>
        ))}
      </Tabs>

      {d.record.timeline.length > 1 && (
        <Section title="Other executions of this test" right={d.record.testId ? <Anchor component={Link} to={`/tests/${d.record.testId}`} size="sm">Full execution history and compare</Anchor> : null}>
          <Table>
            <Table.Tbody>
              {[...d.record.timeline].reverse().filter((h: any) => !h.current).map((h: any) => (
                <Table.Tr key={h.resultId}>
                  <Table.Td><Anchor component={Link} to={`/results/${h.resultId}`}>Record #{h.resultId}</Anchor> · <Anchor component={Link} to={`/runs/${h.runId.replace(/^RUN-0*/, '')}`}>{h.runId}</Anchor></Table.Td>
                  <Table.Td><ExecBadge status={h.outcome} /> {h.excluded && <Badge size="xs" variant="outline" color="gray">excluded</Badge>}</Table.Td>
                  <Table.Td><Text size="xs">{fmtDate(h.at)}</Text></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Section>
      )}
    </Stack>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>{label}</Text>
      <Text size="sm" component="div">{children}</Text>
    </div>
  );
}

function AnalysisPanel({ a, busy, onReanalyse }: { a: any; busy: boolean; onReanalyse: () => void }) {
  const det = a.details ?? {};
  return (
    <Paper withBorder p="md" radius="md">
      <Group justify="space-between" mb="sm">
        <Group gap="xs">
          <Text fw={600}>AI failure analysis</Text>
          <Badge variant="outline">{a.broadClass}</Badge>
          <CategoryBadge category={a.category} />
          <Badge variant="light" color="gray">{Math.round(a.confidence * 100)}% confidence</Badge>
          {det.inconclusive && <Badge color="yellow">Inconclusive</Badge>}
          <MockBadge isMock={a.isMock} />
          <Text size="xs" c="dimmed">{a.provider}{det.model ? ` · ${det.model}` : ''} · {fmtDate(a.createdAt)}{det.attemptNo ? ` · attempt ${det.attemptNo}` : ''}</Text>
        </Group>
        <Group gap="xs">
          <Button size="xs" variant="default" loading={busy} onClick={onReanalyse}>Re-analyse</Button>
          <Button size="xs" variant="light" component={Link} to="/analysis">Review / confirm defect</Button>
        </Group>
      </Group>
      {det.whatHappened && <Text size="sm" mb="xs"><b>What happened:</b> {det.whatHappened}</Text>}
      <SimpleGrid cols={{ base: 1, md: 3 }} spacing="sm" mb="xs">
        <Paper withBorder p="xs"><Text size="xs" c="dimmed" fw={600}>FAILED STEP</Text><Text size="sm">{det.failedStep ?? 'Not determinable'}</Text></Paper>
        <Paper withBorder p="xs"><Text size="xs" c="dimmed" fw={600}>EXPECTED</Text><Text size="sm">{det.expectedBehaviour ?? '—'}</Text></Paper>
        <Paper withBorder p="xs"><Text size="xs" c="dimmed" fw={600}>ACTUAL</Text><Text size="sm">{det.actualBehaviour ?? '—'}</Text></Paper>
      </SimpleGrid>
      <Text size="sm"><b>Root cause:</b> {a.rootCause}</Text>
      <Text size="sm" mt={4}><b>Recommended action:</b> {a.recommendedAction}</Text>
      {det.investigationSteps?.length > 0 && (
        <>
          <Text size="sm" fw={600} mt="xs">What to investigate next</Text>
          <List size="sm" type="ordered">{det.investigationSteps.map((x: string, i: number) => <List.Item key={i}>{x}</List.Item>)}</List>
        </>
      )}
      <Accordion variant="contained" mt="sm">
        <Accordion.Item value="ev">
          <Accordion.Control>Supporting evidence ({a.evidence.length}){det.evidenceSent ? ` — sent to AI: ${[det.evidenceSent.trace ? 'trace' : null, det.evidenceSent.pageSnapshot ? 'page snapshot' : null, det.evidenceSent.images ? `${det.evidenceSent.images} screenshot(s)` : null, det.evidenceSent.attempts > 1 ? `${det.evidenceSent.attempts} attempts` : null].filter(Boolean).join(', ') || 'error only'}` : ''}</Accordion.Control>
          <Accordion.Panel>
            <List size="xs">{a.evidence.map((e: string, i: number) => <List.Item key={i}>{e}</List.Item>)}</List>
          </Accordion.Panel>
        </Accordion.Item>
        {a.proposedScriptFix && (
          <Accordion.Item value="fix">
            <Accordion.Control>Proposed automation fix — {a.proposedScriptFix.file}</Accordion.Control>
            <Accordion.Panel>
              <Text size="sm">{a.proposedScriptFix.description}</Text>
              <Code block mt="xs">{a.proposedScriptFix.suggestedCode}</Code>
            </Accordion.Panel>
          </Accordion.Item>
        )}
      </Accordion>
    </Paper>
  );
}

/**
 * Playwright recordings start on a blank (white) page for a few seconds while the browser opens and the app loads,
 * so the first frame, which the player shows as its preview, looks empty. This finds the first frame with content,
 * uses it as the preview image and offers to skip the blank start. The recording itself is unchanged (plays from 0:00).
 */
export function EvidenceVideo({ src }: { src: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [poster, setPoster] = useState<string | undefined>();
  const [contentAt, setContentAt] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Scan a hidden copy: seeking the visible player would hide its preview image (HTML "show poster" flag).
    const el = document.createElement('video');
    el.muted = true;
    el.preload = 'auto';
    el.src = src;
    let cancelled = false;
    const seek = (t: number) => new Promise<void>((resolve) => {
      const done = () => { el.removeEventListener('seeked', done); resolve(); };
      el.addEventListener('seeked', done);
      el.currentTime = t;
    });
    const blank = (canvas: HTMLCanvasElement) => {
      const g = canvas.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(el, 0, 0, canvas.width, canvas.height);
      const d = g.getImageData(0, 0, canvas.width, canvas.height).data;
      let plain = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i]! - 255) + Math.abs(d[i + 1]! - 255) + Math.abs(d[i + 2]! - 255) < 30 || d[i]! + d[i + 1]! + d[i + 2]! < 30) plain++;
      return plain / (d.length / 4) > 0.9; // >90% plain white or black: nothing loaded yet
    };
    const scan = async () => {
      try {
        const probe = Object.assign(document.createElement('canvas'), { width: 64, height: 36 });
        if (!blank(probe)) return; // first frame already shows the app
        for (const t of [1, 2, 3, 5, 8, 12, 20, 30]) {
          if (cancelled || !Number.isFinite(el.duration) || t >= el.duration) return;
          await seek(t);
          if (cancelled) return;
          if (!blank(probe)) {
            const full = Object.assign(document.createElement('canvas'), { width: el.videoWidth, height: el.videoHeight });
            full.getContext('2d')!.drawImage(el, 0, 0);
            setPoster(full.toDataURL('image/jpeg', 0.8));
            setContentAt(t);
            return;
          }
        }
      } catch {
        /* preview is a convenience only; the player still works */
      }
    };
    el.addEventListener('loadeddata', () => void scan(), { once: true });
    return () => {
      cancelled = true;
      el.removeAttribute('src');
      el.load();
    };
  }, [src]);
  return (
    <Stack gap={4}>
      <video
        ref={ref}
        controls
        preload="metadata"
        src={src}
        poster={poster}
        onError={() => setFailed(true)}
        style={{ width: '100%', maxWidth: 960, background: '#000', borderRadius: 6, border: '1px solid var(--mantine-color-gray-4)' }}
        data-testid="evidence-video"
      />
      {failed && <Text size="xs" c="red">This browser could not play the recording. Use Download video and open it in a player that supports WebM (e.g. Chrome, VLC).</Text>}
      {contentAt !== null && (
        <Group gap="xs">
          <Text size="xs" c="dimmed">The first {contentAt}s show a blank page while the browser opens and the app loads.</Text>
          <Button size="compact-xs" variant="light" onClick={() => { const el = ref.current; if (el) { el.currentTime = contentAt; void el.play(); } }}>
            Skip blank start ({contentAt}s)
          </Button>
        </Group>
      )}
    </Stack>
  );
}

type StepState = 'passed' | 'failed' | 'not_run' | 'unknown';

/**
 * Which test case step failed in this attempt, and how we know:
 * 1. exact: the script marks steps with test.step('Step N: …') (generated scripts do so from now on); the step whose
 *    marker recorded the error failed, steps whose markers finished passed, and later steps did not run.
 * 2. AI: otherwise the step number the AI failure analysis names for this attempt ("3. …" / "Step 3 …").
 * Without either, steps are listed without a highlight rather than guessed.
 */
function failedStepOf(a: Attempt, stepCount: number, analysis: any, isLast: boolean): { index: number | null; source: 'markers' | 'ai' | null; passedMarkers: Set<number> } {
  const markers = (a.timeline ?? []).filter((t) => t.category === 'test.step').map((t) => ({ n: Number(/^\s*step\s*(\d+)\b/i.exec(t.title)?.[1]), error: t.error })).filter((m) => m.n >= 1 && m.n <= stepCount);
  const passedMarkers = new Set(markers.filter((m) => !m.error).map((m) => m.n));
  if (a.status !== 'Failed') return { index: null, source: markers.length ? 'markers' : null, passedMarkers };
  const failedMarker = markers.find((m) => m.error);
  if (failedMarker) return { index: failedMarker.n, source: 'markers', passedMarkers };
  const det = analysis?.details;
  const forThis = det && (det.attemptNo ? det.attemptNo === a.attemptNo : isLast);
  const text: string = forThis ? String(det.failedStep ?? '') : '';
  const n = Number(/^\s*(\d+)\s*[.):-]/.exec(text)?.[1] ?? /\bstep\s*(\d+)\b/i.exec(text)?.[1]);
  if (n >= 1 && n <= stepCount) return { index: n, source: 'ai', passedMarkers };
  return { index: null, source: null, passedMarkers };
}

/** The test case steps this attempt followed, the failed one in red (same box style as Expected / Actual). */
function StepsFollowed({ a, steps, analysis, isLast }: { a: Attempt; steps: { action: string; expected: string }[]; analysis?: any; isLast: boolean }) {
  const { index, source, passedMarkers } = failedStepOf(a, steps.length, analysis, isLast);
  const failed = a.status === 'Failed';
  const state = (n: number): StepState =>
    !failed ? (a.status === 'Passed' ? 'passed' : 'unknown')
    : index === null ? (passedMarkers.has(n) ? 'passed' : 'unknown')
    : n < index ? 'passed' : n === index ? 'failed' : 'not_run';
  const firstLine = (a.errorMessage ?? '').split('\n').find((l) => l.trim()) ?? '';
  return (
    <Paper withBorder p="xs">
      <Group justify="space-between" mb={6}>
        <Text size="xs" c="dimmed" fw={600}>STEPS FOLLOWED</Text>
        <Text size="xs" c="dimmed">
          {!failed
            ? a.status === 'Passed' ? 'All steps passed.' : ''
            : index === null
              ? 'The failing step could not be matched to a test case step; see the error and timeline below.'
              : source === 'markers'
                ? `Step ${index} failed (from the script's step markers).`
                : `Step ${index} failed, as identified by the AI failure analysis.`}
        </Text>
      </Group>
      <Stack gap={6}>
        {steps.map((st, i) => {
          const n = i + 1;
          const s = state(n);
          const red = s === 'failed';
          return (
            <Paper
              key={n}
              p={6}
              radius="sm"
              data-step-state={s}
              style={{
                background: red ? 'var(--mantine-color-red-0)' : undefined,
                border: `1px solid ${red ? 'var(--mantine-color-red-6)' : 'var(--mantine-color-gray-2)'}`,
                opacity: s === 'not_run' ? 0.6 : 1,
              }}
            >
              <Group gap="xs" wrap="nowrap" align="flex-start">
                <Badge size="sm" circle color={red ? 'red' : s === 'passed' ? 'teal' : 'gray'} variant={s === 'passed' || red ? 'filled' : 'light'}>{n}</Badge>
                <div style={{ flex: 1 }}>
                  <Group gap={6}>
                    <Text size="sm" fw={red ? 700 : 500} c={red ? 'red.8' : undefined}>{st.action}</Text>
                    {red && <Badge size="xs" color="red">Failed here</Badge>}
                    {s === 'not_run' && <Badge size="xs" color="gray" variant="light">Not run</Badge>}
                  </Group>
                  <Text size="xs" c={red ? 'red.8' : 'dimmed'}>Expected: {st.expected}</Text>
                  {red && firstLine && <Text size="xs" c="red.8" mt={2} style={{ wordBreak: 'break-word' }}>Actual: {firstLine.slice(0, 400)}</Text>}
                </div>
              </Group>
            </Paper>
          );
        })}
      </Stack>
    </Paper>
  );
}

function AttemptView({ a, traceViewer, testCase, analysis, isLast }: { a: Attempt; traceViewer: string | null; testCase: any; analysis?: any; isLast?: boolean }) {
  const [zoom, setZoom] = useState<Att | null>(null);
  const shots = a.attachments.filter((x) => x.kind === 'screenshot');
  const videos = a.attachments.filter((x) => x.kind === 'video');
  const traces = a.attachments.filter((x) => x.kind === 'trace');
  const others = a.attachments.filter((x) => !['screenshot', 'video', 'trace'].includes(x.kind));
  const steps = (a.timeline ?? []).filter((t) => t.category !== 'fixture' && !(t.category === 'hook' && !t.error));
  const consoleErrors = (a.console ?? []).filter((c) => c.type === 'error' || c.type === 'warning');
  const failedReq = a.network?.failed ?? [];
  const traceViewerUrl = (t: Att) => `${traceViewer}?trace=${encodeURIComponent(`${window.location.origin}${fileUrl(t.id)}`)}`;

  return (
    <Stack>
      <Text size="sm" c="dimmed">
        Attempt {a.attemptNo} · {a.rawStatus ?? a.status} · started {fmtDate(a.startedAt)} · {secs(a.durationMs)}{a.errorLocation ? ` · failed at ${a.errorLocation}` : ''}
      </Text>

      {testCase?.steps?.length > 0 && <StepsFollowed a={a} steps={testCase.steps} analysis={analysis} isLast={Boolean(isLast)} />}

      <Section title={<Group gap={6}><IconPhoto size={16} /> Evidence gallery</Group>}>
        {!a.attachments.length && <Text size="sm" c="dimmed">No evidence files were captured for this attempt (the retention policy for passed tests may apply).</Text>}
        {shots.length > 0 && (
          <>
            <Text size="sm" fw={600} mb={4}>Screenshots</Text>
            <SimpleGrid cols={{ base: 2, md: 4 }} mb="md">
              {shots.map((x) => (
                <Paper key={x.id} withBorder p={4} style={{ cursor: x.available ? 'zoom-in' : 'default' }} onClick={() => x.available && setZoom(x)}>
                  {x.available ? <Image src={fileUrl(x.id)} alt={x.name} h={140} fit="contain" /> : <Text size="xs" c="dimmed" p="md">Removed by retention ({fmtDate(x.deletedAt)})</Text>}
                  <Text size="xs" mt={4}>{x.name}</Text>
                  <Text size="xs" c="dimmed">{x.file} · {kb(x.size)}</Text>
                </Paper>
              ))}
            </SimpleGrid>
          </>
        )}
        {videos.length > 0 && (
          <>
            <Text size="sm" fw={600} mb={4}><IconPlayerPlay size={14} /> Screen recording</Text>
            {videos.map((v) => (
              <Stack key={v.id} gap={4} mb="md">
                {v.available ? (
                  // Real Playwright recording of this attempt (WebM), streamed with byte ranges for seeking.
                  <EvidenceVideo src={fileUrl(v.id)} />
                ) : (
                  <Text size="sm" c="dimmed">Recording removed by retention ({fmtDate(v.deletedAt)}).</Text>
                )}
                <Group gap="xs">
                  <Text size="xs" c="dimmed">{v.file} · {kb(v.size)}</Text>
                  {v.available && <Button size="xs" variant="subtle" leftSection={<IconDownload size={14} />} component="a" href={fileUrl(v.id, true)}>Download video</Button>}
                </Group>
              </Stack>
            ))}
          </>
        )}
        {traces.length > 0 && (
          <>
            <Text size="sm" fw={600} mb={4}><IconTimeline size={14} /> Playwright trace</Text>
            {traces.map((t) => (
              <Group key={t.id} gap="xs" mb="xs">
                <Text size="xs" c="dimmed">{t.file} · {kb(t.size)}</Text>
                {t.available ? (
                  <>
                    {traceViewer && (
                      <Button size="xs" leftSection={<IconExternalLink size={14} />} component="a" href={traceViewerUrl(t)} target="_blank">
                        Open in Playwright Trace Viewer
                      </Button>
                    )}
                    <Button size="xs" variant="default" leftSection={<IconDownload size={14} />} component="a" href={fileUrl(t.id, true)}>Download trace.zip</Button>
                  </>
                ) : (
                  <Text size="xs" c="dimmed">Removed by retention</Text>
                )}
              </Group>
            ))}
            <Text size="xs" c="dimmed">The trace contains the action timeline, before/after DOM snapshots, network activity, console messages, durations and locators. Offline: <Code>npx playwright show-trace trace.zip</Code></Text>
          </>
        )}
        {others.length > 0 && (
          <Group gap="xs" mt="sm">
            {others.map((x) => (
              <Button key={x.id} size="xs" variant="light" disabled={!x.available} component="a" href={fileUrl(x.id)} target="_blank">
                {x.name} ({kb(x.size)})
              </Button>
            ))}
          </Group>
        )}
      </Section>

      <Section title={<Group gap={6}><IconTimeline size={16} /> Execution timeline</Group>}>
        {steps.length ? (
          <ScrollArea.Autosize mah={520}>
            <Timeline bulletSize={18} lineWidth={2} active={steps.length}>
              {steps.map((t, i) => (
                <Timeline.Item
                  key={t.callId + i}
                  color={t.error ? 'red' : t.category === 'expect' ? 'teal' : 'blue'}
                  bullet={t.error ? <IconX size={10} /> : <IconCheck size={10} />}
                  style={{ marginLeft: Math.min(t.depth, 4) * 18 }}
                  title={<Text size="sm" fw={t.depth === 0 ? 600 : 400} c={t.error ? 'red' : undefined}>{i + 1}. {t.title}</Text>}
                >
                  <Text size="xs" c="dimmed">{t.category} · at {secs(t.startMs)}{t.durationMs !== null ? ` · took ${t.durationMs} ms` : ''}{t.selector ? ` · ${t.selector}` : ''}</Text>
                  {t.error && <Text size="xs" c="red">{t.error}</Text>}
                </Timeline.Item>
              ))}
              {a.status === 'Failed' && (
                <Timeline.Item color="gray" title={<Text size="sm">Evidence captured</Text>}>
                  <Text size="xs" c="dimmed">{[shots.length ? `${shots.length} screenshot(s)` : null, videos.length ? 'video' : null, traces.length ? 'trace' : null].filter(Boolean).join(', ') || 'none'}</Text>
                </Timeline.Item>
              )}
            </Timeline>
          </ScrollArea.Autosize>
        ) : (
          <Text size="sm" c="dimmed">No trace was recorded for this attempt, so no step timeline is available{testCase ? '; the test case steps are listed below' : ''}.</Text>
        )}
        {!steps.length && testCase && (
          <List type="ordered" size="sm" mt="xs">{testCase.steps.map((st: any, i: number) => <List.Item key={i}>{st.action} <Text span c="dimmed">→ {st.expected}</Text></List.Item>)}</List>
        )}
      </Section>

      <Section title="Technical logs">
        <Accordion variant="contained" multiple defaultValue={a.errorMessage ? ['assert'] : []}>
          <Accordion.Item value="assert">
            <Accordion.Control>Assertion details {a.errorMessage ? '' : '(none)'}</Accordion.Control>
            <Accordion.Panel>
              {a.errorLocation && <Text size="xs" mb={4}>Location: <Code>{a.errorLocation}</Code></Text>}
              <Code block>{a.errorMessage ?? 'No error.'}</Code>
            </Accordion.Panel>
          </Accordion.Item>
          <Accordion.Item value="stack">
            <Accordion.Control>Stack trace</Accordion.Control>
            <Accordion.Panel><Code block>{a.errorStack ?? 'No stack trace.'}</Code></Accordion.Panel>
          </Accordion.Item>
          <Accordion.Item value="pw">
            <Accordion.Control>Playwright / test output</Accordion.Control>
            <Accordion.Panel><Code block>{[a.stdout, a.stderr].filter(Boolean).join('\n--- stderr ---\n') || 'No output.'}</Code></Accordion.Panel>
          </Accordion.Item>
          <Accordion.Item value="console">
            <Accordion.Control>Browser console ({a.console?.length ?? 0} messages, {consoleErrors.length} errors/warnings)</Accordion.Control>
            <Accordion.Panel>
              {a.console ? (
                <ScrollArea.Autosize mah={360}>
                  <Table fz="xs">
                    <Table.Tbody>
                      {a.console.map((c, i) => (
                        <Table.Tr key={i}>
                          <Table.Td w={70}>{secs(c.atMs)}</Table.Td>
                          <Table.Td w={70}><Badge size="xs" color={c.type === 'error' ? 'red' : c.type === 'warning' ? 'yellow' : 'gray'}>{c.type}</Badge></Table.Td>
                          <Table.Td style={{ wordBreak: 'break-word' }}>{c.text}</Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </ScrollArea.Autosize>
              ) : <Text size="sm" c="dimmed">No trace for this attempt.</Text>}
              {a.pageErrors && a.pageErrors.length > 0 && <Alert color="red" mt="xs" title="Uncaught page errors">{a.pageErrors.join('\n')}</Alert>}
            </Accordion.Panel>
          </Accordion.Item>
          <Accordion.Item value="net">
            <Accordion.Control>Network failures ({failedReq.length} of {a.network?.total ?? 0} requests)</Accordion.Control>
            <Accordion.Panel>
              {a.network ? (
                <Table fz="xs">
                  <Table.Tbody>
                    {failedReq.map((n, i) => (
                      <Table.Tr key={i}>
                        <Table.Td w={70}>{n.atMs !== null ? secs(n.atMs) : ''}</Table.Td>
                        <Table.Td w={60}>{n.method}</Table.Td>
                        <Table.Td style={{ wordBreak: 'break-all' }}>{n.url}</Table.Td>
                        <Table.Td w={140}><Badge size="xs" color={n.status && n.status >= 500 ? 'red' : 'orange'}>{n.status ?? n.statusText}</Badge></Table.Td>
                      </Table.Tr>
                    ))}
                    {!failedReq.length && <Table.Tr><Table.Td>No failed requests.</Table.Td></Table.Tr>}
                  </Table.Tbody>
                </Table>
              ) : <Text size="sm" c="dimmed">No trace for this attempt.</Text>}
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      </Section>

      <Modal opened={Boolean(zoom)} onClose={() => setZoom(null)} size="95%" title={zoom ? `${zoom.name} — ${zoom.file}` : ''}>
        {zoom && (
          <Stack>
            <Group>
              <Button size="xs" variant="default" component="a" href={fileUrl(zoom.id)} target="_blank" leftSection={<IconExternalLink size={14} />}>Open original</Button>
              <Button size="xs" variant="default" component="a" href={fileUrl(zoom.id, true)} leftSection={<IconDownload size={14} />}>Download</Button>
            </Group>
            <ScrollArea h="75vh"><img src={fileUrl(zoom.id)} alt={zoom.name} style={{ maxWidth: 'none' }} /></ScrollArea>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}

/** Where this record sits in the test's history: latest or not, resolved by a retest, excluded, and the timeline. */
function HistoryContext({ r }: { r: any }) {
  return (
    <Paper withBorder p="sm" radius="md">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Stack gap={6}>
          <Group gap="xs">
            {r.isLatest ? (
              <Badge color="indigo" variant="light">Latest execution of this test</Badge>
            ) : (
              r.position?.latest && (
                <Group gap={4}>
                  <Text size="sm">Latest execution of this test:</Text>
                  <ExecBadge status={r.position.latest.outcome} />
                  <Anchor component={Link} to={`/results/${r.position.latest.resultId}`} size="sm">{r.position.latest.runId}</Anchor>
                </Group>
              )
            )}
            {r.position?.lastValid && r.position.lastValid.resultId !== r.position.latest?.resultId && (
              <Group gap={4}>
                <Text size="sm">· last valid:</Text>
                <ExecBadge status={r.position.lastValid.outcome} />
                <Anchor component={Link} to={`/results/${r.position.lastValid.resultId}`} size="sm">{r.position.lastValid.runId}</Anchor>
              </Group>
            )}
          </Group>
          {r.resolvedBy && (
            <Alert color="teal" variant="light" p="xs" title="Resolved in a later execution">
              This test passed in <Anchor component={Link} to={`/results/${r.resolvedBy.resultId}`}>{r.resolvedBy.runId}</Anchor> ({fmtDate(r.resolvedBy.at)}). This failure, its evidence and its AI analysis are kept unchanged.
            </Alert>
          )}
          {r.excluded && (
            <Alert color="gray" variant="light" p="xs" title="Excluded from reporting">
              By {r.excluded.excludedBy} on {fmtDate(r.excluded.excludedAt)}: {r.excluded.reason}. It stays in the history and does not count in the latest status or the statistics.
            </Alert>
          )}
          {r.testId && (
            <Group gap={6}>
              <Text size="xs" c="dimmed">History (oldest first):</Text>
              {r.timeline.map((x: any) => (
                <Tooltip key={x.resultId} label={`${x.runId} · ${x.outcome}${x.excluded ? ' · excluded' : ''} · ${fmtDate(x.at)}`}>
                  <Anchor
                    component={Link}
                    to={`/results/${x.resultId}`}
                    size="xs"
                    fw={x.current ? 700 : 400}
                    td={x.excluded ? 'line-through' : undefined}
                    c={x.outcome === 'Passed' ? 'teal' : x.outcome === 'Failed' || x.outcome === 'Timed Out' ? 'red' : 'dimmed'}
                  >
                    {x.outcome}{x.current ? ' (this)' : ''}
                  </Anchor>
                </Tooltip>
              ))}
              <Anchor component={Link} to={`/tests/${r.testId}`} size="xs">
                full execution history ({r.position?.executions ?? 0} executions, {r.position?.failures ?? 0} failed or timed out)
              </Anchor>
            </Group>
          )}
        </Stack>
        <ExclusionControl resultId={r.resultId} excluded={r.excluded} size="xs" />
      </Group>
    </Paper>
  );
}
