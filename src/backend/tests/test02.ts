import type { LiveTest, Phase, PhaseCtx, TestPart } from '../runner';
import { accepted, createTeamPhase, expectMembers, mutatePhase, pollUntil } from './helpers';

type Kind = { label: 'OPEN' | 'MEMBER_INVITE'; v: 'open' | 'invite' };
const KINDS: Kind[] = [
  { label: 'OPEN', v: 'open' },
  { label: 'MEMBER_INVITE', v: 'invite' },
];

const removeName = (k: Kind) => `remove creator from ${k.label} team`;
const renameName = (k: Kind) => `creator renames ${k.label} team`;
const teamOf = (ctx: PhaseCtx, k: Kind) => ctx.vars[k.v] as string;

const creatorPhases = (k: Kind): Phase[] => [
  mutatePhase(removeName(k), (ctx) => ctx.teams().removeMembers(teamOf(ctx, k), [ctx.state.accountId]), {
    info: true,
    skip: (ctx) => ctx.vars[`${k.v}CreatorAdded`] !== true,
  }),
  expectMembers(`creator gone from ${k.label} team`, {
    teamVar: k.v,
    lacks: (ctx) => [ctx.state.accountId],
    has: ['Placeholder'],
    info: true,
    skip: (ctx) => !accepted(ctx, removeName(k)),
    onRead: (ctx, members) => {
      if (members.length === 1 && members[0] === ctx.setup.accounts.Placeholder) {
        ctx.vars.placeholderOnly = teamOf(ctx, k);
      }
    },
  }),
  // A rename is a change the read can confirm, so it shows whether the creator still manages the team.
  mutatePhase(
    renameName(k),
    (ctx) =>
      ctx.teams().updateTeam({
        teamId: teamOf(ctx, k),
        displayName: `${ctx.vars[`${k.v}Name`]}-ctl`,
        description: 'Control check after the creator left. Safe to delete.',
      }),
    { info: true, skip: (ctx) => !accepted(ctx, removeName(k)) },
  ),
  pollUntil(
    `rename visible on ${k.label} team`,
    async (ctx) => {
      const r = await ctx.teams().readTeam(teamOf(ctx, k));
      const want = `${ctx.vars[`${k.v}Name`]}-ctl`;
      ctx.vars[`${k.v}PermissionsAfter`] = r.team?.permissions;
      return {
        verdict: r.verdict,
        seen: r.team?.displayName === want,
        detail: `name "${r.team?.displayName}"; creator's permissions now ${(r.team?.permissions ?? []).join(', ') || '(none)'}`,
      };
    },
    { info: true, teamVar: k.v, skip: (ctx) => !accepted(ctx, renameName(k)) },
  ),
];

export const test02Main: TestPart = {
  key: 'main',
  title: 'Create OPEN and MEMBER_INVITE teams with Placeholder, then remove the creator',
  roles: ['Admin', 'Manager'],
  calledAs: 'user',
  phases: [
    ...KINDS.map((k) =>
      createTeamPhase(`create ${k.label} team`, {
        varName: k.v,
        suffix: k.v,
        membership: k.label,
        members: (ctx) => [ctx.account('Placeholder')],
      }),
    ),
    ...KINDS.map((k) =>
      expectMembers(`${k.label} team has Placeholder`, {
        teamVar: k.v,
        has: ['Placeholder'],
        onRead: (ctx, members) => {
          ctx.vars[`${k.v}CreatorAdded`] = members.includes(ctx.state.accountId);
        },
      }),
    ),
    ...KINDS.flatMap(creatorPhases),
    {
      name: 'save placeholder-only team for test 5',
      run: async (ctx) => {
        if (typeof ctx.vars.placeholderOnly === 'string') await ctx.setFixture('placeholderOnlyTeam', ctx.vars.placeholderOnly);
      },
    },
  ],
  conclude(ctx) {
    for (const k of KINDS) {
      const added = ctx.vars[`${k.v}CreatorAdded`];
      ctx.note(`${k.label}: creator auto-added = ${added === undefined ? 'unknown' : String(added)}.`);
      if (accepted(ctx, removeName(k))) {
        const renamed = ctx.state.steps.find((s) => s.name === `rename visible on ${k.label} team`);
        const lost = !accepted(ctx, renameName(k)) || renamed?.outcome !== 'WORKS';
        ctx.note(
          lost
            ? `${k.label}: removing the creator cost them control. The product must keep a manager on the team or rely on admin-granted rights.`
            : `${k.label}: the creator still manages the team after leaving it.`,
        );
      }
    }
    if (ctx.vars.placeholderOnly) ctx.note('Saved a Placeholder-only team for test 5.');
  },
};

export const test02: LiveTest = {
  id: '2',
  question: 'Can it create a team with a placeholder?',
  signedInAs: 'Admin, Manager',
  mustPass: 'Yes',
  parts: [test02Main],
};
