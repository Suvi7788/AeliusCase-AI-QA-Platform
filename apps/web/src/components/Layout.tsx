import { AppShell, Badge, Burger, Group, NavLink, Text, TextInput, Tooltip, Stack, PasswordInput } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { NavLink as RouterLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  IconLayoutDashboard,
  IconListSearch,
  IconChecklist,
  IconCode,
  IconPlayerPlay,
  IconBrain,
  IconReportAnalytics,
  IconMessageChatbot,
  IconSettings,
  IconListDetails,
  IconUser,
} from '@tabler/icons-react';
import { get, reviewer, apiToken } from '../api';
import { TODO_STAGES, useAcceptedFixes } from './fixes';

const NAV = [
  { to: '/', label: 'Dashboard', icon: IconLayoutDashboard },
  { to: '/stories', label: 'User Story Testing', icon: IconListSearch },
  { to: '/test-cases', label: 'Test Case Management', icon: IconChecklist },
  { to: '/automation', label: 'Automation Management', icon: IconCode },
  { to: '/executions', label: 'Run Tests', icon: IconPlayerPlay },
  { to: '/results', label: 'Execution Centre', icon: IconListDetails },
  { to: '/analysis', label: 'AI Analysis', icon: IconBrain },
  { to: '/assistant', label: 'AI QA Assistant', icon: IconMessageChatbot },
  { to: '/reports', label: 'Reports', icon: IconReportAnalytics },
  { to: '/settings', label: 'Settings & Status', icon: IconSettings },
];

export function Layout() {
  const [opened, { toggle }] = useDisclosure();
  const location = useLocation();
  const acceptedFixes = useAcceptedFixes();
  const fixTodo = (acceptedFixes.data ?? []).filter((x) => TODO_STAGES.includes(x.stage)).length;
  const [name, setName] = useState(reviewer.get());
  const [token, setToken] = useState(apiToken.get());
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => get('/api/config') });
  const c = cfg.data;

  return (
    <AppShell header={{ height: 60 }} navbar={{ width: 250, breakpoint: 'sm', collapsed: { mobile: !opened } }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group>
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" />
            <Text fw={700} size="lg">
              AeliusCase <Text span c="indigo" inherit>AI QA Platform</Text>
            </Text>
          </Group>
          <Group gap="xs">
            {c && (
              <>
                <Tooltip label={c.azure.missing.length ? `Missing: ${c.azure.missing.join(', ')}` : c.azure.writeEnabled ? 'Writes allowed after approval' : 'Read-only'}>
                  <Badge color={c.azure.missing.length ? 'gray' : c.azure.writeEnabled ? 'indigo' : 'blue'} variant="light">
                    Azure DevOps: {c.azure.missing.length ? 'not configured' : c.azure.writeEnabled ? 'read+write' : 'read-only'}
                  </Badge>
                </Tooltip>
                <Badge color={c.ai.provider === 'mock' ? 'orange' : 'grape'} variant={c.ai.provider === 'mock' ? 'filled' : 'light'}>
                  AI: {c.ai.provider === 'mock' ? 'MOCK' : `${c.ai.provider} · ${c.ai.model}`}
                </Badge>
              </>
            )}
            <TextInput
              size="xs"
              w={180}
              placeholder="Your name (reviewer)"
              leftSection={<IconUser size={14} />}
              value={name}
              error={!name}
              onChange={(e) => {
                setName(e.currentTarget.value);
                reviewer.set(e.currentTarget.value);
              }}
            />
            {c?.server.apiTokenRequired && (
              <PasswordInput
                size="xs"
                w={150}
                placeholder="API token"
                value={token}
                onChange={(e) => {
                  setToken(e.currentTarget.value);
                  apiToken.set(e.currentTarget.value);
                }}
              />
            )}
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="xs">
        <Stack gap={2}>
          {NAV.map((n) => (
            <NavLink
              rightSection={n.to === '/automation' && fixTodo > 0 ? <Tooltip label={`${fixTodo} accepted script fix(es) need a next step`}><Badge size="sm" color="orange" circle>{fixTodo}</Badge></Tooltip> : undefined}
              key={n.to}
              component={RouterLink}
              to={n.to}
              label={n.label}
              leftSection={<n.icon size={18} />}
              active={n.to === '/' ? location.pathname === '/' : location.pathname.startsWith(n.to)}
            />
          ))}
        </Stack>
      </AppShell.Navbar>
      <AppShell.Main bg="var(--mantine-color-gray-0)">
        <Outlet />
      </AppShell.Main>
    </AppShell>
  );
}
