/**
 * The prototype spec's checks C1, C2 and C4 (C3 is a look at the screen):
 * C1: once someone adds the app's account to a team they made, can the app change its members?
 * C2: can an app-made team of Placeholder and the app be set as an epic's Team, and does JQL find it?
 * C4: can the app read the members of a team it isn't on?
 */
import { assertAllowedSite, TEAM_PREFIX } from '../guards';
import type { LiveTest, PhaseCtx, TestPart } from '../runner';
import { verdictDetail } from '../runner';
import { keys } from '../store';
import * as teams from '../teamsApi';
import { accepted, createTeamPhase, expectMembers, mutatePhase, phase } from './helpers';
import { createEpicPhase, epicShowsTeam, findTeamFieldPhase, jqlFindsEpic, setTeamPhase } from './test05';

const appAccountPhase = phase("get the app's account", async (ctx) => {
  const r = await ctx.jira('app').myself();
  ctx.require(r.verdict, 'GET /myself as app');
  ctx.vars.appAccountId = r.accountId;
  await ctx.store.set(keys.appAccountId, r.accountId);
});

const manualTeam = (ctx: PhaseCtx) =>
  ctx.need(ctx.setup.manualTeamId, 'setup', 'Enter the ID of the team made by hand (test 1) in setup.');

const appId = (ctx: PhaseCtx) => [ctx.vars.appAccountId as string];

export const c4Read: TestPart = {
  key: 'c4-read',
  title: "C4: as the app, read the members of the hand-made team (test 1's team) while the app is not on it",
  roles: ['Admin', 'Manager'],
  calledAs: 'app',
  instructions: 'Run this before adding the app to the team for C1.',
  phases: [
    appAccountPhase,
    phase('read as app', async (ctx) => {
      const r = await ctx.teams('app').readTeam(manualTeam(ctx));
      if (!r.verdict.ok || !r.members) {
        ctx.step('read as app', r.verdict.ok ? 'INCONCLUSIVE' : r.verdict.outcome, verdictDetail(r.verdict));
        return;
      }
      const onTeam = r.members.includes(ctx.vars.appAccountId as string);
      ctx.note(
        `Team "${r.team?.displayName}" (${r.team?.membershipSettings}): members ${ctx.names(r.members)}; app's permissions ${(r.team?.permissions ?? []).join(', ') || '(none)'}.`,
      );
      if (onTeam) {
        ctx.step('app is not on the team', 'INCONCLUSIVE', 'The app is already a member, so this does not answer C4.');
        return;
      }
      ctx.step('read as app', r.members.length ? 'WORKS' : 'INCONCLUSIVE', `got ${ctx.names(r.members)}`);
    }),
  ],
};

/** Team changes on a team this app did not create. Allowed only on ZZ-FEAS- teams named in setup. */
const changeHandMade = (kind: 'addMembers' | 'removeMembers') => async (ctx: PhaseCtx) => {
  assertAllowedSite(ctx.state.cloudId, ctx.env.allowedCloudIds);
  const teamId = manualTeam(ctx);
  const callCtx = ctx.teams('app').ctx;
  return teams[kind](callCtx, { cloudId: ctx.state.cloudId, teamId, accountIds: [ctx.account('Placeholder')] });
};

const S = {
  add: 'C1: app adds Placeholder to the hand-made team',
  added: 'C1: Placeholder on the team',
  remove: 'C1: app removes Placeholder',
  removed: 'C1: Placeholder off the team',
};

export const c1Existing: TestPart = {
  key: 'c1-existing',
  title: "C1: after a person adds the app's account to the hand-made team, the app adds and removes Placeholder",
  roles: ['Admin', 'Manager'],
  calledAs: 'app',
  instructions:
    "First open the hand-made team's page in Atlassian and add this app (Teams feasibility) as a member. The team must be named ZZ-FEAS-…",
  phases: [
    appAccountPhase,
    phase('app is on the team', async (ctx) => {
      const r = await ctx.teams('app').readTeam(manualTeam(ctx));
      ctx.require(r.verdict, 'read as app');
      const name = r.team?.displayName ?? '';
      if (!name.startsWith(TEAM_PREFIX)) {
        ctx.step('team name', 'INCONCLUSIVE', `"${name}" does not start with ${TEAM_PREFIX}; refusing to change it.`);
        ctx.stop();
      }
      ctx.vars.team = manualTeam(ctx);
      ctx.note(`Members before: ${ctx.names(r.members)}; app's permissions ${(r.team?.permissions ?? []).join(', ') || '(none)'}.`);
      if (!r.members?.includes(ctx.vars.appAccountId as string)) {
        ctx.step('app is on the team', 'INCONCLUSIVE', "The app's account is not a member yet. Add it on the team's page, then rerun.");
        ctx.stop();
      }
      if (r.members?.includes(ctx.account('Placeholder'))) {
        ctx.step('Placeholder is not on the team', 'INCONCLUSIVE', 'Remove Placeholder from the team first, then rerun.');
        ctx.stop();
      }
    }),
    mutatePhase(S.add, changeHandMade('addMembers')),
    expectMembers(S.added, { teamVar: 'team', caller: 'app', has: ['Placeholder'], skip: (ctx) => !accepted(ctx, S.add) }),
    mutatePhase(S.remove, changeHandMade('removeMembers'), { skip: (ctx) => !accepted(ctx, S.add) }),
    expectMembers(S.removed, { teamVar: 'team', caller: 'app', lacks: ['Placeholder'], skip: (ctx) => !accepted(ctx, S.remove) }),
  ],
};

export const c2Epic: TestPart = {
  key: 'c2-epic',
  title: 'C2: the app creates a team of Placeholder and itself; set it as a new epic\'s Team (as user) and find the epic with JQL',
  roles: ['Admin', 'Manager'],
  calledAs: 'user',
  phases: [
    appAccountPhase,
    createTeamPhase('C2: app creates the team', {
      varName: 'team',
      suffix: 'c2',
      caller: 'app',
      membership: 'MEMBER_INVITE',
      members: (ctx) => [ctx.account('Placeholder'), ...appId(ctx)],
      required: true,
    }),
    expectMembers('C2: team has only Placeholder and the app', {
      teamVar: 'team',
      caller: 'app',
      exactly: (ctx) => [ctx.account('Placeholder'), ...appId(ctx)],
      required: true,
    }),
    findTeamFieldPhase,
    createEpicPhase('C2 epic'),
    setTeamPhase,
    epicShowsTeam,
    jqlFindsEpic,
  ],
};


export const test13: LiveTest = {
  id: '13',
  question: 'Prototype checks C1, C2 and C4',
  signedInAs: 'Admin or Manager',
  mustPass: 'C1 for "Connect an existing team"; C2 for planning empty teams',
  parts: [c4Read, c1Existing, c2Epic],
};
