/**
 * Test 10 trigger. Acts only on the armed work item with the teams-feasibility
 * label, only on a move to Done, only once, and only on allowed sites.
 */
import { rawCloudId } from './ids';
import { isAllowedSite } from './guards';
import { getFields } from './jira';
import { advance, startRun, type Env } from './runner';
import { keys, type Store } from './store';
import { backgroundPart, TRIGGER_LABEL, type BackgroundArm } from './tests/test10';
import { Recorder, type Caller } from './transport';
import { ROLES, type Result, type Setup } from './types';

export interface IssueUpdatedEvent {
  atlassianId?: string;
  issue?: { key?: string; fields?: { status?: { name?: string; statusCategory?: { key?: string } } } };
  changelog?: { items?: { field?: string; fieldId?: string; toString?: string | null }[] };
}

export function movedToDone(event: IssueUpdatedEvent): boolean {
  const statusChange = event.changelog?.items?.find((i) => i.field === 'status' || i.fieldId === 'status');
  if (!statusChange) return false;
  return (
    statusChange.toString?.toLowerCase() === 'done' || event.issue?.fields?.status?.statusCategory?.key?.toLowerCase() === 'done'
  );
}

export interface BackgroundDeps {
  event: IssueUpdatedEvent;
  cloudId: string;
  store: Store;
  user: (accountId: string) => Caller;
  app: Caller;
  allowedCloudIds?: string[];
  sleep?: (ms: number) => Promise<void>;
}

export async function runBackgroundFill(d: BackgroundDeps): Promise<Result | string> {
  if (!isAllowedSite(d.cloudId, d.allowedCloudIds)) return 'ignored: site not allowed';
  const issue = d.event.issue;
  if (!issue?.key) return 'ignored: no work item';
  const arm = await d.store.get<BackgroundArm>(keys.backgroundArm);
  if (!arm || arm.issueKey !== issue.key) return 'ignored: not the armed work item';
  if (!movedToDone(d.event)) return 'ignored: not a move to Done';
  // The issue-updated event carries no labels, so they are read from Jira.
  const labels = await getFields({ caller: d.app, recorder: new Recorder() }, issue.key, ['labels']);
  const labelList = labels.fields?.labels;
  if (!Array.isArray(labelList) || !labelList.includes(TRIGGER_LABEL)) return 'ignored: no teams-feasibility label';
  const accountId = d.event.atlassianId;
  if (!accountId) return 'ignored: event has no atlassianId';
  // One shot: disarm before any mutation, so a repeated event sends nothing.
  await d.store.delete(keys.backgroundArm);

  const setup = (await d.store.get<Setup>(keys.setup)) ?? { accounts: {} };
  const ranBy = ROLES.find((r) => setup.accounts?.[r] === accountId);
  const env: Env = {
    store: d.store,
    user: d.user(accountId),
    app: d.app,
    allowedCloudIds: d.allowedCloudIds,
    sendOpts: { timeoutMs: 5_000, rethrowNeedsAuth: false },
  };
  const state = await startRun(env, backgroundPart, { testId: '10', ranBy: ranBy ?? 'Manager', accountId, cloudId: d.cloudId });
  state.vars.userTeam = arm.userTeam;
  state.vars.appTeam = arm.appTeam;
  state.notes.push(`Triggered by ${issue.key} moving to Done${ranBy ? '' : '; the person who moved it is not a configured account'}.`);
  await d.store.set(keys.run(state.runId), state);

  const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (;;) {
    const r = await advance(env, backgroundPart, state.runId);
    if (r.done) return r.result!;
    if (r.waitMs) await sleep(r.waitMs);
  }
}

export async function backgroundFillHandler(
  event: IssueUpdatedEvent,
  context: { installContext?: string; cloudId?: string },
  deps: Omit<BackgroundDeps, 'event' | 'cloudId'>,
) {
  const cloudId = rawCloudId(context?.cloudId ?? context?.installContext ?? '');
  const out = await runBackgroundFill({ ...deps, event, cloudId });
  console.log(`background-fill: ${typeof out === 'string' ? out : `recorded test 10 run ${out.runId}, outcome ${out.outcome}`}`);
}
