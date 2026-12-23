import type { LiveTest, PhaseCtx, TestPart } from '../runner';
import { expectMembers, mutatePhase, phase } from './helpers';

const team = (ctx: PhaseCtx) => ctx.vars.team as string;
const before = (ctx: PhaseCtx) => (ctx.vars.before as string[]) ?? [];
const without = (ctx: PhaseCtx, ...names: ('Placeholder' | 'Candidate')[]) => {
  const drop = names.map((n) => ctx.account(n));
  return before(ctx).filter((id) => !drop.includes(id));
};

export const test04Main: TestPart = {
  key: 'main',
  title: 'On the test 3 team: remove Placeholder, remove Candidate, add Candidate back',
  roles: ['Manager'],
  calledAs: 'user',
  instructions: 'Run test 3 first; this uses its team.',
  phases: [
    phase('load test 3 team', async (ctx) => {
      ctx.vars.team = ctx.need(await ctx.fixture<string>('test3Team'), 'load test 3 team', 'No team from test 3 on this site. Run test 3 first.');
    }),
    phase('snapshot members', async (ctx) => {
      const r = await ctx.teams().readTeam(team(ctx));
      ctx.require(r.verdict, 'snapshot members');
      const members = r.members ?? [];
      const needed = [ctx.account('Placeholder'), ctx.account('Candidate')];
      if (!needed.every((id) => members.includes(id))) {
        ctx.step('snapshot members', 'INCONCLUSIVE', `Expected Placeholder and Candidate on the team; found ${ctx.names(members)}. Rerun test 3.`);
        ctx.stop();
      }
      ctx.vars.before = members;
      ctx.note(`Before: ${ctx.names(members)}.`);
    }),
    mutatePhase('remove Placeholder', (ctx) => ctx.teams().removeMembers(team(ctx), [ctx.account('Placeholder')]), { required: true }),
    expectMembers('Placeholder gone, nobody else changed', {
      teamVar: 'team',
      exactly: (ctx) => without(ctx, 'Placeholder'),
      required: true,
    }),
    mutatePhase('remove Candidate', (ctx) => ctx.teams().removeMembers(team(ctx), [ctx.account('Candidate')]), { required: true }),
    expectMembers('Candidate gone, nobody else changed', {
      teamVar: 'team',
      exactly: (ctx) => without(ctx, 'Placeholder', 'Candidate'),
      required: true,
    }),
    mutatePhase('add Candidate back', (ctx) => ctx.teams().addMembers(team(ctx), [ctx.account('Candidate')]), { required: true }),
    expectMembers('Candidate back, nobody else changed', {
      teamVar: 'team',
      exactly: (ctx) => without(ctx, 'Placeholder'),
      required: true,
    }),
  ],
};

export const test04: LiveTest = {
  id: '4',
  question: 'Can it remove the placeholder?',
  signedInAs: 'Manager',
  mustPass: 'Yes',
  parts: [test04Main],
};
