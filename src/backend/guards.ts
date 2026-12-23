/**
 * Safety rules 1 to 3, enforced in the backend:
 * 1. Writes only on sites listed in the ALLOWED_CLOUD_IDS Forge variable.
 * 2. Every team is named ZZ-FEAS-<run id>-<test>, and its ID is saved as soon as it is created.
 * 3. Only teams (and work items) this app saved may be changed or deleted.
 */
import type { Sent } from './classify';
import { rawCloudId, rawTeamId } from './ids';
import * as jira from './jira';
import { keys, type Store } from './store';
import * as teams from './teamsApi';
import type { CallCtx, MembershipSettings } from './teamsApi';
import type { SavedIssue, SavedTeam } from './types';

export class GuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardError';
  }
}

export const TEAM_PREFIX = 'ZZ-FEAS-';

export const allowedCloudIds = (value = process.env.ALLOWED_CLOUD_IDS ?? ''): string[] =>
  value
    .split(/[\s,]+/)
    .map((v) => v.trim())
    .filter(Boolean)
    .map(rawCloudId);

export const isAllowedSite = (cloudId: string | undefined, allowed = allowedCloudIds()) =>
  !!cloudId && allowed.includes(rawCloudId(cloudId));

export function assertAllowedSite(cloudId: string | undefined, allowed = allowedCloudIds()) {
  if (!isAllowedSite(cloudId, allowed)) {
    throw new GuardError(`Site ${cloudId ?? '(unknown)'} is not in ALLOWED_CLOUD_IDS; refusing to write.`);
  }
}

export const teamName = (runId: string, testId: string, suffix?: string) =>
  `${TEAM_PREFIX}${runId}-${testId}${suffix ? `-${suffix}` : ''}`;

export function assertTestTeamName(name: string) {
  if (!name.startsWith(TEAM_PREFIX)) throw new GuardError(`Team name "${name}" does not start with ${TEAM_PREFIX}.`);
}

export async function assertSavedTeam(store: Store, teamId: string): Promise<SavedTeam> {
  const saved = await store.get<SavedTeam>(keys.team(rawTeamId(teamId)));
  if (!saved) throw new GuardError(`Team ${rawTeamId(teamId)} was not created by this app; refusing to change it.`);
  return saved;
}

export async function assertSavedIssue(store: Store, key: string): Promise<SavedIssue> {
  const saved = await store.get<SavedIssue>(keys.issue(key));
  if (!saved) throw new GuardError(`Work item ${key} was not created by this app; refusing to change it.`);
  return saved;
}

interface GuardCtx {
  store: Store;
  cloudId: string;
  testId: string;
  runId: string;
  accountId?: string;
  allowed?: string[];
  /** Called after a team change is accepted, so lag is timed per team. */
  onChange?: (teamId: string) => void;
}

/** Teams calls with the guards applied. Reads pass straight through. */
export class GuardedTeams {
  constructor(
    private readonly g: GuardCtx,
    readonly ctx: CallCtx,
  ) {}

  private async save(teamId: string, displayName: string) {
    const saved: SavedTeam = {
      teamId: rawTeamId(teamId),
      displayName,
      testId: this.g.testId,
      runId: this.g.runId,
      createdAs: this.ctx.caller.calledAs,
      createdBy: this.g.accountId,
      createdAt: new Date().toISOString(),
    };
    await this.g.store.set(keys.team(saved.teamId), saved);
  }

  async createTeam(input: {
    displayName: string;
    description?: string;
    membershipSettings: MembershipSettings;
    memberAccountIds: string[];
  }) {
    assertAllowedSite(this.g.cloudId, this.g.allowed);
    assertTestTeamName(input.displayName);
    const onLateResponse = async (late: Sent) => {
      const team = teams.createTeamTeam(late.body);
      if (team) await this.save(team.id, input.displayName);
    };
    const result = await teams.createTeam(
      this.ctx,
      { ...input, cloudId: this.g.cloudId, description: input.description ?? 'Teams feasibility test. Safe to delete.' },
      { onLateResponse },
    );
    // Saved even when the mutation reports a failure: the team can exist anyway.
    if (result.team) await this.save(result.team.id, input.displayName);
    if (result.team && result.verdict.ok) this.g.onChange?.(result.team.id);
    else if (result.sent.timedOut || result.sent.thrown) {
      await this.g.store.set(keys.pendingTeam(input.displayName), {
        displayName: input.displayName,
        testId: this.g.testId,
        runId: this.g.runId,
        at: new Date().toISOString(),
      });
    }
    return result;
  }

  async updateTeam(input: { teamId: string; displayName: string; description: string }) {
    assertAllowedSite(this.g.cloudId, this.g.allowed);
    assertTestTeamName(input.displayName);
    await assertSavedTeam(this.g.store, input.teamId);
    const result = await teams.updateTeam(this.ctx, { cloudId: this.g.cloudId, ...input });
    if (result.verdict.ok) {
      this.g.onChange?.(rawTeamId(input.teamId));
      const saved = await assertSavedTeam(this.g.store, input.teamId);
      await this.g.store.set(keys.team(saved.teamId), { ...saved, displayName: input.displayName });
    }
    return result;
  }

  async deleteTeam(teamId: string) {
    assertAllowedSite(this.g.cloudId, this.g.allowed);
    await assertSavedTeam(this.g.store, teamId);
    return teams.deleteTeam(this.ctx, { cloudId: this.g.cloudId, teamId });
  }

  async addMembers(teamId: string, accountIds: string[]) {
    assertAllowedSite(this.g.cloudId, this.g.allowed);
    await assertSavedTeam(this.g.store, teamId);
    const result = await teams.addMembers(this.ctx, { cloudId: this.g.cloudId, teamId, accountIds });
    if (result.verdict.ok) this.g.onChange?.(rawTeamId(teamId));
    return result;
  }

  async removeMembers(teamId: string, accountIds: string[]) {
    assertAllowedSite(this.g.cloudId, this.g.allowed);
    await assertSavedTeam(this.g.store, teamId);
    const result = await teams.removeMembers(this.ctx, { cloudId: this.g.cloudId, teamId, accountIds });
    if (result.verdict.ok) this.g.onChange?.(rawTeamId(teamId));
    return result;
  }

  readTeam(teamId: string) {
    return teams.readTeam(this.ctx, { cloudId: this.g.cloudId, teamId });
  }

  readTeamTwg(teamId: string) {
    return teams.readTeamTwg(this.ctx, { teamId });
  }

  typeFields(typeName: string) {
    return teams.typeFields(this.ctx, typeName);
  }
}

/** Jira calls with the guards applied: only work items this app created are edited. */
export class GuardedJira {
  constructor(
    private readonly g: GuardCtx,
    readonly ctx: CallCtx,
  ) {}

  async createWorkItem(input: { spaceKey: string; summary: string; workType: string; labels?: string[] }) {
    assertAllowedSite(this.g.cloudId, this.g.allowed);
    const result = await jira.createWorkItem(this.ctx, input);
    if (result.key) {
      const saved: SavedIssue = { key: result.key, testId: this.g.testId, runId: this.g.runId, createdAt: new Date().toISOString() };
      await this.g.store.set(keys.issue(result.key), saved);
    }
    return result;
  }

  async setTeamField(key: string, fieldId: string, teamId: string | null) {
    assertAllowedSite(this.g.cloudId, this.g.allowed);
    await assertSavedIssue(this.g.store, key);
    return jira.setTeamField(this.ctx, { key, fieldId, teamId });
  }

  findTeamField() {
    return jira.findTeamField(this.ctx);
  }

  getFields(key: string, fields: string[]) {
    return jira.getFields(this.ctx, key, fields);
  }

  searchJql(jql: string) {
    return jira.searchJql(this.ctx, jql);
  }

  myself() {
    return jira.myself(this.ctx);
  }
}
