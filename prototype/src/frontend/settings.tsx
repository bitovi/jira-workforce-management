import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
  CodeBlock,
  DynamicTable,
  Heading,
  Label,
  Modal,
  ModalBody,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  User,
  UserPicker,
} from '@forge/react';
import { call, errorText, when, type ConnectedTeam, type Whoami } from './api';

interface TeamRow {
  team: ConnectedTeam;
}

function Settings({ whoami, onSaved }: { whoami: Whoami; onSaved: () => void }) {
  const [placeholder, setPlaceholder] = useState(whoami.settings.placeholderAccountId);
  const [allowed, setAllowed] = useState(whoami.settings.allowedCloudIds.join('\n'));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await call('saveSettings', { placeholderAccountId: placeholder, allowedCloudIds: allowed });
      setMessage({ ok: true, text: 'Saved.' });
      onSaved();
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.150">
      <Heading size="medium">Settings</Heading>
      <UserPicker
        label="Default Placeholder account"
        name="placeholder"
        defaultValue={whoami.settings.placeholderAccountId}
        description="Offered when someone creates an empty team."
        onChange={(u) => setPlaceholder(u?.id || undefined)}
      />
      <Box>
        <Label labelFor="allowed">Allowed sites (cloud IDs, one per line)</Label>
        <TextArea id="allowed" name="allowed" defaultValue={whoami.settings.allowedCloudIds.join('\n')} onChange={(e) => setAllowed(e.target.value)} />
        <Text>Leave empty to allow changes on any site the app is installed on. This site is {whoami.cloudId}.</Text>
      </Box>
      {message && <SectionMessage appearance={message.ok ? 'success' : 'error'}>{message.text}</SectionMessage>}
      <Box>
        <Button appearance="primary" isDisabled={busy} onClick={save}>
          Save settings
        </Button>
      </Box>
    </Stack>
  );
}

function ConnectedTeams() {
  const [rows, setRows] = useState<TeamRow[] | null>(null);
  const [removeApp, setRemoveApp] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await call<TeamRow[]>('listTeams'));
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) });
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const disconnect = async (team: ConnectedTeam) => {
    setBusy(team.teamId);
    setMessage(null);
    try {
      const r = await call<{ result: string }>('disconnectTeam', { teamId: team.teamId, removeApp });
      setMessage({ ok: r.result.startsWith('OK'), text: `Disconnected ${team.name}: ${r.result}` });
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) });
    } finally {
      setBusy(null);
      await load();
    }
  };

  return (
    <Stack space="space.150">
      <Heading size="medium">Connected teams</Heading>
      <Text>
        Disconnecting stops the app from managing a team. Its requests and activity stay in the app's storage. The team itself is never
        deleted.
      </Text>
      <Checkbox
        name="remove-app"
        label="Also remove the app's account from the team"
        isChecked={removeApp}
        onChange={(e) => setRemoveApp(!!e.target.checked)}
      />
      {message && <SectionMessage appearance={message.ok ? 'success' : 'warning'}>{message.text}</SectionMessage>}
      {rows === null ? (
        <Spinner />
      ) : (
        <DynamicTable
          head={{
            cells: [
              { key: 'name', content: 'Team' },
              { key: 'by', content: 'Connected by' },
              { key: 'at', content: 'When' },
              { key: 'how', content: 'How' },
              { key: 'action', content: '' },
            ],
          }}
          rows={rows.map(({ team }) => ({
            key: team.teamId,
            cells: [
              { key: 'name', content: team.name },
              { key: 'by', content: <User accountId={team.connectedBy} /> },
              { key: 'at', content: when(team.connectedAt) },
              { key: 'how', content: team.createdByApp ? 'Created by the app' : 'Connected' },
              {
                key: 'action',
                content: (
                  <Button appearance="warning" isDisabled={!!busy} onClick={() => disconnect(team)}>
                    {busy === team.teamId ? 'Disconnecting…' : 'Disconnect'}
                  </Button>
                ),
              },
            ],
          }))}
          emptyView={<Text>No connected teams.</Text>}
        />
      )}
    </Stack>
  );
}

function ExportLog() {
  const [csv, setCsv] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Stack space="space.100">
      <Heading size="medium">Activity log</Heading>
      <Box>
        <Button
          onClick={async () => {
            setError(null);
            try {
              setCsv(await call<string>('exportLogCsv'));
            } catch (e) {
              setError(errorText(e));
            }
          }}
        >
          Export as CSV
        </Button>
      </Box>
      {error && <SectionMessage appearance="error">{error}</SectionMessage>}
      <ModalTransition>
        {csv !== null && (
          <Modal onClose={() => setCsv(null)} width="x-large">
            <ModalHeader>
              <ModalTitle>Activity log (CSV)</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>Copy this into a .csv file.</Text>
              <CodeBlock language="text" text={csv} />
            </ModalBody>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
}

function App() {
  const [whoami, setWhoami] = useState<Whoami | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => call<Whoami>('whoami').then(setWhoami, (e) => setError(errorText(e))), []);
  useEffect(() => {
    load();
  }, [load]);

  if (!whoami) return error ? <SectionMessage appearance="error">{error}</SectionMessage> : <Spinner />;
  if (!whoami.admin) return <SectionMessage appearance="warning">Only Jira admins can change these settings.</SectionMessage>;
  return (
    <Stack space="space.400">
      <Settings whoami={whoami} onSaved={load} />
      <ConnectedTeams />
      <ExportLog />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
