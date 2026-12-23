import { advance, startRun, type Env, type TestPart } from './runner';
import { keys, memoryStore } from './store';
import { FakeTeamsApi, ok } from './testing/fakes';
import { test03Main } from './tests/test03';
import type { Caller } from './transport';
import type { Result } from './types';

const ACCOUNTS = { Admin: 'adm', Manager: 'mgr', Outsider: 'out', Candidate: 'cand', Placeholder: 'ph' };

async function runToEnd(env: Env & { clock: { t: number } }, part: TestPart) {
  const state = await startRun(env, part, { testId: '3', ranBy: 'Manager', accountId: 'mgr', cloudId: 'site-ok' });
  for (let i = 0; i < 200; i++) {
    const r = await advance(env, part, state.runId);
    if (r.done) return r.result as Result;
    env.clock.t += r.waitMs ?? 0;
  }
  throw new Error('run did not finish');
}

function makeEnv(user: Caller, app: Caller) {
  const clock = { t: Date.UTC(2026, 11, 22) };
  const store = memoryStore({ [keys.setup]: { accounts: ACCOUNTS } });
  const env: Env & { clock: typeof clock } = { store, user, app, allowedCloudIds: ['site-ok'], now: () => clock.t, clock };
  return env;
}

describe('runner', () => {
  it('runs test 3 to WORKS when every change shows in a read', async () => {
    const api = new FakeTeamsApi();
    const env = makeEnv(api.caller('user'), api.caller('app'));
    const result = await runToEnd(env, test03Main);

    expect(result.outcome).toBe('WORKS');
    expect(result.passed).toBe(true);
    const team = [...api.teams.values()][0];
    expect(team.displayName).toMatch(/^ZZ-FEAS-\w+-3-invite$/);
    expect(team.members.sort()).toEqual(['cand', 'mgr', 'ph']);
    expect(await env.store.get(keys.team(team.id))).toBeDefined();
    expect(await env.store.get(keys.run(result.runId))).toBeUndefined();
    expect(api.requests.filter((r) => r.op === 'AddMembers')).toHaveLength(3);
  });

  it('is INCONCLUSIVE, not WORKS, when an accepted change never shows within 60 seconds', async () => {
    const api = new FakeTeamsApi();
    const real = api.caller('user');
    // The API accepts the add, but reads never show Candidate.
    const hiding: Caller = {
      ...real,
      graph: async (query, variables) => {
        const res = await real.graph(query, variables);
        if (!query.includes('query TeamMembers')) return res;
        const body = JSON.parse(await res.text());
        const members = body.data.team.teamV2.members;
        members.nodes = members.nodes.filter((n: { member: { accountId: string } }) => n.member.accountId !== 'cand');
        return ok(body);
      },
    };
    const env = makeEnv(hiding, api.caller('app'));
    const result = await runToEnd(env, test03Main);

    expect(result.outcome).toBe('INCONCLUSIVE');
    expect(result.passed).toBe(false);
    const step = result.steps.find((s) => s.name === 'Candidate is a full member');
    expect(step?.detail).toContain('not visible after 60.0s');
    // Intermediate poll reads are dropped; the first and the last are kept.
    expect(result.notes).toContain('intermediate poll reads were not stored');
  });
});
