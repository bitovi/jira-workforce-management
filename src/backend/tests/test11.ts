import type { LiveTest, PhaseCtx } from '../runner';
import { verdictDetail } from '../runner';
import { createTeamPhase, expectMembers, mutatePhase, phase, pollUntil } from './helpers';
import { createEpicPhase, findTeamFieldPhase, readEpicTeam, setTeamPhase, teamIdOfField } from './test05';

const DATE_LIKE = /join|date|created|updated|since|start|end|time|added/i;
const newName = (ctx: PhaseCtx) => `${ctx.vars.teamName}-renamed`;
const nameIn = (value: unknown) =>
  value && typeof value === 'object' ? ((value as Record<string, unknown>).name ?? (value as Record<string, unknown>).title) : undefined;

export const test11: LiveTest = {
  id: '11',
  question: 'Does the API give join dates, and do IDs survive a rename?',
  signedInAs: 'Manager',
  mustPass: 'No',
  parts: [
    {
      key: 'main',
      title: 'Introspect TeamMemberV2; rename a team assigned to an epic',
      roles: ['Manager'],
      calledAs: 'user',
      phases: [
        phase('introspect TeamMemberV2', async (ctx) => {
          const r = await ctx.teams().typeFields('TeamMemberV2');
          if (!r.verdict.ok || !r.fields) {
            ctx.step('introspect TeamMemberV2', r.verdict.ok ? 'INCONCLUSIVE' : r.verdict.outcome, verdictDetail(r.verdict), true);
            ctx.note('Introspection failed; look the type up in the GraphQL explorer and record its fields by hand.');
            return;
          }
          const dated = r.fields.filter((f) => DATE_LIKE.test(f.name) || DATE_LIKE.test(f.description ?? ''));
          ctx.vars.fieldNames = r.fields.map((f) => f.name);
          ctx.note(`TeamMemberV2 fields: ${r.fields.map((f) => (f.description ? `${f.name} (${f.description})` : f.name)).join('; ')}.`);
          ctx.note(dated.length ? `Date-like fields: ${dated.map((f) => f.name).join(', ')}.` : 'No joined, created or updated date on TeamMemberV2.');
          ctx.step('introspect TeamMemberV2', 'WORKS', `${r.fields.length} fields; ${dated.length} date-like`, true);
        }),
        findTeamFieldPhase,
        createTeamPhase('create team', {
          varName: 'team',
          suffix: 'rename',
          membership: 'MEMBER_INVITE',
          members: (ctx) => [ctx.account('Placeholder')],
          required: true,
        }),
        expectMembers('team ready', { teamVar: 'team', has: ['Placeholder'], required: true }),
        createEpicPhase('rename epic'),
        setTeamPhase,
        pollUntil(
          'epic shows the team',
          async (ctx) => {
            const { verdict, value } = await readEpicTeam(ctx);
            ctx.vars.valueBefore = value;
            return { verdict, seen: teamIdOfField(value) === ctx.vars.team, detail: `Team value ${JSON.stringify(value)}` };
          },
          { required: true },
        ),
        mutatePhase(
          'rename team',
          (ctx) =>
            ctx.teams().updateTeam({
              teamId: ctx.vars.team as string,
              displayName: newName(ctx),
              description: 'Renamed by test 11. Safe to delete.',
            }),
          { required: true },
        ),
        pollUntil('teamV2 shows the new name, same ID', async (ctx) => {
          const r = await ctx.teams().readTeam(ctx.vars.team as string);
          return {
            verdict: r.verdict,
            seen: r.team?.displayName === newName(ctx) && r.team?.id === ctx.vars.team,
            detail: `name "${r.team?.displayName}", ID ${r.team?.id === ctx.vars.team ? 'unchanged' : 'CHANGED'}`,
          };
        }, { teamVar: 'team' }),
        pollUntil('epic shows the renamed team', async (ctx) => {
          const { verdict, value } = await readEpicTeam(ctx);
          ctx.vars.valueAfter = value;
          const name = nameIn(value);
          return {
            verdict,
            seen: teamIdOfField(value) === ctx.vars.team && (name === undefined || name === newName(ctx)),
            detail: `Team value ${JSON.stringify(value)}`,
          };
        }),
      ],
      conclude(ctx) {
        const before = ctx.vars.valueBefore;
        const after = ctx.vars.valueAfter;
        if (after !== undefined) {
          ctx.note(`Epic's Team value before: ${JSON.stringify(before)}; after the rename: ${JSON.stringify(after)}.`);
          ctx.note(`Team ID on the epic ${teamIdOfField(before) === teamIdOfField(after) ? 'did not change' : 'CHANGED'} on rename.`);
          if (nameIn(after) === undefined) ctx.note('The field holds no name; the name must be read from Teams.');
        }
        ctx.state.passed = null;
      },
    },
  ],
};
