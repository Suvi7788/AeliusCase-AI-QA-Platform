import { ActionIcon, Alert, Anchor, Badge, Button, Code, Group, Loader, Menu, Paper, ScrollArea, Stack, Table, Text, Textarea, Title, UnstyledButton } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { IconBug, IconChartBar, IconCode, IconDots, IconFileSearch, IconMessagePlus, IconPencil, IconRobot, IconSearch, IconSend, IconTestPipe, IconTrash, IconUser } from '@tabler/icons-react';
import { del, get, notifyError, notifyOk, patch, post, reviewer } from '../api';
import { MockBadge, fmtDate } from '../components/common';
import { ReadActions, WriteActionCard, type ChatAction } from '../components/assistant/ActionCard';

type Message = { id: number; role: 'user' | 'assistant' | 'tool'; content: string; status: 'complete' | 'pending' | 'error'; progress: string | null; error: string | null; provider: string | null; model: string | null; isMock: boolean; createdBy: string | null; createdAt: string };
type Conversation = { id: number; title: string; createdBy: string; updatedAt: string; storyIds: number[]; testCaseIds: number[]; executionIds: number[]; adoWorkItemIds: number[]; proposedActions?: number; busy?: boolean };
type ConversationDetail = Conversation & { messages: Message[]; actions: ChatAction[] };

const SUGGESTIONS = [
  { icon: IconTestPipe, label: 'Create a missing test case', text: 'I think we missed a test case for US. Please analyse the acceptance criteria and existing test cases and create the missing one.' },
  { icon: IconCode, label: 'Generate Playwright automation', text: 'Automate AQA- using our existing Playwright framework.' },
  { icon: IconFileSearch, label: 'Investigate a failed test', text: 'Why did AQA- fail in the last execution?' },
  { icon: IconBug, label: 'Report a bug', text: 'I found a bug: ' },
  { icon: IconSearch, label: 'Analyse a User Story', text: 'Analyse US and summarise the impacted areas, risks and current test coverage.' },
  { icon: IconChartBar, label: 'Review regression coverage', text: 'Review the regression coverage of US: which acceptance criteria are not covered and which extra positive and negative scenarios do you recommend?' },
];

/**
 * AI QA Assistant: chat with Claude (the configured AI provider) about stories, test cases, runs, failures, scripts and
 * bugs. Claude reads platform data with read-only tools; anything that changes data is proposed as an action card that
 * QA reviews, may edit, and confirms. Replies are produced in the background; the page polls while one is in progress.
 */
export function AssistantPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const convId = id ? Number(id) : null;
  const list = useQuery<Conversation[]>({ queryKey: ['assistant-conversations'], queryFn: () => get('/api/assistant/conversations'), refetchInterval: 10_000 });
  const conv = useQuery<ConversationDetail>({
    queryKey: ['assistant-conversation', convId],
    queryFn: () => get(`/api/assistant/conversations/${convId}`),
    enabled: Boolean(convId),
    refetchInterval: (q) => (q.state.data?.messages.some((m) => m.status === 'pending') || q.state.data?.actions.some((a) => a.status === 'running') ? 1200 : false),
  });
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => get('/api/config') });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [actionBusy, setActionBusy] = useState<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const messages = conv.data?.messages ?? [];
  const pending = messages.some((m) => m.status === 'pending');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['assistant-conversation', convId] });
    qc.invalidateQueries({ queryKey: ['assistant-conversations'] });
  };

  useEffect(() => {
    viewport.current?.scrollTo({ top: viewport.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, messages.at(-1)?.status, messages.at(-1)?.progress, conv.data?.actions.length]);

  const send = async (body?: string) => {
    const t = (body ?? text).trim();
    if (!t || sending || pending) return;
    if (!reviewer.get()) return notifyError(new Error('Enter your name in the reviewer box (top right) first: messages and actions are recorded under it.'));
    setSending(true);
    try {
      let target = convId;
      if (!target) {
        const c = await post('/api/assistant/conversations', {});
        target = c.id as number;
        navigate(`/assistant/${target}`);
      }
      await post(`/api/assistant/conversations/${target}/messages`, { text: t });
      setText('');
      qc.invalidateQueries({ queryKey: ['assistant-conversation', target] });
      qc.invalidateQueries({ queryKey: ['assistant-conversations'] });
    } catch (e) {
      notifyError(e);
    } finally {
      setSending(false);
    }
  };

  const decide = async (a: ChatAction, confirm: boolean, payload?: unknown) => {
    setActionBusy(a.id);
    try {
      if (confirm) {
        const r = await post(`/api/assistant/actions/${a.id}/confirm`, { confirm: true, input: payload });
        r.status === 'completed' ? notifyOk(r.summary ?? 'Done') : notifyError(new Error(r.error ?? 'The action failed'));
      } else {
        await post(`/api/assistant/actions/${a.id}/reject`, { reason: (payload as string | undefined) || undefined });
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setActionBusy(null);
      refresh();
    }
  };

  const rename = async (c: Conversation) => {
    const t = window.prompt('Conversation name', c.title);
    if (!t?.trim()) return;
    try {
      await patch(`/api/assistant/conversations/${c.id}`, { title: t.trim() });
      refresh();
    } catch (e) {
      notifyError(e);
    }
  };
  const remove = async (c: Conversation) => {
    if (!window.confirm(`Delete "${c.title}"? It disappears from the list; its actions stay in the audit trail.`)) return;
    try {
      await del(`/api/assistant/conversations/${c.id}`);
      if (c.id === convId) navigate('/assistant');
      refresh();
    } catch (e) {
      notifyError(e);
    }
  };

  const ai = cfg.data?.ai;
  return (
    <Stack h="calc(100vh - 100px)" gap="sm">
      <Group justify="space-between">
        <Group gap="xs">
          <Title order={2}>AI QA Assistant</Title>
          {ai && <Badge variant="light" color={ai.provider === 'mock' ? 'gray' : 'grape'}>{ai.provider}{ai.model ? ` · ${ai.model}` : ''}</Badge>}
        </Group>
        <Text size="xs" c="dimmed">Claude reads platform data on its own. Anything that changes data waits for your confirmation.</Text>
      </Group>
      <Group align="stretch" gap="sm" wrap="nowrap" style={{ flex: 1, minHeight: 0 }}>
        {/* conversations */}
        <Paper withBorder w={280} p="xs" style={{ display: 'flex', flexDirection: 'column' }}>
          <Button leftSection={<IconMessagePlus size={16} />} variant="light" mb="xs" onClick={() => { navigate('/assistant'); setText(''); setTimeout(() => input.current?.focus(), 50); }}>New conversation</Button>
          <ScrollArea style={{ flex: 1 }}>
            <Stack gap={2}>
              {(list.data ?? []).map((c) => (
                <Group key={c.id} gap={0} wrap="nowrap" style={{ borderRadius: 6, background: c.id === convId ? 'var(--mantine-color-blue-0)' : undefined }}>
                  <UnstyledButton p={6} style={{ flex: 1, minWidth: 0 }} onClick={() => navigate(`/assistant/${c.id}`)}>
                    <Text size="sm" fw={c.id === convId ? 600 : 400} truncate>{c.title}</Text>
                    <Group gap={4}>
                      <Text size="xs" c="dimmed">{fmtDate(c.updatedAt)}</Text>
                      {c.busy && <Loader size={10} />}
                      {(c.proposedActions ?? 0) > 0 && <Badge size="xs" color="yellow">{c.proposedActions} to review</Badge>}
                    </Group>
                  </UnstyledButton>
                  <Menu position="bottom-end" withinPortal>
                    <Menu.Target>
                      <ActionIcon variant="subtle" color="gray" aria-label={`Options for ${c.title}`}><IconDots size={14} /></ActionIcon>
                    </Menu.Target>
                    <Menu.Dropdown>
                      <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => rename(c)}>Rename</Menu.Item>
                      <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={() => remove(c)}>Delete</Menu.Item>
                    </Menu.Dropdown>
                  </Menu>
                </Group>
              ))}
              {!list.data?.length && <Text size="xs" c="dimmed" p="xs">No conversations yet.</Text>}
            </Stack>
          </ScrollArea>
        </Paper>

        {/* chat */}
        <Paper withBorder style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <ScrollArea style={{ flex: 1 }} viewportRef={viewport} p="md">
            {!convId || !messages.length ? (
              <Stack align="center" mt="xl" gap="md">
                <IconRobot size={42} color="var(--mantine-color-grape-6)" />
                <Text fw={600}>How can I help with QA today?</Text>
                <Text size="sm" c="dimmed" ta="center" maw={560}>
                  Describe a problem or a task. Mention ids such as US26559, AQA-30 or RUN-000073 and I will read them first. I can investigate failures, find coverage gaps,
                  draft test cases and bugs, and prepare automation. You confirm anything that changes data.
                </Text>
                <Group justify="center" gap="xs" maw={760}>
                  {SUGGESTIONS.map((s) => (
                    <Button key={s.label} variant="default" leftSection={<s.icon size={16} />} onClick={() => { setText(s.text); setTimeout(() => input.current?.focus(), 30); }}>
                      {s.label}
                    </Button>
                  ))}
                </Group>
              </Stack>
            ) : (
              <Stack gap="md">
                {messages.map((m) => (
                  <MessageView key={m.id} m={m} actions={(conv.data?.actions ?? []).filter((a) => a.messageId === m.id)} busyAction={actionBusy} onDecide={decide} />
                ))}
              </Stack>
            )}
          </ScrollArea>
          <Paper p="sm" style={{ borderTop: '1px solid var(--mantine-color-gray-3)' }} radius={0}>
            <Group align="flex-end" gap="xs" wrap="nowrap">
              <Textarea
                ref={input}
                style={{ flex: 1 }}
                autosize
                minRows={1}
                maxRows={8}
                placeholder={pending ? 'Claude is replying…' : 'Ask about a story, test case, run or bug (Enter to send, Shift+Enter for a new line)'}
                value={text}
                onChange={(e) => setText(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                disabled={sending}
              />
              <Button leftSection={<IconSend size={16} />} onClick={() => send()} loading={sending} disabled={!text.trim() || pending}>Send</Button>
            </Group>
          </Paper>
        </Paper>
      </Group>
    </Stack>
  );
}

function MessageView({ m, actions, busyAction, onDecide }: { m: Message; actions: ChatAction[]; busyAction: number | null; onDecide: (a: ChatAction, confirm: boolean, payload?: unknown) => void }) {
  if (m.role === 'tool')
    return (
      <Text size="xs" c="dimmed" ta="center" style={{ whiteSpace: 'pre-wrap' }}>
        {m.content.split('\n')[0]}
      </Text>
    );
  if (m.role === 'user')
    return (
      <Group justify="flex-end" align="flex-start" gap="xs" wrap="nowrap">
        <Paper p="sm" radius="md" bg="var(--mantine-color-blue-0)" maw="78%">
          <Text size="sm" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{m.content}</Text>
          <Text size="10px" c="dimmed" ta="right" mt={2}>{m.createdBy} · {fmtDate(m.createdAt)}</Text>
        </Paper>
        <IconUser size={20} color="var(--mantine-color-blue-6)" />
      </Group>
    );
  const reads = actions.filter((a) => a.kind === 'read');
  const writes = actions.filter((a) => a.kind === 'write');
  return (
    <Group align="flex-start" gap="xs" wrap="nowrap">
      <IconRobot size={20} color="var(--mantine-color-grape-6)" style={{ flexShrink: 0, marginTop: 4 }} />
      <Stack gap={6} style={{ flex: 1, minWidth: 0 }} maw="92%">
        {m.status === 'pending' ? (
          <Paper p="sm" radius="md" withBorder>
            <Group gap="xs"><Loader size="xs" type="dots" /><Text size="sm" c="dimmed">{m.progress ?? 'Thinking…'}</Text></Group>
          </Paper>
        ) : m.status === 'error' ? (
          <Alert color="red" title="Claude could not answer">
            <Text size="sm">{m.error}</Text>
            <Text size="xs" c="dimmed" mt={4}>Nothing was changed. Try again, or rephrase the request.</Text>
          </Alert>
        ) : (
          <Paper p="sm" radius="md" withBorder>
            <Markdown text={m.content} />
            <Group gap={6} mt={4}>
              <MockBadge isMock={m.isMock} />
              <Text size="10px" c="dimmed">{m.provider}{m.model ? ` · ${m.model}` : ''} · {fmtDate(m.createdAt)}</Text>
            </Group>
          </Paper>
        )}
        <ReadActions actions={reads} />
        {writes.map((a) => (
          <WriteActionCard key={a.id} a={a} busy={busyAction === a.id} onConfirm={(input) => onDecide(a, true, input)} onReject={(reason) => onDecide(a, false, reason)} />
        ))}
      </Stack>
    </Group>
  );
}

/** Claude's Markdown (lists, tables, code). Raw HTML is not rendered; links inside the platform stay in the app. */
function Markdown({ text }: { text: string }) {
  return (
    <div className="aqa-md" style={{ fontSize: 14, lineHeight: 1.55, wordBreak: 'break-word' }}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) =>
            href?.startsWith('/') ? (
              <Anchor component={Link} to={href} size="sm">{children}</Anchor>
            ) : (
              <Anchor href={href} target="_blank" rel="noopener noreferrer" size="sm">{children}</Anchor>
            ),
          table: ({ children }) => (
            <Table.ScrollContainer minWidth={400}>
              <Table withTableBorder withColumnBorders striped fz="sm" my="xs">{children}</Table>
            </Table.ScrollContainer>
          ),
          thead: ({ children }) => <Table.Thead>{children}</Table.Thead>,
          tbody: ({ children }) => <Table.Tbody>{children}</Table.Tbody>,
          tr: ({ children }) => <Table.Tr>{children}</Table.Tr>,
          th: ({ children }) => <Table.Th>{children}</Table.Th>,
          td: ({ children }) => <Table.Td>{children}</Table.Td>,
          code: ({ className, children }) =>
            /language-/.test(className ?? '') || String(children).includes('\n') ? (
              <Code block my="xs" style={{ whiteSpace: 'pre-wrap' }}>{String(children).replace(/\n$/, '')}</Code>
            ) : (
              <Code>{children}</Code>
            ),
          pre: ({ children }) => <>{children}</>,
          p: ({ children }) => <Text size="sm" component="p" my={6}>{children}</Text>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

