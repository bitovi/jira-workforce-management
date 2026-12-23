import type { LiveTest, TestPart } from '../runner';
import { verdictDetail } from '../runner';
import { phase } from './helpers';

const read = (as: 'user' | 'app') =>
  phase(`read members as ${as}`, async (ctx) => {
    const teamId = ctx.need(
      ctx.setup.manualTeamId,
      'setup',
      'Enter the ID of the team made by hand (Manager and Candidate) in setup.',
    );
    const expected = [ctx.account('Manager'), ctx.account('Candidate')];
    const r = await ctx.teams(as).readTeam(teamId);
    const info = as === 'app';
    if (!r.verdict.ok || !r.members) {
      ctx.step(`read as ${as}`, r.verdict.ok ? 'INCONCLUSIVE' : r.verdict.outcome, verdictDetail(r.verdict), info);
      return;
    }
    const missing = expected.filter((id) => !r.members!.includes(id));
    ctx.note(`As ${as}: members ${ctx.names(r.members)}; permissions ${(r.team?.permissions ?? []).join(', ') || '(none)'}; ${r.pages} page(s).`);
    ctx.step(
      `read as ${as}`,
      missing.length ? 'INCONCLUSIVE' : 'WORKS',
      missing.length ? `missing ${ctx.names(missing)}; got ${ctx.names(r.members)}` : `got ${ctx.names(r.members)}`,
      info,
    );
  });

export const test01Main: TestPart = {
  key: 'main',
  title: 'Read members as user, then as app',
  roles: ['Admin', 'Manager'],
  calledAs: 'user',
  instructions: 'First create a team by hand in Atlassian with Manager and Candidate, and enter its ID in setup.',
  phases: [read('user'), read('app')],
};

export const test01: LiveTest = {
  id: '1',
  question: "Can Forge read a team's members?",
  signedInAs: 'Admin, Manager',
  mustPass: 'Yes',
  parts: [test01Main],
};
