import { keys, memoryStore } from './store';
import { parseTeamRef, Workforce } from './service';
import { APP_ACCOUNT, FakeAtlassian } from './testing/fakes';
import type { LogEntry, RoleRequest } from './types';

const TEAM = '11111111-2222-3333-4444-555555555555';
const MEMBER = 'member-1';
const OUTSIDER = 'outsider-1';
const ADMIN = 'admin-1';
const PERSON = 'person-1';
const PLACEHOLDER = 'placeholder-1';

function setup() {
  const fake = new FakeAtlassian();
  fake.add({ id: TEAM, displayName: 'Platform', members: [PLACEHOLDER, APP_ACCOUNT, MEMBER] });
  const request: RoleRequest = {
    id: 'r1',
    teamId: TEAM,
    roleTitle: 'Backend engineer',
    notes: '',
    status: 'Open',
    requestedBy: MEMBER,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
  };
  const store = memoryStore({
    [keys.appAccountId]: APP_ACCOUNT,
    [keys.team(TEAM)]: { teamId: TEAM, name: 'Platform', connectedBy: MEMBER, connectedAt: request.createdAt, createdByApp: true, placeholderAccountId: PLACEHOLDER },
    [keys.request(TEAM, 'r1')]: request,
  });
  let now = Date.parse('2026-12-22T12:00:00.000Z');
  const as = (accountId: string, admin = false) =>
    new Workforce({
      store,
      app: fake.caller('app'),
      user: fake.caller('user'),
      cloudId: 'cloud-1',
      accountId,
      isAdmin: async () => admin,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      pollIntervalMs: 1_000,
      pollBudgetMs: 5_000,
    });
  const requestNow = async () => (await store.get<RoleRequest>(keys.request(TEAM, 'r1')))!;
  const log = async () => (await store.list<LogEntry>(keys.logs(TEAM))).map((e) => e.value);
  return { fake, store, as, requestNow, log };
}

describe('permissions', () => {
  it('lets a team member fill a request', async () => {
    const { as, requestNow } = setup();
    const r = await as(MEMBER).fillRequest({ teamId: TEAM, requestId: 'r1', accountId: PERSON });
    expect(r.status).toBe('filled');
    expect(await requestNow()).toMatchObject({ status: 'Filled', filledBy: MEMBER, filledWith: PERSON });
  });

  it('refuses a non-member before any change is sent', async () => {
    const { as, fake, requestNow } = setup();
    await expect(as(OUTSIDER).fillRequest({ teamId: TEAM, requestId: 'r1', accountId: PERSON })).rejects.toThrow(
      'Only members of this team and app admins',
    );
    await expect(as(OUTSIDER).openRequest({ teamId: TEAM, roleTitle: 'QA' })).rejects.toThrow('Only members');
    await expect(as(OUTSIDER).removeMember({ teamId: TEAM, accountId: PLACEHOLDER })).rejects.toThrow('Only members');
    await expect(as(OUTSIDER).assignEpic({ teamId: TEAM, issueKey: 'GROUPER-1' })).rejects.toThrow('Only members');
    expect(fake.ops('AddMembers')).toHaveLength(0);
    expect(fake.ops('RemoveMembers')).toHaveLength(0);
    expect(fake.jiraCalls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    expect((await requestNow()).status).toBe('Open');
  });

  it('lets an app admin who is not on the team do anything', async () => {
    const { as, fake } = setup();
    const admin = as(ADMIN, true);
    await admin.openRequest({ teamId: TEAM, roleTitle: 'QA' });
    expect((await admin.fillRequest({ teamId: TEAM, requestId: 'r1', accountId: PERSON })).status).toBe('filled');
    expect((await admin.removeMember({ teamId: TEAM, accountId: PLACEHOLDER })).status).toBe('removed');
    expect((await admin.assignEpic({ teamId: TEAM, issueKey: 'GROUPER-1' })).ok).toBe(true);
    await admin.disconnectTeam({ teamId: TEAM });
    expect(fake.teams.get(TEAM)!.members).not.toContain(PLACEHOLDER);
  });

  it('refuses settings, export and disconnect to anyone but an admin', async () => {
    const { as } = setup();
    await expect(as(MEMBER).saveSettings({ placeholderAccountId: PERSON })).rejects.toThrow('Only app admins');
    await expect(as(MEMBER).exportLogCsv()).rejects.toThrow('Only app admins');
    await expect(as(MEMBER).disconnectTeam({ teamId: TEAM })).rejects.toThrow('Only app admins');
  });
});

describe('fill', () => {
  it('marks a request Filled only after a read shows the person', async () => {
    const { as, fake, requestNow, log } = setup();
    fake.lagReads = 8;
    const first = await as(MEMBER).fillRequest({ teamId: TEAM, requestId: 'r1', accountId: PERSON });
    expect(first.status).toBe('pending');
    expect(await requestNow()).toMatchObject({ status: 'Open', pendingFill: { accountId: PERSON } });

    const second = await as(MEMBER).confirmFill({ teamId: TEAM, requestId: 'r1' });
    expect(second.status).toBe('filled');
    expect(await requestNow()).toMatchObject({ status: 'Filled', filledWith: PERSON });
    expect(fake.ops('AddMembers')).toHaveLength(1);
    expect((await log()).map((e) => [e.action, e.actorAccountId, e.targetAccountId, e.result])).toEqual([
      ['fill "Backend engineer"', MEMBER, PERSON, 'OK'],
    ]);
  });

  it('leaves the request Open when the person never shows, without resending', async () => {
    const { as, fake, requestNow, log } = setup();
    fake.lagReads = 1_000;
    let r = await as(MEMBER).fillRequest({ teamId: TEAM, requestId: 'r1', accountId: PERSON });
    while (r.status === 'pending') r = await as(MEMBER).confirmFill({ teamId: TEAM, requestId: 'r1' });
    expect(r.status).toBe('unconfirmed');
    expect((await requestNow()).status).toBe('Open');
    expect((await requestNow()).pendingFill).toBeUndefined();
    expect(fake.ops('AddMembers')).toHaveLength(1);
    expect((await log())[0].result).toMatch(/^not confirmed/);
  });

  it('leaves the request Open and logs Atlassian\'s error when the add fails', async () => {
    const { as, fake, requestNow, log } = setup();
    fake.deny.add(`AddMembers:${TEAM}`);
    const r = await as(MEMBER).fillRequest({ teamId: TEAM, requestId: 'r1', accountId: PERSON });
    expect(r).toMatchObject({ status: 'failed', error: 'The caller is not permitted to change this team | NotPermitted' });
    expect((await requestNow()).status).toBe('Open');
    expect((await requestNow()).pendingFill).toBeUndefined();
    const [entry] = await log();
    expect(entry).toMatchObject({ actorAccountId: MEMBER, targetAccountId: PERSON, result: 'PERMISSION_DENIED: The caller is not permitted to change this team | NotPermitted', traceId: 'trace-1' });
  });

  it('offers to remove Placeholder after a fill, and makes every Teams call as the app', async () => {
    const { as, fake } = setup();
    const r = await as(MEMBER).fillRequest({ teamId: TEAM, requestId: 'r1', accountId: PERSON });
    expect(r.offerRemovePlaceholder).toBe(PLACEHOLDER);
    expect(fake.requests.every((q) => q.calledAs === 'app')).toBe(true);
  });
});

describe('remove', () => {
  it("refuses to remove the app's own account, even for an admin", async () => {
    const { as, fake } = setup();
    await expect(as(ADMIN, true).removeMember({ teamId: TEAM, accountId: APP_ACCOUNT })).rejects.toThrow("The app's own account can't be removed");
    await expect(as(MEMBER).removeMember({ teamId: TEAM, accountId: `ari:cloud:identity::user/${APP_ACCOUNT}` })).rejects.toThrow(
      "The app's own account can't be removed",
    );
    expect(fake.ops('RemoveMembers')).toHaveLength(0);
  });

  it('removes Placeholder like anyone else and confirms with a read', async () => {
    const { as, fake, log } = setup();
    expect((await as(MEMBER).removeMember({ teamId: TEAM, accountId: PLACEHOLDER })).status).toBe('removed');
    expect(fake.teams.get(TEAM)!.members).toEqual([APP_ACCOUNT, MEMBER]);
    expect((await log())[0]).toMatchObject({ action: 'remove member', targetAccountId: PLACEHOLDER, result: 'OK' });
  });
});

describe('connect', () => {
  const OTHER = '99999999-8888-7777-6666-555555555555';

  it.each([
    ['verified', { isVerified: true }],
    ['of a verified team type (synced)', { type: { name: 'HR teams', verified: true, default: 'VERIFIED' } }],
  ])('refuses a team that is %s', async (_, flags) => {
    const s = setup();
    s.fake.add({ id: OTHER, displayName: 'Synced', members: [MEMBER, APP_ACCOUNT], ...flags });
    await expect(s.as(MEMBER).connectTeam({ teamRef: OTHER })).rejects.toThrow(/This team's members come from .*so they can't be changed here/);
    expect(await s.store.get(keys.team(OTHER))).toBeUndefined();
  });

  it('asks for the app to be added, then connects once a read shows it', async () => {
    const s = setup();
    s.fake.add({ id: OTHER, displayName: 'Made by hand', members: [MEMBER] });
    const url = `https://example.atlassian.net/jira/people/team/${OTHER}?cloudId=x`;
    expect(await s.as(MEMBER).connectTeam({ teamRef: url })).toMatchObject({ status: 'needsApp', appAccountId: APP_ACCOUNT });
    s.fake.teams.get(OTHER)!.members.push(APP_ACCOUNT);
    expect(await s.as(MEMBER).connectTeam({ teamRef: url })).toMatchObject({ status: 'connected', team: { createdByApp: false } });
  });

  it('refuses someone who is not on the team', async () => {
    const s = setup();
    s.fake.add({ id: OTHER, members: [MEMBER, APP_ACCOUNT] });
    await expect(s.as(OUTSIDER).connectTeam({ teamRef: OTHER })).rejects.toThrow('Only members of that team and app admins');
  });
});

describe('create', () => {
  it('creates the team with Placeholder and the app, then adds the creator', async () => {
    const s = setup();
    const r = await s.as(OUTSIDER).createTeam({ name: 'New squad', placeholderAccountId: PLACEHOLDER });
    expect(r.error).toBeNull();
    const created = s.fake.ops('CreateTeam')[0].variables.input as { members: string[]; membershipSettings: string };
    expect(created.membershipSettings).toBe('MEMBER_INVITE');
    expect(created.members).toEqual([`ari:cloud:identity::user/${PLACEHOLDER}`, `ari:cloud:identity::user/${APP_ACCOUNT}`]);
    expect(s.fake.teams.get(r.team!.teamId)!.members).toEqual([PLACEHOLDER, APP_ACCOUNT, OUTSIDER]);
    expect(await s.store.get(keys.team(r.team!.teamId))).toMatchObject({ createdByApp: true, connectedBy: OUTSIDER });
  });
});

describe('parseTeamRef', () => {
  it('accepts an ID, an ARI or a team page URL', () => {
    expect(parseTeamRef(TEAM)).toBe(TEAM);
    expect(parseTeamRef(`ari:cloud:identity::team/${TEAM}`)).toBe(TEAM);
    expect(parseTeamRef(`https://home.atlassian.com/o/abc/people/team/${TEAM}?cloudId=x`)).toBe(TEAM);
    expect(parseTeamRef('not a team')).toBeUndefined();
  });
});
