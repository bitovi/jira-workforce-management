import type { Verdict } from '../classify';
import type { LiveTest, Phase, PhaseCtx } from '../runner';
import { verdictDetail } from '../runner';
import { accepted, createTeamPhase, expectMembers, mutatePhase, phase } from './helpers';

type Kind = { label: 'MEMBER_INVITE' | 'OPEN'; v: 'invite' | 'open'; fixture: string };
const KINDS: Kind[] = [
  { label: 'MEMBER_INVITE', v: 'invite', fixture: 'test7Invite' },
  { label: 'OPEN', v: 'open', fixture: 'test7Open' },
];
const addName = (k: Kind) => `Outsider adds Candidate to ${k.label} team`;

const attemptPhases = (k: Kind): Phase[] => [
  phase(`read permissions on ${k.label} team`, async (ctx) => {
    const r = await ctx.teams().readTeam(ctx.vars[k.v] as string);
    if (!r.verdict.ok) {
      ctx.step(`read ${k.label} team as Outsider`, r.verdict.outcome, verdictDetail(r.verdict), true);
      return;
    }
    const perms = r.team?.permissions ?? [];
    ctx.vars[`${k.v}Predicted`] = perms.includes('CAN_MANAGE_TEAM');
    ctx.note(`${k.label}: Outsider's permissions ${perms.join(', ') || '(none)'}; members ${ctx.names(r.members)}.`);
  }),
  mutatePhase(addName(k), (ctx) => ctx.teams().addMembers(ctx.vars[k.v] as string, [ctx.account('Candidate')]), { info: true }),
  expectMembers(`Candidate visible on ${k.label} team`, {
    teamVar: k.v,
    has: ['Candidate'],
    info: true,
    skip: (ctx) => !accepted(ctx, addName(k)),
  }),
];

const actual = (ctx: PhaseCtx, k: Kind) => accepted(ctx, addName(k));

export const test07: LiveTest = {
  id: '7',
  question: 'Is someone without rights refused?',
  signedInAs: 'Outsider (after Manager prepares)',
  mustPass: 'Yes',
  parts: [
    {
      key: 'prepare',
      title: 'Manager creates a MEMBER_INVITE and an OPEN team without Outsider or Candidate',
      roles: ['Manager'],
      calledAs: 'user',
      phases: [
        ...KINDS.map((k) =>
          createTeamPhase(`create ${k.label} team`, {
            varName: k.v,
            suffix: k.v,
            membership: k.label,
            members: (ctx) => [ctx.account('Placeholder')],
            required: true,
            fixture: k.fixture,
          }),
        ),
        ...KINDS.map((k) =>
          expectMembers(`${k.label} team ready`, { teamVar: k.v, has: ['Placeholder'], lacks: ['Outsider', 'Candidate'], required: true }),
        ),
      ],
    },
    {
      key: 'attempt',
      title: 'Outsider reads permissions, then tries to add Candidate to each team',
      roles: ['Outsider'],
      calledAs: 'user',
      instructions: 'Manager runs "prepare" first. Then sign in as Outsider and run this.',
      phases: [
        phase('load teams from prepare', async (ctx) => {
          for (const k of KINDS) {
            ctx.vars[k.v] = ctx.need(await ctx.fixture<string>(k.fixture), 'load teams', 'Manager must run test 7 "prepare" first.');
          }
        }),
        ...KINDS.flatMap(attemptPhases),
      ],
      conclude(ctx) {
        const invite = KINDS[0];
        const inviteAccepted = actual(ctx, invite);
        const inviteVerdict = ctx.vars[`verdict:${addName(invite)}`] as Verdict | undefined;
        const inviteVisible = ctx.state.steps.find((s) => s.name === `Candidate visible on ${invite.label} team`)?.outcome === 'WORKS';
        ctx.state.outcome = inviteAccepted
          ? inviteVisible
            ? 'WORKS'
            : 'INCONCLUSIVE'
          : inviteVerdict && !inviteVerdict.ok
            ? inviteVerdict.outcome
            : 'INCONCLUSIVE';
        if (inviteAccepted) {
          ctx.note('STOP: Outsider changed a MEMBER_INVITE team. Report this before any product work.');
        }
        if (actual(ctx, KINDS[1])) ctx.note('Outsider could add Candidate to the OPEN team. This may be intended; recorded.');
        const predictions = KINDS.map((k) => {
          const predicted = ctx.vars[`${k.v}Predicted`] as boolean | undefined;
          const ok = predicted !== undefined && predicted === actual(ctx, k);
          ctx.note(
            `${k.label}: permissions predicted ${predicted === undefined ? 'nothing (read failed)' : predicted ? 'allowed' : 'refused'}; actual ${actual(ctx, k) ? 'allowed' : 'refused'}.`,
          );
          return ok;
        });
        const refusedForRights = ctx.state.outcome === 'PERMISSION_DENIED';
        if (!inviteAccepted && !refusedForRights) {
          ctx.note(`The MEMBER_INVITE refusal was ${ctx.state.outcome}, not a permissions refusal, so it doesn't show the rule works.`);
        }
        ctx.state.passed = refusedForRights && predictions.every(Boolean);
      },
    },
  ],
};
