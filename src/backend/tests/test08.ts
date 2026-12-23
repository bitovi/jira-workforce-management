import type { LiveTest, PhaseCtx } from '../runner';
import { verdictDetail } from '../runner';
import type { Outcome } from '../types';
import { FINAL, phase, POLL_INTERVAL_MS, POLL_TIMEOUT_MS } from './helpers';

interface Change {
  teamId: string;
  changedAt: number;
  expected: string[];
}

const sameSet = (a: string[] | undefined, b: string[] | undefined) =>
  !!a && !!b && a.length === b.length && a.every((id) => b.includes(id));

interface Route {
  step: string;
  varName: string;
  info: boolean;
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/**
 * Reads teamV2 and Teamwork Graph in the same poll, so each route's lag is
 * timed independently from the same change.
 */
const bothRoutes = (phaseName: string, v2: Route, twg: Route, matches: (ctx: PhaseCtx, members: string[]) => boolean) =>
  phase(phaseName, async (ctx) => {
    const team = ctx.vars.team as string;
    const poll = (ctx.state.polls[phaseName] ??= { startedMs: ctx.now(), attempts: 0 });
    poll.attempts += 1;
    const since = ctx.changeAt(team) ?? poll.startedMs;
    const latencies = ((ctx.vars.latencies as Record<string, number>) ??= {});
    const routes = [
      {
        route: v2,
        label: 'teamV2',
        read: async () => {
          const r = await ctx.teams().readTeam(team);
          return { verdict: r.verdict, ids: r.members };
        },
      },
      {
        route: twg,
        label: 'Teamwork Graph',
        read: async () => {
          const r = await ctx.teams().readTeamTwg(team);
          return { verdict: r.verdict, ids: r.members?.map((m) => m.accountId) };
        },
      },
    ];
    for (const { route, label, read } of routes) {
      if (ctx.vars[`${route.varName}:done`]) continue;
      const { verdict, ids } = await read();
      const now = ctx.now();
      if (ids) ctx.vars[route.varName] = ids;
      if (verdict.ok && ids && matches(ctx, ids)) {
        latencies[route.step] = now - since;
        ctx.step(route.step, 'WORKS', `${label} members: ${ctx.names(ids)}; visible ${secs(now - since)} after the change (${poll.attempts} read(s))`, route.info);
        ctx.vars[`${route.varName}:done`] = true;
      } else if (!verdict.ok && FINAL.has(verdict.outcome)) {
        ctx.step(route.step, verdict.outcome, verdictDetail(verdict), route.info);
        ctx.vars[`${route.varName}:done`] = true;
      } else {
        ctx.vars[`${route.varName}:last`] = verdict.ok
          ? { outcome: 'INCONCLUSIVE', detail: `not visible after ${secs(POLL_TIMEOUT_MS)}: ${label} members: ${ctx.names(ids)}` }
          : { outcome: verdict.outcome, detail: verdictDetail(verdict) };
      }
    }
    const pending = routes.filter(({ route }) => !ctx.vars[`${route.varName}:done`]);
    if (!pending.length) return;
    if (ctx.now() - poll.startedMs < POLL_TIMEOUT_MS) return { waitMs: POLL_INTERVAL_MS };
    for (const { route } of pending) {
      const last = ctx.vars[`${route.varName}:last`] as { outcome: Outcome; detail: string } | undefined;
      ctx.step(route.step, last?.outcome ?? 'INCONCLUSIVE', last?.detail ?? 'not visible', route.info);
    }
  });

const candidateMatches = (ctx: PhaseCtx, members: string[]) =>
  members.includes(ctx.account('Candidate')) === (ctx.vars.expectCandidate as boolean);
const expectedMatches = (ctx: PhaseCtx, members: string[]) => sameSet(members, ctx.vars.expected as string[]);

const loadChange = phase('load change from Manager', async (ctx) => {
  const change = ctx.need(await ctx.fixture<Change>('test8'), 'load change', 'Manager must run test 8 "change" first.');
  ctx.vars.team = change.teamId;
  ctx.vars.expected = change.expected;
  // Lag is measured from Manager's change, so for Outsider and Admin it is an upper bound.
  ctx.vars.changeAt = change.changedAt;
});

const stepOk = (ctx: PhaseCtx, name: string) => ctx.state.steps.find((s) => s.name === name)?.outcome === 'WORKS';

export const test08: LiveTest = {
  id: '8',
  question: 'Can someone outside the team see its members?',
  signedInAs: 'Manager, then Outsider, then Admin',
  mustPass: 'Yes',
  parts: [
    {
      key: 'change',
      title: 'Manager changes the test 3 team and times both read routes',
      roles: ['Manager'],
      calledAs: 'user',
      instructions: 'Run test 3 first. Then run Outsider and Admin parts soon after this one.',
      phases: [
        phase('load test 3 team', async (ctx) => {
          ctx.vars.team = ctx.need(await ctx.fixture<string>('test3Team'), 'load test 3 team', 'No team from test 3. Run test 3 first.');
        }),
        phase('toggle Candidate', async (ctx) => {
          const team = ctx.vars.team as string;
          const candidate = ctx.account('Candidate');
          const read = await ctx.teams().readTeam(team);
          ctx.require(read.verdict, 'read before change');
          const present = read.members!.includes(candidate);
          const r = present ? await ctx.teams().removeMembers(team, [candidate]) : await ctx.teams().addMembers(team, [candidate]);
          ctx.require(r.verdict, present ? 'remove Candidate' : 'add Candidate');
          ctx.vars.expectCandidate = !present;
          ctx.markChange();
          ctx.note(`${present ? 'Removed' : 'Added'} Candidate.`);
        }),
        bothRoutes(
          'both routes show the change (Manager)',
          { step: 'teamV2 shows the change (Manager)', varName: 'managerV2', info: false },
          { step: 'Teamwork Graph shows the change (Manager)', varName: 'managerTwg', info: true },
          candidateMatches,
        ),
        phase('save expected list', async (ctx) => {
          const change: Change = {
            teamId: ctx.vars.team as string,
            changedAt: ctx.vars.changeAt as number,
            expected: (ctx.vars.managerV2 as string[]) ?? [],
          };
          await ctx.setFixture('test8', change);
        }),
      ],
      conclude(ctx) {
        const lat = (ctx.vars.latencies as Record<string, number>) ?? {};
        ctx.note(
          `Lag after the change, as Manager: teamV2 ${fmt(lat['teamV2 shows the change (Manager)'])}, Teamwork Graph ${fmt(lat['Teamwork Graph shows the change (Manager)'])}.`,
        );
        if (!sameSet(ctx.vars.managerTwg as string[], ctx.vars.managerV2 as string[])) {
          ctx.note(`Teamwork Graph and teamV2 disagree for Manager: TWG ${ctx.names(ctx.vars.managerTwg as string[])}.`);
        }
      },
    },
    {
      key: 'outsider',
      title: "Outsider reads the members of a team they aren't on, both ways",
      roles: ['Outsider'],
      calledAs: 'user',
      instructions: 'Run right after Manager\'s "change" part.',
      phases: [
        loadChange,
        bothRoutes(
          'both routes, as Outsider',
          { step: 'teamV2 full list (Outsider)', varName: 'outsiderV2', info: true },
          { step: 'Teamwork Graph full list (Outsider)', varName: 'outsiderTwg', info: true },
          expectedMatches,
        ),
        phase('save Outsider lists', async (ctx) => {
          await ctx.setFixture('test8Outsider', { v2: ctx.vars.outsiderV2 ?? null, twg: ctx.vars.outsiderTwg ?? null });
        }),
      ],
      conclude(ctx) {
        const v2 = stepOk(ctx, 'teamV2 full list (Outsider)');
        const twg = stepOk(ctx, 'Teamwork Graph full list (Outsider)');
        ctx.note(`Full list for Outsider: teamV2 ${v2 ? 'yes' : 'no'}, Teamwork Graph ${twg ? 'yes' : 'no'}.`);
        ctx.note('Lags here are measured from Manager\'s change, so they include the time to switch accounts.');
        ctx.state.outcome = v2 || twg ? 'WORKS' : (ctx.state.steps.find((s) => s.outcome !== 'WORKS')?.outcome ?? 'INCONCLUSIVE');
        ctx.state.passed = v2 || twg;
      },
    },
    {
      key: 'admin',
      title: "Admin reads the same team, to compare with Outsider's lists",
      roles: ['Admin'],
      calledAs: 'user',
      phases: [
        loadChange,
        phase('read as Admin, both ways', async (ctx) => {
          const v2 = await ctx.teams().readTeam(ctx.vars.team as string);
          ctx.step('teamV2 (Admin)', v2.verdict.ok ? 'WORKS' : v2.verdict.outcome, v2.verdict.ok ? ctx.names(v2.members) : verdictDetail(v2.verdict));
          const twg = await ctx.teams().readTeamTwg(ctx.vars.team as string);
          const twgIds = twg.members?.map((m) => m.accountId);
          ctx.step('Teamwork Graph (Admin)', twg.verdict.ok ? 'WORKS' : twg.verdict.outcome, twg.verdict.ok ? ctx.names(twgIds) : verdictDetail(twg.verdict), true);
          const outsider = await ctx.fixture<{ v2: string[] | null; twg: string[] | null }>('test8Outsider');
          const admin = v2.members;
          ctx.note(`Admin teamV2: ${ctx.names(admin)}. Admin Teamwork Graph: ${ctx.names(twgIds)}.`);
          if (outsider) {
            ctx.note(`Outsider teamV2 ${sameSet(outsider.v2 ?? undefined, admin) ? 'matches' : 'differs from'} Admin: ${ctx.names(outsider.v2 ?? undefined)}.`);
            ctx.note(`Outsider Teamwork Graph ${sameSet(outsider.twg ?? undefined, admin) ? 'matches' : 'differs from'} Admin: ${ctx.names(outsider.twg ?? undefined)}.`);
          } else ctx.note('No Outsider lists saved yet; run the "outsider" part first.');
        }),
      ],
      conclude(ctx) {
        ctx.state.passed = null;
      },
    },
  ],
};

const fmt = (ms: number | undefined) => (ms === undefined ? 'not seen' : `${(ms / 1000).toFixed(1)}s`);
