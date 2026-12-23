import type { LiveTest, PhaseCtx, TestPart } from '../runner';
import { accepted, createTeamPhase, expectMembers, mutatePhase } from './helpers';

const others = (ctx: PhaseCtx) => ((ctx.vars.lastMembers as string[]) ?? []).filter((id) => id !== ctx.account('Placeholder'));
const stepOutcome = (ctx: PhaseCtx, name: string) => ctx.state.steps.find((s) => s.name === name);

export const test06: LiveTest = {
  id: '6',
  question: 'Can a team have no members?',
  signedInAs: 'Manager',
  mustPass: 'No',
  parts: [
    {
      key: 'main',
      title: 'Create a team with no members; remove the last member of another',
      roles: ['Manager'],
      calledAs: 'user',
      phases: [
        createTeamPhase('create team with members: []', {
          varName: 'empty',
          suffix: 'empty',
          membership: 'MEMBER_INVITE',
          members: () => [],
          info: true,
        }),
        expectMembers('read the empty team', {
          teamVar: 'empty',
          info: true,
          onRead: (ctx, members) => {
            ctx.vars.emptyMembers = members;
          },
        }),
        createTeamPhase('create team with Placeholder', {
          varName: 'last',
          suffix: 'last',
          membership: 'MEMBER_INVITE',
          members: (ctx) => [ctx.account('Placeholder')],
          required: true,
        }),
        expectMembers('second team has Placeholder', {
          teamVar: 'last',
          has: ['Placeholder'],
          required: true,
          onRead: (ctx, members) => {
            ctx.vars.lastMembers = members;
          },
        }),
        mutatePhase('remove everyone but Placeholder', (ctx) => ctx.teams().removeMembers(ctx.vars.last as string, others(ctx)), {
          required: true,
          skip: (ctx) => others(ctx).length === 0,
        }),
        expectMembers('only Placeholder left', {
          teamVar: 'last',
          exactly: (ctx) => [ctx.account('Placeholder')],
          required: true,
          skip: (ctx) => others(ctx).length === 0,
        }),
        mutatePhase('remove the last member', (ctx) => ctx.teams().removeMembers(ctx.vars.last as string, [ctx.account('Placeholder')]), {
          info: true,
        }),
        expectMembers('team has no members', {
          teamVar: 'last',
          exactly: () => [],
          info: true,
          skip: (ctx) => !accepted(ctx, 'remove the last member'),
        }),
      ],
      conclude(ctx) {
        const created = typeof ctx.vars.empty === 'string' && !stepOutcome(ctx, 'create team with members: []');
        const emptyMembers = ctx.vars.emptyMembers as string[] | undefined;
        const emptyAllowed = created && emptyMembers?.length === 0;
        ctx.note(
          !created
            ? `Create with members: [] refused: ${stepOutcome(ctx, 'create team with members: []')?.detail ?? 'no team returned'}.`
            : emptyAllowed
              ? 'Create with members: [] allowed, and the team has no members.'
              : `Create with members: [] allowed, but the team has members: ${ctx.names(emptyMembers)}.`,
        );
        const removeOk = accepted(ctx, 'remove the last member');
        const emptyAfter = stepOutcome(ctx, 'team has no members')?.outcome === 'WORKS';
        ctx.note(
          !removeOk
            ? `Removing the last member refused: ${stepOutcome(ctx, 'remove the last member')?.detail ?? 'did not run'}.`
            : emptyAfter
              ? 'Removing the last member allowed; the team is empty.'
              : 'Removing the last member was accepted, but the read never showed an empty team.',
        );
        const refusal = ctx.state.steps.find((s) => s.outcome !== 'WORKS');
        ctx.state.outcome = emptyAllowed && emptyAfter ? 'WORKS' : (refusal?.outcome ?? 'INCONCLUSIVE');
        ctx.state.passed = null;
      },
    } satisfies TestPart,
  ],
};
