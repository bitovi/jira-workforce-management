import type { LiveTest, Phase, PhaseCtx, TestPart } from '../runner';
import { keys } from '../store';
import { accepted, createTeamPhase, expectMembers, mutatePhase, phase } from './helpers';

const appTeam = (ctx: PhaseCtx) => ctx.vars.appTeam as string;
const mgrTeam = (ctx: PhaseCtx) => ctx.vars.mgrTeam as string;
const appId = (ctx: PhaseCtx) => [ctx.vars.appAccountId as string];

const S = {
  create: 'step 1: app creates a team',
  read: 'step 1: app team readable by app',
  add: 'step 1: app adds Candidate',
  added: 'step 1: Candidate on app team',
  remove: 'step 1: app removes Candidate',
  removed: 'step 1: Candidate off app team',
  bypass: "step 2: app adds Candidate to Manager's team",
  bypassSeen: "step 2: Candidate on Manager's team",
  reset: 'reset: Manager removes Candidate',
  addApp: 'step 3: Manager adds the app account',
  appSeen: 'step 3: app account on the team',
  memberAdd: 'step 3: app (now a member) adds Candidate',
  memberAddSeen: "step 3: Candidate on Manager's team",
};


/** Option 1 from the results: can the app manage teams as itself if it is a member, or if the team is OPEN? */
const appManages = (k: { v: string; label: string; membership: 'MEMBER_INVITE' | 'OPEN'; appJoins: boolean }): Phase[] => {
  const team = (ctx: PhaseCtx) => ctx.vars[k.v] as string;
  const n = {
    create: `${k.label}: app creates team`,
    ready: `${k.label}: team has expected members`,
    add: `${k.label}: app adds Candidate`,
    added: `${k.label}: Candidate on team`,
    remove: `${k.label}: app removes Candidate`,
    removed: `${k.label}: Candidate off team`,
  };
  return [
    createTeamPhase(n.create, {
      varName: k.v,
      suffix: k.v,
      caller: 'app',
      membership: k.membership,
      members: (ctx) => [ctx.account('Placeholder'), ...(k.appJoins ? appId(ctx) : [])],
    }),
    expectMembers(n.ready, {
      teamVar: k.v,
      caller: 'app',
      has: (ctx) => [ctx.account('Placeholder'), ...(k.appJoins ? appId(ctx) : [])],
      onRead: (ctx, members) => {
        ctx.vars[`${k.v}Members`] = members;
      },
    }),
    phase(`${k.label}: app's permissions`, async (ctx) => {
      if (!team(ctx)) return;
      const r = await ctx.teams('app').readTeam(team(ctx));
      ctx.note(`${k.label}: app's permissions on the team: ${(r.team?.permissions ?? []).join(', ') || '(none)'}.`);
    }),
    mutatePhase(n.add, (ctx) => ctx.teams('app').addMembers(team(ctx), [ctx.account('Candidate')]), { skip: (ctx) => !team(ctx) }),
    expectMembers(n.added, { teamVar: k.v, caller: 'app', has: ['Candidate'], skip: (ctx) => !accepted(ctx, n.add) }),
    mutatePhase(n.remove, (ctx) => ctx.teams('app').removeMembers(team(ctx), [ctx.account('Candidate')]), {
      skip: (ctx) => !accepted(ctx, n.add),
    }),
    expectMembers(n.removed, { teamVar: k.v, caller: 'app', lacks: ['Candidate'], skip: (ctx) => !accepted(ctx, n.remove) }),
  ];
};

export const test09AppManages: TestPart = {
  key: 'app-manages',
  title: 'As the app: A) create an invite-only team with the app as a member, then add and remove Candidate; B) the same on an OPEN team the app is not on',
  roles: ['Manager', 'Admin'],
  calledAs: 'app',
  phases: [
    phase("get the app's account", async (ctx) => {
      const r = await ctx.jira('app').myself();
      ctx.require(r.verdict, 'GET /myself as app');
      ctx.vars.appAccountId = r.accountId;
      await ctx.store.set(keys.appAccountId, r.accountId);
    }),
    ...appManages({ v: 'withApp', label: 'A (invite-only, app is a member)', membership: 'MEMBER_INVITE', appJoins: true }),
    ...appManages({ v: 'open', label: 'B (OPEN, app not a member)', membership: 'OPEN', appJoins: false }),
  ],
  conclude(ctx) {
    ctx.state.passed = null;
  },
};

export const test09: LiveTest = {
  id: '9',
  question: 'Can the app do this as itself?',
  signedInAs: 'Manager',
  mustPass: 'No',
  parts: [
    test09AppManages,
    {
      key: 'main',
      title: 'As the app: create, add, remove; then try a team Manager owns, before and after adding the app to it',
      roles: ['Manager'],
      calledAs: 'app',
      phases: [
        phase("get the app's account", async (ctx) => {
          const r = await ctx.jira('app').myself();
          ctx.require(r.verdict, 'GET /myself as app');
          ctx.vars.appAccountId = r.accountId;
          await ctx.store.set(keys.appAccountId, r.accountId);
        }),
        createTeamPhase(S.create, {
          varName: 'appTeam',
          suffix: 'app',
          caller: 'app',
          membership: 'MEMBER_INVITE',
          members: (ctx) => [ctx.account('Placeholder')],
          info: true,
        }),
        expectMembers(S.read, { teamVar: 'appTeam', caller: 'app', has: ['Placeholder'], info: true }),
        mutatePhase(S.add, (ctx) => ctx.teams('app').addMembers(appTeam(ctx), [ctx.account('Candidate')]), {
          info: true,
          skip: (ctx) => !appTeam(ctx),
        }),
        expectMembers(S.added, { teamVar: 'appTeam', caller: 'app', has: ['Candidate'], info: true, skip: (ctx) => !accepted(ctx, S.add) }),
        mutatePhase(S.remove, (ctx) => ctx.teams('app').removeMembers(appTeam(ctx), [ctx.account('Candidate')]), {
          info: true,
          skip: (ctx) => !accepted(ctx, S.add),
        }),
        expectMembers(S.removed, { teamVar: 'appTeam', caller: 'app', lacks: ['Candidate'], info: true, skip: (ctx) => !accepted(ctx, S.remove) }),
        createTeamPhase('Manager creates a team', {
          varName: 'mgrTeam',
          suffix: 'mgr',
          membership: 'MEMBER_INVITE',
          members: (ctx) => [ctx.account('Placeholder')],
          required: true,
        }),
        expectMembers("Manager's team ready", { teamVar: 'mgrTeam', has: ['Placeholder'], lacks: ['Candidate'], required: true }),
        mutatePhase(S.bypass, (ctx) => ctx.teams('app').addMembers(mgrTeam(ctx), [ctx.account('Candidate')]), { info: true }),
        expectMembers(S.bypassSeen, { teamVar: 'mgrTeam', has: ['Candidate'], info: true, skip: (ctx) => !accepted(ctx, S.bypass) }),
        mutatePhase(S.reset, (ctx) => ctx.teams().removeMembers(mgrTeam(ctx), [ctx.account('Candidate')]), {
          required: true,
          skip: (ctx) => !accepted(ctx, S.bypass),
        }),
        expectMembers('reset visible', { teamVar: 'mgrTeam', lacks: ['Candidate'], required: true, skip: (ctx) => !accepted(ctx, S.reset) }),
        mutatePhase(S.addApp, (ctx) => ctx.teams().addMembers(mgrTeam(ctx), appId(ctx)), { info: true }),
        expectMembers(S.appSeen, { teamVar: 'mgrTeam', has: appId, info: true, skip: (ctx) => !accepted(ctx, S.addApp) }),
        mutatePhase(S.memberAdd, (ctx) => ctx.teams('app').addMembers(mgrTeam(ctx), [ctx.account('Candidate')]), {
          info: true,
          skip: (ctx) => !accepted(ctx, S.addApp),
        }),
        expectMembers(S.memberAddSeen, { teamVar: 'mgrTeam', has: ['Candidate'], info: true, skip: (ctx) => !accepted(ctx, S.memberAdd) }),
      ],
      conclude(ctx) {
        const step = (name: string) => ctx.state.steps.find((s) => s.name === name);
        const ok = (name: string) => step(name)?.outcome === 'WORKS';
        const describe = (mutation: string, read: string) =>
          accepted(ctx, mutation) ? (ok(read) ? 'WORKS' : `accepted, not confirmed (${step(read)?.detail ?? 'not read'})`) : (step(mutation)?.detail ?? 'did not run');
        ctx.note(`Step 1, create as app: ${typeof ctx.vars.appTeam === 'string' && !step(S.create) ? (ok(S.read) ? 'WORKS' : 'accepted, not confirmed') : (step(S.create)?.detail ?? 'did not run')}.`);
        ctx.note(`Step 1, add as app: ${describe(S.add, S.added)}.`);
        ctx.note(`Step 1, remove as app: ${describe(S.remove, S.removed)}.`);
        ctx.note(`Step 2, add to Manager's team as app: ${describe(S.bypass, S.bypassSeen)}.`);
        if (ok(S.bypassSeen)) {
          ctx.note("FLAG: the app changed a team it isn't on. It can bypass Atlassian's team permissions; the product would need its own checks.");
        }
        ctx.note(`Step 3, Manager adds the app account: ${describe(S.addApp, S.appSeen)}.`);
        ctx.note(`Step 3, add as app once it's a member: ${describe(S.memberAdd, S.memberAddSeen)}.`);
        const first = [S.create, S.read, S.add, S.added, S.remove, S.removed].map(step).find((s) => s && s.outcome !== 'WORKS');
        ctx.state.outcome = first?.outcome ?? (ok(S.removed) ? 'WORKS' : 'INCONCLUSIVE');
        ctx.state.passed = null;
      },
    },
  ],
};
