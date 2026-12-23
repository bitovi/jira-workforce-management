import { runBackgroundFill, type IssueUpdatedEvent } from './backgroundFill';
import { keys, memoryStore } from './store';
import { FakeTeamsApi, ok } from './testing/fakes';
import type { BackgroundArm } from './tests/test10';
import type { Caller } from './transport';
import type { Result } from './types';

// Like the real avi:jira:updated:issue payload: no labels on the issue.
const event: IssueUpdatedEvent = {
  atlassianId: 'mgr',
  issue: { key: 'FEAS-1', fields: { status: { name: 'Done', statusCategory: { key: 'done' } } } },
  changelog: { items: [{ field: 'status', toString: 'Done' }] },
};

function setup(labels: string[]) {
  const api = new FakeTeamsApi();
  api.add({ id: 'u', members: ['ph'] });
  api.add({ id: 'a', members: ['ph'] });
  const arm: BackgroundArm = { issueKey: 'FEAS-1', userTeam: 'u', appTeam: 'a', runId: 'r1', armedBy: 'mgr', armedAt: '' };
  const store = memoryStore({
    [keys.setup]: { accounts: { Manager: 'mgr', Candidate: 'cand', Placeholder: 'ph' } },
    [keys.backgroundArm]: arm,
    [keys.team('u')]: { teamId: 'u' },
    [keys.team('a')]: { teamId: 'a' },
  });
  const jiraPaths: string[] = [];
  const app: Caller = {
    ...api.caller('app'),
    jira: async (_method, path) => {
      jiraPaths.push(path);
      return ok({ key: 'FEAS-1', fields: { labels } });
    },
  };
  const deps = {
    event,
    cloudId: 'site-ok',
    allowedCloudIds: ['site-ok'],
    store,
    user: () => api.caller('background-user'),
    app,
    sleep: async () => undefined,
  };
  return { api, store, deps, jiraPaths };
}

describe('runBackgroundFill', () => {
  it('reads labels from Jira, since the event has none, and runs once', async () => {
    const { api, store, deps, jiraPaths } = setup(['teams-feasibility']);
    const result = (await runBackgroundFill(deps)) as Result;

    expect(jiraPaths).toEqual(['/rest/api/3/issue/FEAS-1?fields=labels']);
    expect(result).toMatchObject({ testId: '10', part: 'background', ranBy: 'Manager', outcome: 'WORKS' });
    expect(api.teams.get('u')!.members).toContain('cand');
    expect(api.teams.get('a')!.members).toContain('cand');
    expect(await store.get(keys.backgroundArm)).toBeUndefined();
    expect(await runBackgroundFill(deps)).toBe('ignored: not the armed work item');
  });

  it('ignores the armed work item when Jira says it lacks the label, and stays armed', async () => {
    const { api, store, deps } = setup(['other']);
    expect(await runBackgroundFill(deps)).toBe('ignored: no teams-feasibility label');
    expect(api.requests).toHaveLength(0);
    expect(await store.get(keys.backgroundArm)).toBeDefined();
  });
});
