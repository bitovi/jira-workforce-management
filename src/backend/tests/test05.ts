import { rawTeamId } from '../ids';
import type { LiveTest, PhaseCtx, TestPart } from '../runner';
import { TEAM_FIELD_TYPE } from '../jira';
import { keys } from '../store';
import { phase, pollUntil } from './helpers';

/** The Team field's value can be a raw ID or an object; returns the team ID either way. */
export const teamIdOfField = (value: unknown): string | undefined => {
  if (typeof value === 'string') return rawTeamId(value);
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    const id = v.id ?? v.teamId;
    return typeof id === 'string' ? rawTeamId(id) : undefined;
  }
  return undefined;
};

export const findTeamFieldPhase = phase('find Team field', async (ctx) => {
  const r = await ctx.jira().findTeamField();
  ctx.require(r.verdict, 'find Team field');
  ctx.vars.fieldId = r.fieldId;
  await ctx.store.set(keys.teamFieldId, r.fieldId);
  ctx.note(`Team field: ${r.fieldId} ("${r.name}"), schema.custom ${r.type}. All Team-type fields: ${r.candidates?.join('; ')}.`);
  if (r.type !== TEAM_FIELD_TYPE) {
    ctx.note(`Spec difference: the spec names schema.custom ${TEAM_FIELD_TYPE}; this site's field is ${r.type}.`);
  }
});

export const createEpicPhase = (suffix: string) =>
  phase('create epic', async (ctx) => {
    const spaceKey = ctx.need(ctx.setup.spaceKey, 'create epic', 'Enter the Jira space key in setup.');
    const r = await ctx.jira().createWorkItem({
      spaceKey,
      workType: 'Epic',
      summary: `ZZ-FEAS-${ctx.state.runId}-${ctx.state.testId} ${suffix}`,
      labels: ['zz-feas'],
    });
    ctx.require(r.verdict, 'create epic');
    ctx.vars.epic = r.key;
    ctx.note(`Created epic ${r.key}.`);
  });

export const setTeamPhase = phase('set Team field', async (ctx) => {
  const r = await ctx.jira().setTeamField(ctx.vars.epic as string, ctx.vars.fieldId as string, ctx.vars.team as string);
  ctx.require(r.verdict, 'set Team field');
  ctx.markChange();
});

export const readEpicTeam = async (ctx: PhaseCtx) => {
  const fieldId = ctx.vars.fieldId as string;
  const r = await ctx.jira().getFields(ctx.vars.epic as string, [fieldId]);
  return { verdict: r.verdict, value: r.fields?.[fieldId] };
};

export const test05Main: TestPart = {
  key: 'main',
  title: 'Assign a Placeholder-only team to a new epic, read it back and find it with JQL',
  roles: ['Manager'],
  calledAs: 'user',
  instructions:
    'Uses the Placeholder-only team from test 2 if it produced one; otherwise create one by hand and enter its ID in setup.',
  phases: [
    findTeamFieldPhase,
    phase('choose Placeholder-only team', async (ctx) => {
      const fromTest2 = await ctx.fixture<string>('placeholderOnlyTeam');
      const teamId = ctx.need(
        fromTest2 ?? ctx.setup.placeholderTeamId,
        'choose team',
        'Test 2 left no Placeholder-only team; create one by hand and enter its ID in setup.',
      );
      ctx.vars.team = rawTeamId(teamId);
      const r = await ctx.teams().readTeam(teamId);
      ctx.require(r.verdict, 'read the chosen team');
      const placeholder = ctx.account('Placeholder');
      const only = r.members?.length === 1 && r.members[0] === placeholder;
      ctx.note(`Team from ${fromTest2 ? 'test 2' : 'setup'}; members ${ctx.names(r.members)}.`);
      if (!only) {
        ctx.step(
          'team is Placeholder-only',
          'INCONCLUSIVE',
          `The team must have only Placeholder; it has ${ctx.names(r.members)}. Fix the team, then rerun.`,
        );
        ctx.stop();
      }
    }),
    createEpicPhase('epic'),
    setTeamPhase,
    pollUntil('epic shows the team', async (ctx) => {
      const { verdict, value } = await readEpicTeam(ctx);
      ctx.vars.teamValue = value;
      return {
        verdict,
        seen: teamIdOfField(value) === ctx.vars.team,
        detail: `Team value ${JSON.stringify(value)}`,
      };
    }),
    pollUntil('JQL finds the epic', async (ctx) => {
      const team = ctx.vars.team as string;
      // The spec's form first; if Jira rejects it, the quoted form, noted as a difference.
      const spec = `"Team[Team]" = ${team}`;
      const quoted = `"Team[Team]" = "${team}"`;
      let jql = (ctx.vars.jql as string) ?? spec;
      let r = await ctx.jira().searchJql(jql);
      if (!r.verdict.ok && r.verdict.outcome === 'BAD_QUERY' && jql === spec) {
        ctx.note(`Jira rejected the spec's JQL (${r.verdict.reason}); used the quoted form instead.`);
        jql = quoted;
        r = await ctx.jira().searchJql(jql);
      }
      ctx.vars.jql = jql;
      return { verdict: r.verdict, seen: !!r.keys?.includes(ctx.vars.epic as string), detail: `JQL ${jql} returned ${r.keys?.length ?? 0} item(s)` };
    }),
  ],
  conclude(ctx) {
    const value = ctx.vars.teamValue;
    if (value === undefined) return;
    const shape =
      value && typeof value === 'object' ? `object with keys ${Object.keys(value).join(', ')}` : `${typeof value} ${JSON.stringify(value)}`;
    const matches =
      !!value && typeof value === 'object' && 'id' in (value as object) && 'name' in (value as object);
    ctx.note(`Team field value shape: ${shape}. jira-timeline-report expects { id, name }: ${matches ? 'matches' : 'does NOT match'}.`);
  },
};

export const test05: LiveTest = {
  id: '5',
  question: 'Can an empty team be assigned to an epic?',
  signedInAs: 'Manager',
  mustPass: 'Yes',
  parts: [test05Main],
};
