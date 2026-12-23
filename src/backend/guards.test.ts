import { GuardError, GuardedTeams, allowedCloudIds } from './guards';
import { memoryStore, keys } from './store';
import { FakeTeamsApi } from './testing/fakes';
import { Recorder } from './transport';

const setup = (cloudId = 'site-ok') => {
  const api = new FakeTeamsApi();
  const store = memoryStore();
  const teams = new GuardedTeams(
    { store, cloudId, testId: '3', runId: 'r1', allowed: ['site-ok'] },
    { caller: api.caller(), recorder: new Recorder() },
  );
  return { api, store, teams };
};

describe('guards', () => {
  it('parses ALLOWED_CLOUD_IDS, including ARIs', () => {
    expect(allowedCloudIds('a, b\nari:cloud:platform::site/c')).toEqual(['a', 'b', 'c']);
    expect(allowedCloudIds('')).toEqual([]);
  });

  it('refuses writes on a site that is not allowed, without sending anything', async () => {
    const { api, teams } = setup('other-site');
    await expect(teams.createTeam({ displayName: 'ZZ-FEAS-r1-3', membershipSettings: 'OPEN', memberAccountIds: [] })).rejects.toThrow(GuardError);
    expect(api.requests).toHaveLength(0);
  });

  it('refuses team names without the ZZ-FEAS- prefix', async () => {
    const { teams } = setup();
    await expect(teams.createTeam({ displayName: 'Real team', membershipSettings: 'OPEN', memberAccountIds: [] })).rejects.toThrow(GuardError);
  });

  it('refuses to change a team this app did not save', async () => {
    const { api, teams } = setup();
    api.add({ id: 'someone-elses' });
    await expect(teams.addMembers('someone-elses', ['a'])).rejects.toThrow(GuardError);
    await expect(teams.deleteTeam('ari:cloud:identity::team/someone-elses')).rejects.toThrow(GuardError);
    expect(api.requests).toHaveLength(0);
  });

  it('saves a created team at once, and then allows changing it', async () => {
    const { api, store, teams } = setup();
    const created = await teams.createTeam({ displayName: 'ZZ-FEAS-r1-3', membershipSettings: 'OPEN', memberAccountIds: [] });
    const id = created.team!.id;
    expect(await store.get(keys.team(id))).toMatchObject({ teamId: id, displayName: 'ZZ-FEAS-r1-3', createdAs: 'user' });
    const added = await teams.addMembers(id, ['a']);
    expect(added.verdict.ok).toBe(true);
    expect(api.teams.get(id)!.members).toEqual(['a']);
  });
});
