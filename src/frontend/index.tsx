import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  CodeBlock,
  Heading,
  Inline,
  Label,
  Lozenge,
  Modal,
  ModalBody,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';

/** `invoke` returns the bare body unless metadata is requested, which this app never does. */
const call = <T,>(key: string, payload?: Record<string, unknown> | object) =>
  invoke(key, payload as Record<string, unknown>) as Promise<T>;

type Outcome = 'WORKS' | 'SCOPE_BLOCKED' | 'AUTH_BLOCKED' | 'PERMISSION_DENIED' | 'BAD_QUERY' | 'INCONCLUSIVE';
type AccountName = 'Admin' | 'Manager' | 'Outsider' | 'Candidate' | 'Placeholder';
const ACCOUNT_NAMES: AccountName[] = ['Admin', 'Manager', 'Outsider', 'Candidate', 'Placeholder'];

interface Setup {
  accounts: Partial<Record<AccountName, string>>;
  spaceKey?: string;
  manualTeamId?: string;
  placeholderTeamId?: string;
  siteLabel?: string;
}

interface Summary {
  key: string;
  ranBy: string;
  calledAs: string;
  outcome: Outcome;
  passed: boolean | null;
  startedAt: string;
  durationMs: number;
  notes: string;
  steps: { name: string; outcome: Outcome; detail: string; info?: boolean }[];
}

interface Part {
  key: string;
  title: string;
  roles: string[];
  calledAs: string;
  instructions: string | null;
  last: Summary[];
}

interface State {
  me: { accountId?: string; displayName?: string; roles: string[] };
  siteAllowed: boolean;
  allowedConfigured: boolean;
  setup: Setup;
  tests: { id: string; question: string; signedInAs: string; mustPass: string; parts: Part[] }[];
}

interface CleanupReport {
  cleared: string[];
  deleted: string[];
  failed: { item: string; reason: string }[];
  leftBehind: string[];
  done: boolean;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const APPEARANCE: Record<Outcome, 'success' | 'removed' | 'moved' | 'inprogress' | 'default'> = {
  WORKS: 'success',
  SCOPE_BLOCKED: 'removed',
  AUTH_BLOCKED: 'removed',
  PERMISSION_DENIED: 'moved',
  BAD_QUERY: 'inprogress',
  INCONCLUSIVE: 'default',
};

const passText = (p: boolean | null) => (p === null ? 'records only' : p ? 'passed' : 'did not pass');

function SetupForm({ setup, onSaved }: { setup: Setup; onSaved: () => void }) {
  const [draft, setDraft] = useState<Setup>(setup);
  const [saving, setSaving] = useState(false);
  const text = (field: 'spaceKey' | 'manualTeamId' | 'placeholderTeamId' | 'siteLabel', label: string, placeholder: string) => (
    <Box>
      <Label labelFor={field}>{label}</Label>
      <Textfield
        id={field}
        name={field}
        placeholder={placeholder}
        defaultValue={setup[field] ?? ''}
        onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
      />
    </Box>
  );
  return (
    <Stack space="space.100">
      <Heading size="small">Setup</Heading>
      <Inline space="space.200" shouldWrap>
        {ACCOUNT_NAMES.map((name) => (
          <Box key={name} xcss={{ width: '220px' }}>
            <UserPicker
              label={name}
              name={name}
              defaultValue={setup.accounts[name]}
              onChange={(user) =>
                setDraft((d) => ({ ...d, accounts: { ...d.accounts, [name]: user?.id || undefined } }))
              }
            />
            <Label labelFor={`${name}-id`}>{name} account ID</Label>
            <Textfield
              id={`${name}-id`}
              name={`${name}-id`}
              isCompact
              placeholder="or paste an account ID"
              value={draft.accounts[name] ?? ''}
              onChange={(e) =>
                setDraft((d) => ({ ...d, accounts: { ...d.accounts, [name]: e.target.value.trim() || undefined } }))
              }
            />
          </Box>
        ))}
      </Inline>
      <Inline space="space.200" shouldWrap>
        {text('spaceKey', 'Jira space key', 'e.g. FEAS')}
        {text('manualTeamId', 'Test 1: team made by hand (ID)', 'Manager + Candidate')}
        {text('placeholderTeamId', 'Test 5 fallback: Placeholder-only team (ID)', 'optional')}
        {text('siteLabel', 'Site label', 'site 1 or site 2')}
      </Inline>
      <Box>
        <Button
          appearance="primary"
          isDisabled={saving}
          onClick={async () => {
            setSaving(true);
            await call('saveSetup', draft);
            setSaving(false);
            onSaved();
          }}
        >
          Save setup
        </Button>
      </Box>
    </Stack>
  );
}

function ResultLine({ r }: { r: Summary }) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState<string | null>(null);
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Lozenge appearance={APPEARANCE[r.outcome]} isBold>
          {r.outcome}
        </Lozenge>
        <Text>
          {passText(r.passed)} · ran by {r.ranBy} as {r.calledAs} · {new Date(r.startedAt).toLocaleString()} ·{' '}
          {(r.durationMs / 1000).toFixed(1)}s
        </Text>
        <Button
          appearance="subtle"
          onClick={async () => {
            if (!open && raw === null) setRaw(JSON.stringify(await call('getResult', { key: r.key }), null, 2));
            setOpen(!open);
          }}
        >
          {open ? 'Hide details' : 'Show details and raw responses'}
        </Button>
      </Inline>
      {open && (
        <Stack space="space.050">
          {r.steps.map((s, i) => (
            <Text key={i}>
              {s.outcome}
              {s.info ? ' (recorded only)' : ''}: {s.name}. {s.detail}
            </Text>
          ))}
          {r.notes
            .split('\n')
            .filter(Boolean)
            .map((n, i) => (
              <Text key={`n${i}`}>{n}</Text>
            ))}
          {raw === null ? <Spinner /> : <CodeBlock language="json" text={raw} />}
        </Stack>
      )}
    </Stack>
  );
}

function App() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<{ label: string; phase: string | null } | null>(null);
  const [exported, setExported] = useState<{ title: string; text: string } | null>(null);
  const [cleanup, setCleanup] = useState<CleanupReport | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await call<State>('getState'));
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const runPart = async (testId: string, part: string) => {
    const label = `Test ${testId} · ${part}`;
    setRunning({ label, phase: null });
    const { runId } = await call<{ runId: string }>('startRun', { testId, part });
    for (;;) {
      const r = await call<{ done: boolean; waitMs: number; phase: string | null }>('advance', { testId, part, runId });
      if (r.done) break;
      setRunning({ label, phase: r.phase });
      if (r.waitMs) await sleep(r.waitMs);
    }
  };

  const run = async (testId: string, parts: string[]) => {
    setError(null);
    try {
      for (const part of parts) await runPart(testId, part);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setRunning(null);
      await refresh();
    }
  };

  const doExport = async (format: 'json' | 'markdown') => {
    const { text } = await call<{ text: string }>('exportResults', { format });
    setExported({ title: format === 'json' ? 'Results (JSON)' : 'Results (Markdown)', text });
  };

  const doCleanup = async () => {
    setError(null);
    setRunning({ label: 'Clean up', phase: null });
    const passId = Date.now().toString(36);
    const total: CleanupReport = { cleared: [], deleted: [], failed: [], leftBehind: [], done: false };
    try {
      for (;;) {
        const r = await call<CleanupReport>('cleanup', { passId });
        total.cleared.push(...r.cleared);
        total.deleted.push(...r.deleted);
        total.failed.push(...r.failed);
        setRunning({ label: 'Clean up', phase: `${total.deleted.length} teams deleted so far` });
        if (r.done) {
          total.leftBehind = r.leftBehind;
          total.done = true;
          break;
        }
      }
      setCleanup(total);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setRunning(null);
      await refresh();
    }
  };

  if (!state) return error ? <SectionMessage appearance="error">{error}</SectionMessage> : <Spinner />;

  const roles = state.me.roles;
  return (
    <Stack space="space.300">
      <Text>
        Signed in as: {state.me.displayName ?? '(unknown)'} · {roles.length ? roles.join(' and ') : 'not one of the configured accounts'}
        {state.setup.siteLabel ? ` · ${state.setup.siteLabel}` : ''}
      </Text>
      {!state.siteAllowed && (
        <SectionMessage appearance="warning" title="Writes refused on this site">
          <Text>
            {state.allowedConfigured
              ? "This site's cloud ID is not in ALLOWED_CLOUD_IDS."
              : 'ALLOWED_CLOUD_IDS is not set. Run: npm run forge -- variables set ALLOWED_CLOUD_IDS <cloud id>'}
          </Text>
        </SectionMessage>
      )}
      {error && <SectionMessage appearance="error">{error}</SectionMessage>}
      {running && (
        <SectionMessage appearance="information" title={`Running ${running.label}`}>
          <Inline space="space.100" alignBlock="center">
            <Spinner />
            <Text>{running.phase ?? 'starting'}</Text>
          </Inline>
        </SectionMessage>
      )}

      <SetupForm setup={state.setup} onSaved={refresh} />

      <ButtonGroup>
        <Button onClick={() => doExport('json')}>Export results as JSON</Button>
        <Button onClick={() => doExport('markdown')}>Export results as Markdown</Button>
        <Button appearance="warning" isDisabled={!!running} onClick={doCleanup}>
          Clean up
        </Button>
        <Button appearance="subtle" onClick={refresh}>
          Refresh
        </Button>
      </ButtonGroup>

      {cleanup && (
        <SectionMessage appearance={cleanup.failed.length || cleanup.leftBehind.length ? 'warning' : 'success'} title="Clean-up report">
          <Text>Cleared Team field on: {cleanup.cleared.join(', ') || '(none)'}</Text>
          <Text>Deleted teams: {cleanup.deleted.join(', ') || '(none)'}</Text>
          {cleanup.failed.map((f, i) => (
            <Text key={i}>
              Failed: {f.item}: {f.reason}
            </Text>
          ))}
          <Text>Left behind: {cleanup.leftBehind.join('; ') || 'nothing'}</Text>
        </SectionMessage>
      )}

      {state.tests.map((t) => (
        <Stack key={t.id} space="space.100">
          <Heading size="small">
            {t.id}. {t.question}
          </Heading>
          <Text>
            Signed in as: {t.signedInAs} · Must pass for the product: {t.mustPass}
          </Text>
          {t.parts.length > 1 && t.id === '12' && (
            <Box>
              <Button isDisabled={!!running || !roles.length} onClick={() => run(t.id, t.parts.map((p) => p.key))}>
                Run tests 1 to 5 here
              </Button>
            </Box>
          )}
          {t.parts.map((p) => {
            const allowed = p.roles.some((r) => roles.includes(r));
            return (
              <Box key={p.key} padding="space.100" backgroundColor="color.background.neutral.subtle" xcss={{ borderRadius: 'border.radius' }}>
                <Stack space="space.100">
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Button appearance="primary" isDisabled={!!running || !allowed || !state.siteAllowed} onClick={() => run(t.id, [p.key])}>
                      Run
                    </Button>
                    <Text>
                      {p.key}: {p.title} ({p.roles.length ? `run as ${p.roles.join(' or ')}` : 'runs from the trigger'})
                    </Text>
                  </Inline>
                  {p.instructions && <Text>{p.instructions}</Text>}
                  {p.last.length === 0 ? <Text>Not run yet.</Text> : p.last.map((r) => <ResultLine key={r.key} r={r} />)}
                </Stack>
              </Box>
            );
          })}
        </Stack>
      ))}

      <ModalTransition>
        {exported && (
          <Modal onClose={() => setExported(null)} width="x-large">
            <ModalHeader>
              <ModalTitle>{exported.title}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>Copy this into the repo. Account IDs are replaced by names; emails are removed.</Text>
              <CodeBlock language={exported.title.includes('JSON') ? 'json' : 'markdown'} text={exported.text} />
            </ModalBody>
          </Modal>
        )}
      </ModalTransition>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
