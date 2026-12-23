/**
 * The prototype's backend. Every Teams change is made as the app, so every
 * action is checked here first: the app reads the team's members as itself
 * and refuses callers who aren't allowed (see the spec's permission table).
 * Every change is written to the activity log with the real person's ID,
 * because Atlassian credits it to the app.
 */
import type { Verdict } from './classify';
import { rawAccountId, rawCloudId, rawTeamId } from './ids';
import * as jira from './jira';
import { keys, type Store } from './store';
import * as teams from './teamsApi';
import { Recorder, type Caller, type SendOptions } from './transport';
import type { ConnectedTeam, LogEntry, RoleRequest, Settings } from './types';

/** An action the caller isn't allowed to take, or input the app can't use. Shown to the person as is. */
export class Refused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Refused';
  }
}

export interface Deps {
  store: Store;
  app: Caller;
  user: Caller;
  cloudId: string;
  /** The signed-in person. */
  accountId: string;
  /** Defaults to Jira's global Administer permission, read as the user. */
  isAdmin?: () => Promise<boolean>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  sendOpts?: SendOptions;
  /** How long one resolver call may spend waiting for a change to show. Forge calls must end in about 25 seconds. */
  pollBudgetMs?: number;
  pollIntervalMs?: number;
  /** How long to wait in total, across calls, before a fill counts as not confirmed. */
  confirmTimeoutMs?: number;
}

export type FillStatus = 'filled' | 'pending' | 'failed' | 'unconfirmed';

export interface FillResult {
  status: FillStatus;
  request: RoleRequest;
  /** Atlassian's error, as given. */
  error?: string;
  /** Placeholder's account ID, when Placeholder is still on the team after a fill. */
  offerRemovePlaceholder?: string;
}

export interface RemoveResult {
  status: 'removed' | 'unconfirmed' | 'failed';
  error?: string;
}

export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** A team ID from a raw ID, an ARI or a team page URL. */
export function parseTeamRef(ref: string): string | undefined {
  return UUID.exec(ref.trim())?.[0]?.toLowerCase();
}

const failure = (v: Verdict) => (v.ok ? 'OK' : `${v.outcome}: ${v.reason}`);
const reason = (v: Verdict) => (v.ok ? '' : v.reason);

/** Why a team's members can't be changed by the app, or undefined if they can. */
export function managedElsewhere(details: teams.TeamDetails): string | undefined {
  const type = details.type ?? {};
  if (details.isVerified || type.verified || type.default === 'VERIFIED') {
    return type.name && type.name !== 'Team' ? `"${type.name}" (a verified team type)` : "your organization's directory (it is a verified team)";
  }
  return undefined;
}

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export class Workforce {
  readonly recorder = new Recorder();
  private adminMemo?: Promise<boolean>;
  private appIdMemo?: Promise<string>;

  constructor(private readonly d: Deps) {}

  private ctx(kind: 'user' | 'app') {
    return { caller: kind === 'app' ? this.d.app : this.d.user, recorder: this.recorder, opts: this.d.sendOpts };
  }
  private now() {
    return (this.d.now ?? Date.now)();
  }
  private iso() {
    return new Date(this.now()).toISOString();
  }
  private sleep(ms: number) {
    return (this.d.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);
  }
  private newId() {
    return `${this.now().toString(36)}-${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0')}`;
  }
  private get cloudId() {
    return rawCloudId(this.d.cloudId);
  }
  get me() {
    return rawAccountId(this.d.accountId);
  }

  // ---- who is asking ----

  isAdmin(): Promise<boolean> {
    this.adminMemo ??= this.d.isAdmin ? this.d.isAdmin() : jira.isJiraAdmin(this.ctx('user')).then((r) => r.admin);
    return this.adminMemo;
  }

  appAccountId(): Promise<string> {
    this.appIdMemo ??= (async () => {
      const saved = await this.d.store.get<string>(keys.appAccountId);
      if (saved) return saved;
      const r = await jira.myself(this.ctx('app'));
      if (!r.verdict.ok || !r.accountId) throw new Refused(`Couldn't find the app's own account: ${reason(r.verdict)}`);
      await this.d.store.set(keys.appAccountId, r.accountId);
      return r.accountId;
    })();
    return this.appIdMemo;
  }

  async settings(): Promise<Settings> {
    return (await this.d.store.get<Settings>(keys.settings)) ?? { allowedCloudIds: [] };
  }

  private async assertSiteAllowed() {
    const { allowedCloudIds } = await this.settings();
    if (allowedCloudIds.length && !allowedCloudIds.map(rawCloudId).includes(this.cloudId)) {
      throw new Refused('This site is not on the app\'s list of allowed sites, so the app makes no changes here. An admin can change the list in Settings.');
    }
  }

  /** Full members of a team, read as the app. */
  async readMembers(teamId: string): Promise<string[]> {
    const r = await teams.readTeam(this.ctx('app'), { cloudId: this.cloudId, teamId });
    if (!r.verdict.ok || !r.members) throw new Refused(`Couldn't read the team's members: ${reason(r.verdict) || 'no members returned'}`);
    return r.members;
  }

  private async connected(teamId: string): Promise<ConnectedTeam> {
    const team = await this.d.store.get<ConnectedTeam>(keys.team(rawTeamId(teamId)));
    if (!team) throw new Refused('That team is not connected to the app.');
    return team;
  }

  /** Refuses unless the caller is on the team (per a read as the app) or is an app admin. Returns the members. */
  private async requireMemberOrAdmin(teamId: string, action: string): Promise<string[]> {
    const members = await this.readMembers(teamId);
    if (members.includes(this.me) || (await this.isAdmin())) return members;
    throw new Refused(`Only members of this team and app admins can ${action}.`);
  }

  private async requireAdmin(action: string) {
    if (!(await this.isAdmin())) throw new Refused(`Only app admins (Jira admins) can ${action}.`);
  }

  // ---- activity log ----

  private lastTraceId(operation?: string): string | undefined {
    const calls = this.recorder.calls.filter((c) => !operation || c.operation === operation);
    return calls[calls.length - 1]?.traceId;
  }

  private async log(entry: { teamId: string; action: string; result: string; targetAccountId?: string; traceId?: string }) {
    const timestamp = this.iso();
    const value: LogEntry = {
      id: this.newId(),
      teamId: rawTeamId(entry.teamId),
      action: entry.action,
      actorAccountId: this.me,
      ...(entry.targetAccountId ? { targetAccountId: rawAccountId(entry.targetAccountId) } : {}),
      result: entry.result,
      ...(entry.traceId ? { traceId: entry.traceId } : {}),
      timestamp,
    };
    await this.d.store.set(keys.log(value.teamId, timestamp, value.id), value);
    return value;
  }

  async teamLog(teamId: string, limit = 100): Promise<LogEntry[]> {
    const entries = await this.d.store.list<LogEntry>(keys.logs(rawTeamId(teamId)));
    return entries.map((e) => e.value).reverse().slice(0, limit);
  }

  async exportLogCsv(): Promise<string> {
    await this.requireAdmin('export the activity log');
    const entries = (await this.d.store.list<LogEntry>(keys.logs())).map((e) => e.value);
    entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const names = await jira.displayNames(
      this.ctx('app'),
      entries.flatMap((e) => [e.actorAccountId, e.targetAccountId ?? '']),
    );
    const teamNames = Object.fromEntries((await this.d.store.list<ConnectedTeam>('team:')).map((t) => [t.value.teamId, t.value.name]));
    const header = ['timestamp', 'team', 'team ID', 'action', 'by', 'by account ID', 'person', 'person account ID', 'result', 'trace ID'];
    const rows = entries.map((e) => [
      e.timestamp,
      teamNames[e.teamId] ?? '(disconnected)',
      e.teamId,
      e.action,
      names[e.actorAccountId] ?? '',
      e.actorAccountId,
      e.targetAccountId ? (names[e.targetAccountId] ?? '') : '',
      e.targetAccountId ?? '',
      e.result,
      e.traceId ?? '',
    ]);
    return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
  }

  // ---- reading teams ----

  async listTeams() {
    const connected = (await this.d.store.list<ConnectedTeam>('team:')).map((t) => t.value);
    return Promise.all(
      connected.map(async (team) => {
        const [membersRead, requests, epics] = await Promise.all([
          teams.readTeam(this.ctx('app'), { cloudId: this.cloudId, teamId: team.teamId }),
          this.requests(team.teamId),
          jira.searchJql(this.ctx('user'), jira.teamEpicsJql(team.teamId), 20),
        ]);
        return {
          team,
          members: membersRead.members ?? null,
          membersError: membersRead.verdict.ok ? null : reason(membersRead.verdict),
          openRequests: requests.filter((r) => r.status === 'Open').length,
          epics: epics.issues ?? [],
        };
      }),
    );
  }

  async requests(teamId: string): Promise<RoleRequest[]> {
    return (await this.d.store.list<RoleRequest>(keys.requests(rawTeamId(teamId)))).map((r) => r.value);
  }

  async getTeam(teamId: string) {
    const team = await this.connected(teamId);
    const [membersRead, requests, epics, log, admin, appAccountId] = await Promise.all([
      teams.readTeam(this.ctx('app'), { cloudId: this.cloudId, teamId: team.teamId }),
      this.requests(team.teamId),
      jira.searchJql(this.ctx('user'), jira.teamEpicsJql(team.teamId)),
      this.teamLog(team.teamId),
      this.isAdmin(),
      this.appAccountId(),
    ]);
    const members = membersRead.members ?? [];
    return {
      team,
      members,
      membersError: membersRead.verdict.ok ? null : reason(membersRead.verdict),
      requests: requests.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      epics: epics.issues ?? [],
      epicsError: epics.verdict.ok ? null : reason(epics.verdict),
      log,
      me: { accountId: this.me, admin, member: members.includes(this.me) },
      appAccountId,
    };
  }

  // ---- 1. create an empty team ----

  async createTeam(input: { name: string; placeholderAccountId?: string }) {
    await this.assertSiteAllowed();
    const name = input.name?.trim();
    if (!name) throw new Refused('Enter a team name.');
    const placeholder = input.placeholderAccountId?.trim() || (await this.settings()).placeholderAccountId;
    if (!placeholder) throw new Refused('Pick a Placeholder account, or ask an admin to set a default one in Settings.');
    const appAccountId = await this.appAccountId();

    const save = async (team: teams.TeamInfo) => {
      const value: ConnectedTeam = {
        teamId: team.id,
        name: team.displayName ?? name,
        connectedBy: this.me,
        connectedAt: this.iso(),
        createdByApp: true,
        placeholderAccountId: rawAccountId(placeholder),
      };
      await this.d.store.set(keys.team(value.teamId), value);
      return value;
    };
    const r = await teams.createTeam(
      this.ctx('app'),
      {
        cloudId: this.cloudId,
        displayName: name,
        description: 'Managed by the Workforce management app.',
        membershipSettings: 'MEMBER_INVITE',
        memberAccountIds: [placeholder, appAccountId],
      },
      { onLateResponse: async (late) => {
        const team = teams.createTeamTeam(late.body);
        if (team) await save(team);
      } },
    );
    // Saved even when the mutation reports a failure: the team can exist anyway.
    const saved = r.team ? await save(r.team) : undefined;
    const traceId = this.lastTraceId('createTeam');
    if (!r.verdict.ok || !saved) {
      const message = r.sent.timedOut
        ? 'Atlassian did not answer in time. The app did not try again, because the team may exist. Check the team list before trying again.'
        : reason(r.verdict) || 'Atlassian accepted the request but returned no team.';
      if (saved) await this.log({ teamId: saved.teamId, action: `create team "${name}"`, result: failure(r.verdict), traceId });
      return { team: saved ?? null, error: message, warnings: [] as string[] };
    }
    await this.log({ teamId: saved.teamId, action: `create team "${name}"`, result: 'OK', targetAccountId: placeholder, traceId });

    const warnings: string[] = [];
    if (this.me !== rawAccountId(placeholder) && this.me !== appAccountId) {
      const add = await teams.addMembers(this.ctx('app'), { cloudId: this.cloudId, teamId: saved.teamId, accountIds: [this.me] });
      await this.log({ teamId: saved.teamId, action: 'add the creator', result: failure(add.verdict), targetAccountId: this.me, traceId: this.lastTraceId('addMembers') });
      if (!add.verdict.ok) warnings.push(`The team was created, but the app couldn't add you to it: ${reason(add.verdict)}`);
    }
    return { team: saved, error: null, warnings };
  }

  // ---- 2. connect an existing team ----

  async connectTeam(input: { teamRef: string }) {
    await this.assertSiteAllowed();
    const teamId = parseTeamRef(input.teamRef ?? '');
    if (!teamId) throw new Refused("Paste the team's page URL or its ID.");
    const existing = await this.d.store.get<ConnectedTeam>(keys.team(teamId));
    if (existing) return { status: 'connected' as const, team: existing };

    const details = await teams.readTeamDetails(this.ctx('app'), { cloudId: this.cloudId, teamId });
    if (!details.verdict.ok || !details.team) throw new Refused(`Couldn't read that team: ${reason(details.verdict) || 'not found'}`);
    const source = managedElsewhere(details.team);
    if (source) throw new Refused(`This team's members come from ${source}, so they can't be changed here.`);

    const members = await this.readMembers(teamId);
    if (!members.includes(this.me) && !(await this.isAdmin())) {
      throw new Refused('Only members of that team and app admins can connect it.');
    }
    const appAccountId = await this.appAccountId();
    const name = details.team.displayName ?? teamId;
    if (!members.includes(appAccountId)) {
      return { status: 'needsApp' as const, teamId, name, appAccountId, cloudId: this.cloudId };
    }
    const team: ConnectedTeam = { teamId, name, connectedBy: this.me, connectedAt: this.iso(), createdByApp: false };
    await this.d.store.set(keys.team(teamId), team);
    await this.log({ teamId, action: `connect team "${name}"`, result: 'OK' });
    return { status: 'connected' as const, team };
  }

  async disconnectTeam(input: { teamId: string; removeApp?: boolean }) {
    await this.requireAdmin('disconnect a team');
    const team = await this.connected(input.teamId);
    let result = 'OK';
    let traceId: string | undefined;
    if (input.removeApp) {
      await this.assertSiteAllowed();
      const r = await teams.removeMembers(this.ctx('app'), { cloudId: this.cloudId, teamId: team.teamId, accountIds: [await this.appAccountId()] });
      result = r.verdict.ok ? 'OK; removed the app from the team' : `disconnected, but removing the app failed: ${failure(r.verdict)}`;
      traceId = this.lastTraceId('removeMembers');
    }
    await this.d.store.delete(keys.team(team.teamId));
    await this.log({ teamId: team.teamId, action: `disconnect team "${team.name}"`, result, traceId });
    return { ok: true, result };
  }

  // ---- 3. requests ----

  private async request(teamId: string, requestId: string): Promise<RoleRequest> {
    const r = await this.d.store.get<RoleRequest>(keys.request(rawTeamId(teamId), requestId));
    if (!r) throw new Refused('That request no longer exists.');
    return r;
  }

  private async saveRequest(r: RoleRequest) {
    r.updatedAt = this.iso();
    await this.d.store.set(keys.request(r.teamId, r.id), r);
    return r;
  }

  async openRequest(input: { teamId: string; roleTitle: string; notes?: string }) {
    await this.assertSiteAllowed();
    const team = await this.connected(input.teamId);
    await this.requireMemberOrAdmin(team.teamId, 'open requests on it');
    const roleTitle = input.roleTitle?.trim();
    if (!roleTitle) throw new Refused('Enter a role title.');
    const now = this.iso();
    const request: RoleRequest = {
      id: this.newId(),
      teamId: team.teamId,
      roleTitle,
      notes: input.notes?.trim() ?? '',
      status: 'Open',
      requestedBy: this.me,
      createdAt: now,
      updatedAt: now,
    };
    await this.saveRequest(request);
    await this.log({ teamId: team.teamId, action: `open request "${roleTitle}"`, result: 'OK' });
    return request;
  }

  async editRequest(input: { teamId: string; requestId: string; roleTitle: string; notes?: string }) {
    await this.assertSiteAllowed();
    const r = await this.request(input.teamId, input.requestId);
    if (r.requestedBy !== this.me && !(await this.isAdmin())) throw new Refused('Only the person who opened a request, or an app admin, can edit it.');
    if (r.status !== 'Open') throw new Refused(`This request is ${r.status} and can't be edited.`);
    const roleTitle = input.roleTitle?.trim();
    if (!roleTitle) throw new Refused('Enter a role title.');
    r.roleTitle = roleTitle;
    r.notes = input.notes?.trim() ?? '';
    await this.saveRequest(r);
    await this.log({ teamId: r.teamId, action: `edit request "${roleTitle}"`, result: 'OK' });
    return r;
  }

  async cancelRequest(input: { teamId: string; requestId: string }) {
    await this.assertSiteAllowed();
    const r = await this.request(input.teamId, input.requestId);
    if (r.requestedBy !== this.me) await this.requireMemberOrAdmin(r.teamId, 'cancel requests on it');
    if (r.status !== 'Open') throw new Refused(`This request is already ${r.status}.`);
    if (r.pendingFill && !this.fillExpired(r)) throw new Refused('This request is being filled. Wait for that to finish first.');
    r.status = 'Cancelled';
    r.cancelledBy = this.me;
    r.cancelledAt = this.iso();
    delete r.pendingFill;
    await this.saveRequest(r);
    await this.log({ teamId: r.teamId, action: `cancel request "${r.roleTitle}"`, result: 'OK' });
    return r;
  }

  // ---- 4. fill a role ----

  private fillExpired(r: RoleRequest) {
    return !!r.pendingFill && this.now() - Date.parse(r.pendingFill.startedAt) >= (this.d.confirmTimeoutMs ?? 60_000);
  }

  async fillRequest(input: { teamId: string; requestId: string; accountId: string }): Promise<FillResult> {
    await this.assertSiteAllowed();
    const team = await this.connected(input.teamId);
    const members = await this.requireMemberOrAdmin(team.teamId, 'fill requests on it');
    const r = await this.request(team.teamId, input.requestId);
    if (r.status !== 'Open') throw new Refused(`This request is already ${r.status}.`);
    if (r.pendingFill && !this.fillExpired(r)) throw new Refused('This request is already being filled.');
    const person = rawAccountId(input.accountId ?? '');
    if (!person) throw new Refused('Pick the person who fills the role.');
    if (person === (await this.appAccountId())) throw new Refused("The app's own account can't fill a role.");

    r.pendingFill = { accountId: person, by: this.me, startedAt: this.iso() };
    if (members.includes(person)) return this.completeFill(team, r, members, 'already a member');

    const add = await teams.addMembers(this.ctx('app'), { cloudId: this.cloudId, teamId: team.teamId, accountIds: [person] });
    const traceId = this.lastTraceId('addMembers');
    if (!add.verdict.ok) {
      delete r.pendingFill;
      await this.saveRequest(r);
      await this.log({ teamId: team.teamId, action: `fill "${r.roleTitle}"`, result: failure(add.verdict), targetAccountId: person, traceId });
      return { status: 'failed', request: r, error: reason(add.verdict) };
    }
    await this.saveRequest(r);
    return this.waitForFill(team, r, traceId);
  }

  /** Keeps reading the team, within this call's budget, until the person shows. Never resends the add. */
  async confirmFill(input: { teamId: string; requestId: string }): Promise<FillResult> {
    const team = await this.connected(input.teamId);
    const r = await this.request(team.teamId, input.requestId);
    if (!r.pendingFill) return { status: r.status === 'Filled' ? 'filled' : 'unconfirmed', request: r };
    if (r.pendingFill.by !== this.me) await this.requireMemberOrAdmin(team.teamId, 'fill requests on it');
    return this.waitForFill(team, r);
  }

  private async waitForFill(team: ConnectedTeam, r: RoleRequest, traceId?: string): Promise<FillResult> {
    const pending = r.pendingFill!;
    const start = this.now();
    const budget = this.d.pollBudgetMs ?? 15_000;
    const interval = this.d.pollIntervalMs ?? 1_500;
    for (;;) {
      const read = await teams.readTeam(this.ctx('app'), { cloudId: this.cloudId, teamId: team.teamId });
      if (read.verdict.ok && read.members?.includes(pending.accountId)) return this.completeFill(team, r, read.members, undefined, traceId);
      if (this.fillExpired(r)) {
        delete r.pendingFill;
        await this.saveRequest(r);
        const why = read.verdict.ok ? 'the person did not show as a member within 60 seconds' : `reading the team failed: ${failure(read.verdict)}`;
        await this.log({ teamId: team.teamId, action: `fill "${r.roleTitle}"`, result: `not confirmed: ${why}`, targetAccountId: pending.accountId, traceId });
        return { status: 'unconfirmed', request: r, error: `Atlassian accepted the change, but ${why}. The request is still Open.` };
      }
      if (this.now() - start + interval > budget) return { status: 'pending', request: r };
      await this.sleep(interval);
    }
  }

  private async completeFill(team: ConnectedTeam, r: RoleRequest, members: string[], note?: string, traceId?: string): Promise<FillResult> {
    const pending = r.pendingFill!;
    r.status = 'Filled';
    r.filledBy = pending.by;
    r.filledWith = pending.accountId;
    r.filledAt = this.iso();
    delete r.pendingFill;
    await this.saveRequest(r);
    await this.log({
      teamId: team.teamId,
      action: `fill "${r.roleTitle}"`,
      result: note ? `OK (${note})` : 'OK',
      targetAccountId: pending.accountId,
      traceId,
    });
    const placeholder = team.placeholderAccountId ?? (await this.settings()).placeholderAccountId;
    const offer = placeholder && placeholder !== pending.accountId && members.includes(placeholder) ? placeholder : undefined;
    return { status: 'filled', request: r, ...(offer ? { offerRemovePlaceholder: offer } : {}) };
  }

  // ---- 5. remove someone ----

  async removeMember(input: { teamId: string; accountId: string }): Promise<RemoveResult> {
    const person = rawAccountId(input.accountId ?? '');
    if (person === (await this.appAccountId())) {
      throw new Refused("The app's own account can't be removed through the app. An admin can disconnect the team instead.");
    }
    await this.assertSiteAllowed();
    const team = await this.connected(input.teamId);
    const members = await this.requireMemberOrAdmin(team.teamId, 'remove people from it');
    if (!members.includes(person)) throw new Refused('That person is not on the team.');
    const r = await teams.removeMembers(this.ctx('app'), { cloudId: this.cloudId, teamId: team.teamId, accountIds: [person] });
    const traceId = this.lastTraceId('removeMembers');
    if (!r.verdict.ok) {
      await this.log({ teamId: team.teamId, action: 'remove member', result: failure(r.verdict), targetAccountId: person, traceId });
      return { status: 'failed', error: reason(r.verdict) };
    }
    const start = this.now();
    const budget = this.d.pollBudgetMs ?? 15_000;
    const interval = this.d.pollIntervalMs ?? 1_500;
    for (;;) {
      const read = await teams.readTeam(this.ctx('app'), { cloudId: this.cloudId, teamId: team.teamId });
      if (read.verdict.ok && read.members && !read.members.includes(person)) {
        await this.log({ teamId: team.teamId, action: 'remove member', result: 'OK', targetAccountId: person, traceId });
        return { status: 'removed' };
      }
      if (this.now() - start + interval > budget) {
        await this.log({ teamId: team.teamId, action: 'remove member', result: 'accepted, not yet confirmed by a read', targetAccountId: person, traceId });
        return { status: 'unconfirmed', error: 'Atlassian accepted the change, but the person still shows on the team. Refresh in a minute.' };
      }
      await this.sleep(interval);
    }
  }

  // ---- 6. epics ----

  async searchEpics(text?: string) {
    const q = text?.trim().replace(/["\\]/g, ' ');
    const key = q && /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(q) ? q.toUpperCase() : undefined;
    const filter = key ? ` AND key = ${key}` : q ? ` AND text ~ "${q}*"` : '';
    const jql = `issuetype = Epic AND statusCategory != Done${filter} ORDER BY updated DESC`;
    const r = await jira.searchJql(this.ctx('user'), jql, 50);
    if (!r.verdict.ok) {
      // An unknown key is a JQL error, not a failure worth showing.
      if (key) return [];
      throw new Refused(`Couldn't search epics: ${reason(r.verdict)}`);
    }
    return r.issues ?? [];
  }

  /** Sets the epic's Team field as the user, so Jira's own edit permission applies. */
  async assignEpic(input: { teamId: string; issueKey: string }) {
    await this.assertSiteAllowed();
    const team = await this.connected(input.teamId);
    await this.requireMemberOrAdmin(team.teamId, 'plan it against epics');
    const key = input.issueKey?.trim().toUpperCase();
    if (!key || !/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) throw new Refused('Pick an epic.');
    let fieldId = await this.d.store.get<string>(keys.teamFieldId);
    if (!fieldId) {
      const f = await jira.findTeamField(this.ctx('user'));
      if (!f.verdict.ok || !f.fieldId) throw new Refused(`Couldn't find Jira's Team field: ${reason(f.verdict)}`);
      fieldId = f.fieldId;
      await this.d.store.set(keys.teamFieldId, fieldId);
    }
    const r = await jira.setTeamField(this.ctx('user'), { key, fieldId, teamId: team.teamId });
    await this.log({ teamId: team.teamId, action: `assign to epic ${key}`, result: failure(r.verdict), traceId: this.lastTraceId() });
    if (!r.verdict.ok) return { ok: false, error: reason(r.verdict), searchable: false };
    // JQL lags the edit by a few seconds (live check C2: 4.5s), so wait for it within this call's budget.
    const start = this.now();
    const budget = this.d.pollBudgetMs ?? 15_000;
    const interval = this.d.pollIntervalMs ?? 1_500;
    for (;;) {
      const found = await jira.searchJql(this.ctx('user'), `key = ${key} AND "Team[Team]" = ${team.teamId}`, 1);
      if (found.issues?.length) return { ok: true, error: null, searchable: true };
      if (this.now() - start + interval > budget) return { ok: true, error: null, searchable: false };
      await this.sleep(interval);
    }
  }

  // ---- settings ----

  async saveSettings(input: { placeholderAccountId?: string; allowedCloudIds?: string[] | string }) {
    await this.requireAdmin('change settings');
    const list = Array.isArray(input.allowedCloudIds) ? input.allowedCloudIds : String(input.allowedCloudIds ?? '').split(/[\s,]+/);
    const settings: Settings = {
      ...(input.placeholderAccountId?.trim() ? { placeholderAccountId: rawAccountId(input.placeholderAccountId) } : {}),
      allowedCloudIds: list.map((v) => v.trim()).filter(Boolean).map(rawCloudId),
    };
    await this.d.store.set(keys.settings, settings);
    return settings;
  }
}
