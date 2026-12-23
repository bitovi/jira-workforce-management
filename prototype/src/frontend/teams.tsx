import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  CodeBlock,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  User,
  UserGroup,
  UserPicker,
} from '@forge/react';
import { router } from '@forge/bridge';
import { call, errorText, sleep, when, type ConnectedTeam, type Issue, type LogEntry, type RoleRequest, type Whoami } from './api';

interface TeamRow {
  team: ConnectedTeam;
  members: string[] | null;
  membersError: string | null;
  openRequests: number;
  epics: Issue[];
}

interface TeamView {
  team: ConnectedTeam;
  members: string[];
  membersError: string | null;
  requests: RoleRequest[];
  epics: Issue[];
  epicsError: string | null;
  log: LogEntry[];
  me: { accountId: string; admin: boolean; member: boolean };
  appAccountId: string;
}

type FillStatus = 'filled' | 'pending' | 'failed' | 'unconfirmed';
interface FillResult {
  status: FillStatus;
  request: RoleRequest;
  error?: string;
  offerRemovePlaceholder?: string;
}

const teamPage = (teamId: string) => `/jira/people/team/${teamId}`;
const EXPLORER = 'https://developer.atlassian.com/platform/atlassian-graphql-api/graphql/explorer/';

const addAppMutation = (teamId: string, cloudId: string, appAccountId: string) => `mutation AddWorkforceManagement {
  team @optIn(to: "Team") @optIn(to: "Team-members") {
    addMembers(input: {
      teamId: "ari:cloud:identity::team/${teamId}"
      scopeId: "ari:cloud:platform::site/${cloudId}"
      memberIds: ["${appAccountId}"]
    }) {
      success
      errors { message }
    }
  }
}`;

function ErrorMessage({ error }: { error: string | null }) {
  return error ? <SectionMessage appearance="error">{error}</SectionMessage> : null;
}

// ---------- create and connect ----------

function CreateTeamModal({ whoami, onClose, onCreated }: { whoami: Whoami; onClose: () => void; onCreated: (teamId: string) => void }) {
  const [name, setName] = useState('');
  const [placeholder, setPlaceholder] = useState<string | undefined>(whoami.settings.placeholderAccountId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [created, setCreated] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ team: ConnectedTeam | null; error: string | null; warnings: string[] }>('createTeam', { name, placeholderAccountId: placeholder });
      if (r.error) setError(r.error);
      setWarnings(r.warnings);
      if (r.team && !r.error) {
        if (r.warnings.length) setCreated(r.team.teamId);
        else onCreated(r.team.teamId);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <ModalHeader>
        <ModalTitle>Create an empty team</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Text>
            The app creates an invite-only Atlassian team with Placeholder and the app's own account, then adds you. Atlassian will show
            the team with 2 members before you join: Placeholder and the app.
          </Text>
          <Box>
            <Label labelFor="team-name">Team name</Label>
            <Textfield id="team-name" name="team-name" onChange={(e) => setName(e.target.value)} />
          </Box>
          <UserPicker
            label="Placeholder account"
            name="placeholder"
            defaultValue={whoami.settings.placeholderAccountId}
            description="Stands in until real people fill the team's roles."
            onChange={(u) => setPlaceholder(u?.id || undefined)}
          />
          <ErrorMessage error={error} />
          {warnings.map((w) => (
            <SectionMessage key={w} appearance="warning">
              {w}
            </SectionMessage>
          ))}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <ButtonGroup>
          <Button appearance="subtle" onClick={onClose}>
            Close
          </Button>
          {created ? (
            <Button appearance="primary" onClick={() => onCreated(created)}>
              Open the team
            </Button>
          ) : (
            <Button appearance="primary" isDisabled={busy || !name.trim()} onClick={create}>
              {busy ? 'Creating…' : 'Create'}
            </Button>
          )}
        </ButtonGroup>
      </ModalFooter>
    </Modal>
  );
}

type ConnectResult =
  | { status: 'connected'; team: ConnectedTeam }
  | { status: 'needsApp'; teamId: string; name: string; appAccountId: string; cloudId: string };

function ConnectModal({ onClose, onConnected }: { onClose: () => void; onConnected: (teamId: string) => void }) {
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsApp, setNeedsApp] = useState<Extract<ConnectResult, { status: 'needsApp' }> | null>(null);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await call<ConnectResult>('connectTeam', { teamRef: ref });
      if (r.status === 'connected') onConnected(r.team.teamId);
      else setNeedsApp(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} width="large">
      <ModalHeader>
        <ModalTitle>Connect a team</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Text>
            Paste the link to an Atlassian team's page, or its ID. You must be on the team. Teams whose members come from your
            organization's directory can't be connected.
          </Text>
          <Box>
            <Label labelFor="team-ref">Team link or ID</Label>
            <Textfield id="team-ref" name="team-ref" onChange={(e) => setRef(e.target.value)} />
          </Box>
          <ErrorMessage error={error} />
          {needsApp && (
            <SectionMessage appearance="information" title={`Add Workforce management to ${needsApp.name}`}>
              <Stack space="space.100">
                <Text>
                  The app makes every change to the team as itself, so its account must be a member. Atlassian's Add people picker
                  doesn't list apps, so add it with this request in Atlassian's GraphQL explorer, signed in as yourself:
                </Text>
                <CodeBlock language="graphql" text={addAppMutation(needsApp.teamId, needsApp.cloudId, needsApp.appAccountId)} />
                <Inline space="space.100">
                  <Link href={EXPLORER} openNewTab>
                    Open the GraphQL explorer
                  </Link>
                  <Button appearance="subtle" onClick={() => router.open(teamPage(needsApp.teamId))}>
                    Open the team's page
                  </Button>
                </Inline>
                <Text>The app will appear on the team as a member named Workforce management. Then press Check again.</Text>
              </Stack>
            </SectionMessage>
          )}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <ButtonGroup>
          <Button appearance="subtle" onClick={onClose}>
            Close
          </Button>
          <Button appearance="primary" isDisabled={busy || !ref.trim()} onClick={connect}>
            {busy ? 'Checking…' : needsApp ? 'Check again' : 'Connect'}
          </Button>
        </ButtonGroup>
      </ModalFooter>
    </Modal>
  );
}

// ---------- team list ----------

function TeamList({ whoami, onOpen }: { whoami: Whoami; onOpen: (teamId: string) => void }) {
  const [rows, setRows] = useState<TeamRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<'create' | 'connect' | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await call<TeamRow[]>('listTeams'));
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const people = (row: TeamRow) =>
    row.members === null ? (
      <Text>Couldn't read: {row.membersError}</Text>
    ) : (
      <UserGroup>
        {row.members
          .filter((m) => m !== whoami.appAccountId)
          .map((m) => (
            <User key={m} accountId={m} />
          ))}
      </UserGroup>
    );

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center">
        <Heading size="large">Teams</Heading>
        <ButtonGroup>
          <Button appearance="primary" onClick={() => setModal('create')}>
            Create empty team
          </Button>
          <Button onClick={() => setModal('connect')}>Connect a team</Button>
        </ButtonGroup>
      </Inline>
      <ErrorMessage error={error} />
      {rows === null ? (
        <Spinner />
      ) : (
        <DynamicTable
          head={{
            cells: [
              { key: 'name', content: 'Team' },
              { key: 'open', content: 'Open requests' },
              { key: 'members', content: 'Members' },
              { key: 'epics', content: 'Epics' },
            ],
          }}
          rows={rows.map((row) => ({
            key: row.team.teamId,
            cells: [
              {
                key: 'name',
                content: (
                  <Button appearance="subtle" onClick={() => onOpen(row.team.teamId)}>
                    {row.team.name}
                  </Button>
                ),
              },
              { key: 'open', content: String(row.openRequests) },
              { key: 'members', content: people(row) },
              {
                key: 'epics',
                content: row.epics.length ? (
                  <Text>
                    {row.epics.slice(0, 5).map((e, i) => (
                      <React.Fragment key={e.key}>
                        {i ? ', ' : ''}
                        <Link href={`/browse/${e.key}`}>{e.key}</Link>
                      </React.Fragment>
                    ))}
                    {row.epics.length > 5 ? ` and ${row.epics.length - 5} more` : ''}
                  </Text>
                ) : (
                  'None'
                ),
              },
            ],
          }))}
          emptyView={<Text>No teams yet. Create an empty team or connect one.</Text>}
        />
      )}
      <ModalTransition>
        {modal === 'create' && <CreateTeamModal whoami={whoami} onClose={() => setModal(null)} onCreated={onOpen} />}
        {modal === 'connect' && <ConnectModal onClose={() => setModal(null)} onConnected={onOpen} />}
      </ModalTransition>
    </Stack>
  );
}

// ---------- one team ----------

function RequestForm({ teamId, onDone }: { teamId: string; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Text fields are uncontrolled (controlled values drop keystrokes over the bridge), so a new key clears them.
  const [formKey, setFormKey] = useState(0);
  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      await call('openRequest', { teamId, roleTitle: title, notes });
      setTitle('');
      setNotes('');
      setFormKey((k) => k + 1);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box key={formKey} padding="space.150" backgroundColor="color.background.neutral.subtle" xcss={{ borderRadius: 'border.radius' }}>
      <Stack space="space.100">
        <Heading size="small">Request a role</Heading>
        <Box>
          <Label labelFor="role-title">Role title</Label>
          <Textfield id="role-title" name="role-title" onChange={(e) => setTitle(e.target.value)} />
        </Box>
        <Box>
          <Label labelFor="role-notes">Notes</Label>
          <TextArea id="role-notes" name="role-notes" onChange={(e) => setNotes(e.target.value)} />
        </Box>
        <ErrorMessage error={error} />
        <Box>
          <Button appearance="primary" isDisabled={busy || !title.trim()} onClick={open}>
            {busy ? 'Opening…' : 'Open request'}
          </Button>
        </Box>
      </Stack>
    </Box>
  );
}

function OpenRequest({
  r,
  view,
  onChanged,
}: {
  r: RoleRequest;
  view: TeamView;
  onChanged: (message?: { appearance: 'success' | 'warning' | 'error'; text: string; removePlaceholder?: string }) => void;
}) {
  const [person, setPerson] = useState<string | undefined>();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(r.roleTitle);
  const [notes, setNotes] = useState(r.notes);
  const canChange = view.me.member || view.me.admin;
  const isRequester = r.requestedBy === view.me.accountId;

  const fill = async () => {
    setBusy('Asking Atlassian to add the person…');
    setError(null);
    try {
      let result = await call<FillResult>('fillRequest', { teamId: r.teamId, requestId: r.id, accountId: person });
      while (result.status === 'pending') {
        setBusy('Waiting for Atlassian to show the person on the team (up to 60 seconds)…');
        await sleep(500);
        result = await call<FillResult>('confirmFill', { teamId: r.teamId, requestId: r.id });
      }
      if (result.status === 'filled') {
        onChanged({ appearance: 'success', text: `Filled "${r.roleTitle}".`, removePlaceholder: result.offerRemovePlaceholder });
      } else {
        setError(result.error ?? 'The request is still Open.');
        onChanged();
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const act = async (key: string, payload: Record<string, unknown>) => {
    setBusy('Saving…');
    setError(null);
    try {
      await call(key, { teamId: r.teamId, requestId: r.id, ...payload });
      setEditing(false);
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Box padding="space.150" xcss={{ borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'border.radius' }}>
      <Stack space="space.100">
        {editing ? (
          <Stack space="space.100">
            <Textfield name="edit-title" defaultValue={r.roleTitle} onChange={(e) => setTitle(e.target.value)} />
            <TextArea name="edit-notes" defaultValue={r.notes} onChange={(e) => setNotes(e.target.value)} />
            <ButtonGroup>
              <Button appearance="primary" isDisabled={!!busy} onClick={() => act('editRequest', { roleTitle: title, notes })}>
                Save
              </Button>
              <Button appearance="subtle" onClick={() => setEditing(false)}>
                Cancel editing
              </Button>
            </ButtonGroup>
          </Stack>
        ) : (
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center">
              <Heading size="xsmall">{r.roleTitle}</Heading>
              <Lozenge appearance="inprogress">Open</Lozenge>
            </Inline>
            {r.notes ? <Text>{r.notes}</Text> : null}
            <Text>
              Requested by <User accountId={r.requestedBy} /> · {when(r.createdAt)}
            </Text>
          </Stack>
        )}
        {canChange && !editing && (
          <Inline space="space.100" alignBlock="end" shouldWrap>
            <Box xcss={{ width: '280px' }}>
              <UserPicker label="Filled by" name={`fill-${r.id}`} onChange={(u) => setPerson(u?.id || undefined)} />
            </Box>
            <Button appearance="primary" isDisabled={!person || !!busy} onClick={fill}>
              Fill
            </Button>
          </Inline>
        )}
        {!editing && (canChange || isRequester) && (
          <ButtonGroup>
            {(isRequester || view.me.admin) && (
              <Button appearance="subtle" isDisabled={!!busy} onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            <Button appearance="subtle" isDisabled={!!busy} onClick={() => act('cancelRequest', {})}>
              Cancel request
            </Button>
          </ButtonGroup>
        )}
        {busy && (
          <Inline space="space.100" alignBlock="center">
            <Spinner size="small" />
            <Text>{busy}</Text>
          </Inline>
        )}
        <ErrorMessage error={error} />
      </Stack>
    </Box>
  );
}

function EpicPicker({ teamId, onAssigned }: { teamId: string; onAssigned: () => void }) {
  const [options, setOptions] = useState<{ label: string; value: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const search = useCallback(async (text?: string) => {
    setLoading(true);
    try {
      const epics = await call<Issue[]>('searchEpics', { text });
      setOptions(epics.map((e) => ({ label: `${e.key} ${e.summary}`, value: e.key })));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    search();
  }, [search]);

  const assign = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ ok: boolean; error: string | null; searchable: boolean }>('assignEpic', { teamId, issueKey: picked });
      setNote(null);
      if (!r.ok) setError(r.error);
      else {
        if (!r.searchable) setNote(`${picked} now has this team. Jira's search can take a little longer to list it here; press Refresh.`);
        onAssigned();
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="end">
        <Box xcss={{ width: '420px' }}>
          <Label labelFor="epic">Assign this team to an epic</Label>
          <Select
            inputId="epic"
            options={options}
            isLoading={loading}
            placeholder="Search epics"
            onInputChange={(text: string) => {
              if (text.length > 1) search(text);
            }}
            onChange={(o: { value: string } | null) => setPicked(o?.value ?? null)}
          />
        </Box>
        <Button appearance="primary" isDisabled={!picked || busy} onClick={assign}>
          {busy ? 'Assigning…' : 'Assign'}
        </Button>
      </Inline>
      {note && <SectionMessage appearance="information">{note}</SectionMessage>}
      <ErrorMessage error={error} />
    </Stack>
  );
}

function Team({ teamId, onBack }: { teamId: string; onBack: () => void }) {
  const [view, setView] = useState<TeamView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ appearance: 'success' | 'warning' | 'error'; text: string; removePlaceholder?: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await call<TeamView>('getTeam', { teamId }));
    } catch (e) {
      setError(errorText(e));
    }
  }, [teamId]);
  useEffect(() => {
    load();
  }, [load]);

  const remove = async (accountId: string) => {
    setRemoving(accountId);
    setMessage(null);
    try {
      const r = await call<{ status: string; error?: string }>('removeMember', { teamId, accountId });
      setMessage(
        r.status === 'removed'
          ? { appearance: 'success', text: 'Removed.' }
          : { appearance: r.status === 'failed' ? 'error' : 'warning', text: r.error ?? r.status },
      );
    } catch (e) {
      setMessage({ appearance: 'error', text: errorText(e) });
    } finally {
      setRemoving(null);
      await load();
    }
  };

  if (!view) {
    return (
      <Stack space="space.200">
        <Box>
          <Button appearance="subtle" onClick={onBack}>
            ← All teams
          </Button>
        </Box>
        {error ? <ErrorMessage error={error} /> : <Spinner />}
      </Stack>
    );
  }

  const canChange = view.me.member || view.me.admin;
  const open = view.requests.filter((r) => r.status === 'Open');
  const closed = view.requests.filter((r) => r.status !== 'Open');
  const placeholder = view.team.placeholderAccountId;

  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="center">
        <Inline space="space.100" alignBlock="center">
          <Button appearance="subtle" onClick={onBack}>
            ← All teams
          </Button>
          <Heading size="large">{view.team.name}</Heading>
        </Inline>
        <ButtonGroup>
          <Button onClick={() => router.open(teamPage(view.team.teamId))}>Open in Atlassian</Button>
          <Button appearance="subtle" onClick={load}>
            Refresh
          </Button>
        </ButtonGroup>
      </Inline>
      {!canChange && (
        <SectionMessage appearance="information">
          You can see this team, but only its members and app admins can change it.
        </SectionMessage>
      )}
      {message && (
        <SectionMessage appearance={message.appearance}>
          <Stack space="space.100">
            <Text>{message.text}</Text>
            {message.removePlaceholder && (
              <Inline space="space.100" alignBlock="center">
                <Text>
                  <User accountId={message.removePlaceholder} /> (Placeholder) is still on the team.
                </Text>
                <Button isDisabled={!!removing} onClick={() => remove(message.removePlaceholder!)}>
                  Remove Placeholder
                </Button>
              </Inline>
            )}
          </Stack>
        </SectionMessage>
      )}

      <Stack space="space.100">
        <Heading size="medium">Members</Heading>
        <ErrorMessage error={view.membersError} />
        {view.members.map((m) => (
          <Inline key={m} space="space.100" alignBlock="center">
            <User accountId={m} />
            {m === view.appAccountId && <Lozenge>the app</Lozenge>}
            {m === placeholder && <Lozenge appearance="moved">Placeholder</Lozenge>}
            {canChange && m !== view.appAccountId && (
              <Button appearance="subtle" spacing="compact" isDisabled={!!removing} onClick={() => remove(m)}>
                {removing === m ? 'Removing…' : 'Remove'}
              </Button>
            )}
          </Inline>
        ))}
      </Stack>

      <Stack space="space.150">
        <Heading size="medium">Open requests</Heading>
        {open.length === 0 && <Text>No open requests.</Text>}
        {open.map((r) => (
          <OpenRequest
            key={r.id}
            r={r}
            view={view}
            onChanged={(m) => {
              if (m) setMessage(m);
              load();
            }}
          />
        ))}
        {canChange && <RequestForm teamId={teamId} onDone={load} />}
      </Stack>

      {closed.length > 0 && (
        <Stack space="space.100">
          <Heading size="medium">Filled and cancelled</Heading>
          {closed.map((r) => (
            <Text key={r.id}>
              <Lozenge appearance={r.status === 'Filled' ? 'success' : 'default'}>{r.status}</Lozenge> {r.roleTitle}
              {r.status === 'Filled' && r.filledWith && r.filledBy ? (
                <>
                  {' '}
                  · <User accountId={r.filledWith} /> added by <User accountId={r.filledBy} /> · {when(r.filledAt)}
                </>
              ) : null}
              {r.status === 'Cancelled' && r.cancelledBy ? (
                <>
                  {' '}
                  · cancelled by <User accountId={r.cancelledBy} /> · {when(r.cancelledAt)}
                </>
              ) : null}
            </Text>
          ))}
        </Stack>
      )}

      <Stack space="space.100">
        <Heading size="medium">Epics</Heading>
        <ErrorMessage error={view.epicsError} />
        {view.epics.length === 0 ? (
          <Text>No epics have this team yet.</Text>
        ) : (
          view.epics.map((e) => (
            <Text key={e.key}>
              <Link href={`/browse/${e.key}`}>{e.key}</Link> {e.summary} {e.status ? `· ${e.status}` : ''}
            </Text>
          ))
        )}
        {canChange && <EpicPicker teamId={teamId} onAssigned={load} />}
      </Stack>

      <Stack space="space.100">
        <Heading size="medium">Activity</Heading>
        <DynamicTable
          head={{
            cells: [
              { key: 'when', content: 'When' },
              { key: 'who', content: 'By' },
              { key: 'what', content: 'What' },
              { key: 'person', content: 'Person' },
              { key: 'result', content: 'Atlassian said' },
            ],
          }}
          rows={view.log.map((e) => ({
            key: e.id,
            cells: [
              { key: 'when', content: when(e.timestamp) },
              { key: 'who', content: <User accountId={e.actorAccountId} /> },
              { key: 'what', content: e.action },
              { key: 'person', content: e.targetAccountId ? <User accountId={e.targetAccountId} /> : '' },
              { key: 'result', content: e.traceId ? `${e.result} (trace ${e.traceId})` : e.result },
            ],
          }))}
          rowsPerPage={20}
          emptyView={<Text>No changes yet.</Text>}
        />
      </Stack>
    </Stack>
  );
}

function App() {
  const [whoami, setWhoami] = useState<Whoami | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [teamId, setTeamId] = useState<string | null>(null);

  useEffect(() => {
    call<Whoami>('whoami').then(setWhoami, (e) => setError(errorText(e)));
  }, []);

  if (!whoami) return error ? <ErrorMessage error={error} /> : <Spinner />;
  return teamId ? <Team teamId={teamId} onBack={() => setTeamId(null)} /> : <TeamList whoami={whoami} onOpen={setTeamId} />;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
