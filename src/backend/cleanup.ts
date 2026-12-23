/**
 * Clean up: clears the Team field on test epics, deletes saved teams and lists
 * what is left behind. Processes as much as fits in one resolver call; the
 * screen calls it again with the same pass ID until `done`. Items that failed
 * in this pass are not retried in it, so one failure never blocks the rest.
 */
import { GuardedJira, GuardedTeams } from './guards';
import { alreadyGone } from './teamsApi';
import { verdictDetail } from './runner';
import { keys, type Store } from './store';
import type { Caller, Recorder, SendOptions } from './transport';
import type { SavedIssue, SavedTeam } from './types';

export interface CleanupReport {
  cleared: string[];
  deleted: string[];
  failed: { item: string; reason: string }[];
  /** Filled in when done: everything still saved, plus creates that timed out. */
  leftBehind: string[];
  done: boolean;
}

export interface CleanupDeps {
  store: Store;
  cloudId: string;
  user: Caller;
  app: Caller;
  recorder: Recorder;
  passId: string;
  allowedCloudIds?: string[];
  sendOpts?: SendOptions;
  budgetMs?: number;
  now?: () => number;
}

type Marked<T> = T & { cleanupPass?: string };

export async function cleanupStep(d: CleanupDeps): Promise<CleanupReport> {
  const now = d.now ?? Date.now;
  const start = now();
  const budget = d.budgetMs ?? 15_000;
  const report: CleanupReport = { cleared: [], deleted: [], failed: [], leftBehind: [], done: false };
  const g = { store: d.store, cloudId: d.cloudId, testId: 'cleanup', runId: d.passId, allowed: d.allowedCloudIds };
  const ctx = (caller: Caller) => ({ caller, recorder: d.recorder, opts: d.sendOpts });
  const overBudget = () => now() - start > budget;
  const fail = async <T>(key: string, value: Marked<T>, item: string, reason: string) => {
    report.failed.push({ item, reason });
    await d.store.set(key, { ...value, cleanupPass: d.passId });
  };

  const issues = (await d.store.list<Marked<SavedIssue>>('issue:')).filter((i) => i.value.cleanupPass !== d.passId);
  let fieldId = await d.store.get<string>(keys.teamFieldId);
  for (const { key, value } of issues) {
    if (overBudget()) return report;
    const jira = new GuardedJira(g, ctx(d.user));
    try {
      if (!fieldId) {
        const f = await jira.findTeamField();
        if (!f.verdict.ok || !f.fieldId) {
          await fail(key, value, value.key, `could not find the Team field: ${verdictDetail(f.verdict)}`);
          continue;
        }
        fieldId = f.fieldId;
        await d.store.set(keys.teamFieldId, fieldId);
      }
      const r = await jira.setTeamField(value.key, fieldId, null);
      if (r.verdict.ok) {
        await d.store.delete(key);
        report.cleared.push(value.key);
      } else await fail(key, value, value.key, verdictDetail(r.verdict));
    } catch (e) {
      if ((e as { name?: string })?.name === 'NEEDS_AUTHENTICATION_ERR') throw e;
      await fail(key, value, value.key, (e as Error).message);
    }
  }

  const teams = (await d.store.list<Marked<SavedTeam>>('team:')).filter((t) => t.value.cleanupPass !== d.passId);
  for (const { key, value } of teams) {
    if (overBudget()) return report;
    const caller = value.createdAs === 'app' ? d.app : d.user;
    try {
      const r = await new GuardedTeams(g, ctx(caller)).deleteTeam(value.teamId);
      if (r.verdict.ok || alreadyGone(r.sent)) {
        await d.store.delete(key);
        report.deleted.push(value.displayName);
      } else await fail(key, value, value.displayName, `${verdictDetail(r.verdict)} (deleted as ${caller.calledAs})`);
    } catch (e) {
      if ((e as { name?: string })?.name === 'NEEDS_AUTHENTICATION_ERR') throw e;
      await fail(key, value, value.displayName, (e as Error).message);
    }
  }

  const leftTeams = await d.store.list<SavedTeam>('team:');
  const pending = await d.store.list<{ displayName: string }>('pending-team:');
  const leftIssues = await d.store.list<SavedIssue>('issue:');
  report.leftBehind = [
    ...leftTeams.map((t) => `team ${t.value.displayName} (${t.value.teamId})`),
    ...pending.map((p) => `team ${p.value.displayName}: create timed out; check by hand whether it exists`),
    ...leftIssues.map((i) => `work item ${i.value.key}: Team field not cleared`),
  ];
  if (!leftTeams.length) {
    for (const f of await d.store.list('fixture:')) await d.store.delete(f.key);
    await d.store.delete(keys.backgroundArm);
  }
  report.done = true;
  return report;
}
