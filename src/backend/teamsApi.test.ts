import { createTeam, readTeam } from './teamsApi';
import { FakeTeamsApi, response } from './testing/fakes';
import { Recorder, type Caller, type RawResponse } from './transport';

const callerFrom = (graph: Caller['graph']): Caller => ({ calledAs: 'user', graph, jira: async () => response(500, '') });

describe('readTeam', () => {
  it('pages through every member', async () => {
    const api = new FakeTeamsApi();
    const members = Array.from({ length: 7 }, (_, i) => `acc-${i}`);
    api.add({ id: 't1', members });
    const recorder = new Recorder();
    const r = await readTeam({ caller: api.caller(), recorder }, { cloudId: 'c', teamId: 'ari:cloud:identity::team/t1', pageSize: 3 });
    expect(r.verdict.ok).toBe(true);
    expect(r.members).toEqual(members);
    expect(r.pages).toBe(3);
    expect(api.requests.map((q) => q.variables.after ?? null)).toEqual([null, '3', '6']);
  });
});

describe('send', () => {
  const input = { cloudId: 'c', displayName: 'ZZ-FEAS-r-2', description: '', membershipSettings: 'OPEN' as const, memberAccountIds: [] };

  it('does not resend a mutation after a timeout', async () => {
    let calls = 0;
    const caller = callerFrom(() => {
      calls++;
      return new Promise<RawResponse>(() => undefined);
    });
    const recorder = new Recorder();
    const r = await createTeam({ caller, recorder, opts: { timeoutMs: 5 } }, input);
    expect(calls).toBe(1);
    expect(r.verdict).toMatchObject({ ok: false, outcome: 'INCONCLUSIVE' });
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0].response).toMatchObject({ timedOut: true });
  });

  it('hands a late answer to onLateResponse, so a team created anyway can be saved', async () => {
    let resolve!: (r: RawResponse) => void;
    const caller = callerFrom(() => new Promise<RawResponse>((r) => (resolve = r)));
    const late = vi.fn();
    await createTeam({ caller, recorder: new Recorder(), opts: { timeoutMs: 5 } }, input, { onLateResponse: late });
    resolve(response(200, { data: { team: { createTeam: { success: true, errors: [], team: { id: 't9' } } } } }));
    await vi.waitFor(() => expect(late).toHaveBeenCalled());
  });

  it('resends only after a 429', async () => {
    const answers = [response(429, '', { 'retry-after': '0' }), response(500, 'boom')];
    let calls = 0;
    const caller = callerFrom(async () => answers[calls++]);
    const r = await createTeam({ caller, recorder: new Recorder(), opts: { sleep: async () => undefined } }, input);
    expect(calls).toBe(2);
    expect(r.verdict.ok).toBe(false);
  });
});
