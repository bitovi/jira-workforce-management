import { cleanupStep } from './cleanup';
import { keys, memoryStore } from './store';
import { FakeTeamsApi } from './testing/fakes';
import { Recorder } from './transport';
import type { SavedTeam } from './types';

const saved = (teamId: string, createdAs: SavedTeam['createdAs'] = 'user'): SavedTeam => ({
  teamId,
  displayName: `ZZ-FEAS-r1-${teamId}`,
  testId: '2',
  runId: 'r1',
  createdAs,
  createdAt: '2026-12-22T00:00:00.000Z',
});

describe('cleanupStep', () => {
  it('keeps going after one deletion fails, and reports it', async () => {
    const api = new FakeTeamsApi();
    ['a', 'b', 'c'].forEach((id) => api.add({ id }));
    api.deny.add('DeleteTeam:b');
    const store = memoryStore({
      [keys.team('a')]: saved('a'),
      [keys.team('b')]: saved('b'),
      [keys.team('c')]: saved('c', 'app'),
      [keys.fixture('test3Team')]: 'a',
    });

    const report = await cleanupStep({
      store,
      cloudId: 'site-ok',
      allowedCloudIds: ['site-ok'],
      user: api.caller('user'),
      app: api.caller('app'),
      recorder: new Recorder(),
      passId: 'p1',
    });

    expect(report.done).toBe(true);
    expect(report.deleted).toEqual(['ZZ-FEAS-r1-a', 'ZZ-FEAS-r1-c']);
    expect(report.failed).toEqual([{ item: 'ZZ-FEAS-r1-b', reason: expect.stringContaining('Forbidden') }]);
    expect(report.leftBehind).toEqual(['team ZZ-FEAS-r1-b (b)']);
    expect([...api.teams.keys()]).toEqual(['b']);
    expect(api.requests.find((r) => r.variables.input && JSON.stringify(r.variables).includes('/c'))?.calledAs).toBe('app');
    // Fixtures stay while a saved team is left, so the tests that use them still point somewhere real.
    expect(await store.get(keys.fixture('test3Team'))).toBe('a');
  });

  it('refuses to delete anything on a site that is not allowed', async () => {
    const api = new FakeTeamsApi();
    api.add({ id: 'a' });
    const store = memoryStore({ [keys.team('a')]: saved('a') });
    const report = await cleanupStep({
      store,
      cloudId: 'elsewhere',
      allowedCloudIds: ['site-ok'],
      user: api.caller(),
      app: api.caller('app'),
      recorder: new Recorder(),
      passId: 'p1',
    });
    expect(report.deleted).toEqual([]);
    expect(report.failed[0].reason).toContain('ALLOWED_CLOUD_IDS');
    expect(api.requests).toHaveLength(0);
  });
});
