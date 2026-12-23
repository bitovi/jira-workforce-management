import type { LiveTest, PhaseCtx, TestPart } from '../runner';
import { verdictDetail } from '../runner';
import { createTeamPhase, expectMembers, mutatePhase, phase } from './helpers';

const team = (ctx: PhaseCtx) => ctx.vars.team as string;

export const test03Main: TestPart = {
  key: 'main',
  title: 'Add Candidate to a new MEMBER_INVITE team that Manager is on',
  roles: ['Manager'],
  calledAs: 'user',
  phases: [
    createTeamPhase('create MEMBER_INVITE team', {
      varName: 'team',
      suffix: 'invite',
      membership: 'MEMBER_INVITE',
      members: (ctx) => [ctx.account('Placeholder')],
      required: true,
      fixture: 'test3Team',
    }),
    expectMembers('team has Placeholder', {
      teamVar: 'team',
      has: ['Placeholder'],
      required: true,
      onRead: (ctx, members) => {
        ctx.vars.managerOnTeam = members.includes(ctx.account('Manager'));
      },
    }),
    mutatePhase('add Manager (not auto-added)', (ctx) => ctx.teams().addMembers(team(ctx), [ctx.account('Manager')]), {
      required: true,
      skip: (ctx) => ctx.vars.managerOnTeam === true,
    }),
    expectMembers('Manager is on the team', {
      teamVar: 'team',
      has: ['Manager'],
      required: true,
      skip: (ctx) => ctx.vars.managerOnTeam === true,
    }),
    mutatePhase('add Candidate', (ctx) => ctx.teams().addMembers(team(ctx), [ctx.account('Candidate')]), { required: true }),
    expectMembers('Candidate is a full member', {
      teamVar: 'team',
      has: ['Candidate', 'Manager', 'Placeholder'],
      required: true,
    }),
    phase('add Candidate again', async (ctx) => {
      const r = await ctx.teams().addMembers(team(ctx), [ctx.account('Candidate')]);
      ctx.vars.secondAdd = r.verdict.ok ? 'accepted' : verdictDetail(r.verdict);
      ctx.note(`Adding Candidate again: ${r.verdict.ok ? 'accepted with no error' : verdictDetail(r.verdict)}. Raw response is in calls.`);
    }),
  ],
  conclude(ctx) {
    const full = ctx.state.steps.find((s) => s.name === 'Candidate is a full member');
    if (full && full.outcome !== 'WORKS') {
      ctx.note('Candidate never showed as a FULL_MEMBER: check the team page for a pending invitation.');
    }
  },
};

export const test03: LiveTest = {
  id: '3',
  question: 'Can it add someone?',
  signedInAs: 'Manager',
  mustPass: 'Yes',
  parts: [test03Main],
};
