import { Alert, Badge, Button, Code, Group, List, Paper, Stack, Table, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { IntegrationStatus } from '@aqa/shared';
import { get, notifyError } from '../api';
import { Section, fmtDate } from '../components/common';

export function SettingsPage() {
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => get('/api/config') });
  const [live, setLive] = useState<IntegrationStatus[] | null>(null);
  const [checking, setChecking] = useState(false);
  const status = useQuery<IntegrationStatus[]>({ queryKey: ['status'], queryFn: () => get('/api/status') });
  const audit = useQuery({ queryKey: ['audit'], queryFn: () => get('/api/audit?limit=100') });
  const rows = live ?? status.data ?? [];
  const c = cfg.data;
  return (
    <Stack>
      <Title order={2}>Settings &amp; Status</Title>
      <Section
        title="Integrations"
        right={
          <Button size="xs" loading={checking} onClick={async () => {
            setChecking(true);
            try {
              setLive(await get('/api/status?live=1'));
            } catch (e) {
              notifyError(e);
            } finally {
              setChecking(false);
            }
          }}>
            Run live connection check
          </Button>
        }
      >
        <Stack>
          {rows.map((r) => (
            <Paper key={r.name} withBorder p="sm">
              <Group>
                <Badge color={r.ok === true ? 'teal' : r.ok === false ? 'red' : 'gray'}>{r.ok === true ? 'OK' : r.ok === false ? 'FAILED' : r.configured ? 'NOT CHECKED' : 'NOT CONFIGURED'}</Badge>
                <Text fw={600}>{r.name}</Text>
                <Text size="sm" c="dimmed">{r.mode}</Text>
              </Group>
              <Text size="sm" mt={4}>{r.detail}</Text>
              {r.missing.length > 0 && <Text size="sm" c="red">Missing: {r.missing.join(', ')}</Text>}
            </Paper>
          ))}
          {!live && <Text size="xs" c="dimmed">Status above is from configuration only. A live check calls Azure DevOps (read-only), the AI provider and inspects the regression framework.</Text>}
        </Stack>
      </Section>
      {c && (
        <Section title="Configuration (secrets are never shown)">
          <List size="sm" spacing={4}>
            <List.Item>Azure DevOps: {c.azure.orgUrl ?? '—'} / {c.azure.project ?? '—'} · PAT {c.azure.patConfigured ? 'configured' : 'missing'} · writes {c.azure.writeEnabled ? 'enabled (approval-gated)' : 'disabled (read-only)'} · default plan {c.azure.defaultTestPlanId ?? '—'} · ID prefixes {c.azure.workItemPrefixes.join(', ')}</List.Item>
            <List.Item>AI: {c.ai.provider} (requested {c.ai.requestedProvider}) · model {c.ai.model} · effort {c.ai.effort} · API key {c.ai.apiKeyConfigured ? 'configured' : 'missing'} · screenshots to AI {c.ai.sendScreenshots ? 'on' : 'off'}</List.Item>
            <List.Item>Regression framework: <Code>{c.regression.projectPath ?? 'not set'}</Code> · promotion {c.regression.allowPromotion ? 'enabled' : 'disabled'} · allowed environments {c.regression.allowedEnvs.join(', ')} · UAT hosts {c.regression.uatAllowedHosts.join(', ') || 'none (execution blocked)'}</List.Item>
            <List.Item>Server: {c.server.host}:{c.server.port} · API token {c.server.apiTokenRequired ? 'required' : 'not required (loopback only)'}</List.Item>
          </List>
          <Alert mt="sm" color="blue">Configuration is changed in the <Code>.env</Code> file of the platform and takes effect after a restart. See docs/SETUP.md.</Alert>
        </Section>
      )}
      <Section title="Audit log (latest 100)">
        <Table striped>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>When</Table.Th>
              <Table.Th>Who</Table.Th>
              <Table.Th>Action</Table.Th>
              <Table.Th>Entity</Table.Th>
              <Table.Th>Details</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {(audit.data ?? []).map((a: any) => (
              <Table.Tr key={a.id}>
                <Table.Td><Text size="xs">{fmtDate(a.createdAt)}</Text></Table.Td>
                <Table.Td>{a.actor}</Table.Td>
                <Table.Td>{a.action}</Table.Td>
                <Table.Td>{a.entityType} {a.entityId}</Table.Td>
                <Table.Td maw={480}><Text size="xs" lineClamp={2}>{a.details ? JSON.stringify(a.details) : ''}</Text></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Section>
    </Stack>
  );
}
