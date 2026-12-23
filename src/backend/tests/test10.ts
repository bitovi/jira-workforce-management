import type { LiveTest, PhaseCtx, TestPart } from '../runner';
import { keys } from '../store';
import { accepted, createTeamPhase, expectMembers, mutatePhase, phase } from './helpers';

export interface BackgroundArm {
  issueKey: string;
  userTeam: string;
  appTeam: string;
  runId: string;
  armedBy: string;
  armedAt: string;
}

export const TRIGGER_LABEL = 'teams-feasibility';
const BG_POLL_MS = 8_000;

export const backgroundPart: TestPart = {
  key: 'background',
  title: 'Trigger: add Candidate as the user who moved the work item, then as the app',
  roles: [],
  calledAs: 'background-user',
  instructions: 'Runs from the trigger when Manager moves the armed work item to Done.',
  phases: [
    mutatePhase('add Candidate as user (background)', (ctx) => ctx.teams('user').addMembers(ctx.vars.userTeam as string, [ctx.account('Candidate')]), {
      info: true,
    }),
    mutatePhase('add Candidate as app (background)', (ctx) => ctx.teams('app').addMembers(ctx.vars.appTeam as string, [ctx.account('Candidate')]), {
      info: true,
    }),
    expectMembers('Candidate on user team', {
      teamVar: 'userTeam',
      caller: 'user',
      has: ['Candidate'],
      info: true,
      timeoutMs: BG_POLL_MS,
      skip: (ctx) => !accepted(ctx, 'add Candidate as user (background)'),
    }),
    expectMembers('Candidate on app team', {
      teamVar: 'appTeam',
      caller: 'app',
      has: ['Candidate'],
      info: true,
      timeoutMs: BG_POLL_MS,
      skip: (ctx) => !accepted(ctx, 'add Candidate as app (background)'),
    }),
  ],
  conclude(ctx: PhaseCtx) {
    const ok = (name: string) => ctx.state.steps.find((s) => s.name === name)?.outcome === 'WORKS';
    const userWorks = ok('Candidate on user team');
    ctx.note(`As user in the background: ${userWorks ? 'WORKS' : (ctx.state.steps.find((s) => s.name.includes('as user'))?.detail ?? 'accepted, not confirmed')}.`);
    ctx.note(`As app: ${ok('Candidate on app team') ? 'WORKS' : (ctx.state.steps.find((s) => s.name.includes('as app'))?.detail ?? 'accepted, not confirmed')}.`);
    ctx.note("Check each team's page in Atlassian to see whether the change is credited to Manager or to the app, and record it in RESULTS.md.");
    const first = ctx.state.steps.find((s) => s.outcome !== 'WORKS');
    ctx.state.outcome = userWorks ? 'WORKS' : (first?.outcome ?? 'INCONCLUSIVE');
    ctx.state.passed = null;
  },
};

export const test10: LiveTest = {
  id: '10',
  question: 'Can a status change fill a role in the background?',
  signedInAs: 'Manager',
  mustPass: 'No',
  parts: [
    {
      key: 'arm',
      title: 'Create two teams and a labeled work item, and arm the trigger',
      roles: ['Manager'],
      calledAs: 'user',
      instructions:
        'Separate deploy: run `npm run manifest:impersonation`, deploy, and have Admin approve the scopes again. After arming, move the work item to Done in Jira as Manager.',
      phases: [
        createTeamPhase('create team for the user attempt', {
          varName: 'userTeam',
          suffix: 'bg-user',
          membership: 'MEMBER_INVITE',
          members: (ctx) => [ctx.account('Placeholder')],
          required: true,
        }),
        createTeamPhase('create team for the app attempt', {
          varName: 'appTeam',
          suffix: 'bg-app',
          membership: 'MEMBER_INVITE',
          members: (ctx) => [ctx.account('Placeholder')],
          required: true,
        }),
        expectMembers('user team ready', { teamVar: 'userTeam', has: ['Placeholder'], lacks: ['Candidate'], required: true }),
        expectMembers('app team ready', { teamVar: 'appTeam', has: ['Placeholder'], lacks: ['Candidate'], required: true }),
        phase('create labeled work item', async (ctx) => {
          const spaceKey = ctx.need(ctx.setup.spaceKey, 'create work item', 'Enter the Jira space key in setup.');
          const r = await ctx.jira().createWorkItem({
            spaceKey,
            workType: 'Epic',
            summary: `ZZ-FEAS-${ctx.state.runId}-10 move me to Done`,
            labels: [TRIGGER_LABEL, 'zz-feas'],
          });
          ctx.require(r.verdict, 'create work item');
          ctx.vars.issue = r.key;
        }),
        phase('arm the trigger', async (ctx) => {
          const arm: BackgroundArm = {
            issueKey: ctx.vars.issue as string,
            userTeam: ctx.vars.userTeam as string,
            appTeam: ctx.vars.appTeam as string,
            runId: ctx.state.runId,
            armedBy: ctx.state.accountId,
            armedAt: new Date(ctx.now()).toISOString(),
          };
          await ctx.store.set(keys.backgroundArm, arm);
          ctx.note(`Armed. Now move ${arm.issueKey} to Done in Jira, as Manager. The trigger records its result under "background".`);
        }),
      ],
      conclude(ctx) {
        ctx.state.passed = null;
      },
    },
    backgroundPart,
  ],
};
