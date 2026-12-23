import type { Verdict } from '../classify';
import { teamName } from '../guards';
import type { MembershipSettings, MutationResult } from '../teamsApi';
import type { Phase, PhaseCtx } from '../runner';
import { verdictDetail } from '../runner';
import type { AccountName } from '../types';

export const POLL_TIMEOUT_MS = 60_000;
export const POLL_INTERVAL_MS = 3_000;

/** Failures that won't fix themselves by waiting; anything else is polled until the timeout. */
export const FINAL = new Set<string>(['SCOPE_BLOCKED', 'AUTH_BLOCKED', 'BAD_QUERY']);

interface Common {
  /** Stop the test when this step fails. */
  required?: boolean;
  /** Record without deciding the test's outcome. */
  info?: boolean;
  /** Skip this phase when it doesn't apply. */
  skip?: (ctx: PhaseCtx) => boolean;
}

export const phase = (name: string, run: Phase['run']): Phase => ({ name, run });

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export interface PollRead {
  verdict: Verdict;
  seen: boolean;
  detail: string;
}

/**
 * Reads until `seen`, for up to 60 seconds, and records how long the change
 * took to appear (measured from the last `ctx.markChange()`).
 */
export function pollUntil(
  name: string,
  read: (ctx: PhaseCtx) => Promise<PollRead>,
  opts: Common & { timeoutMs?: number; teamVar?: string } = {},
): Phase {
  const timeoutMs = opts.timeoutMs ?? POLL_TIMEOUT_MS;
  return phase(name, async (ctx) => {
    if (opts.skip?.(ctx)) return;
    const poll = (ctx.state.polls[name] ??= { startedMs: ctx.now(), attempts: 0 });
    poll.attempts += 1;
    const r = await read(ctx);
    const now = ctx.now();
    const elapsed = now - poll.startedMs;
    const fail = (outcome: Verdict & { ok: false }) => {
      ctx.step(name, outcome.outcome, verdictDetail(outcome), opts.info);
      if (opts.required) ctx.stop();
    };
    if (!r.verdict.ok) {
      if (FINAL.has(r.verdict.outcome) || elapsed >= timeoutMs) return fail(r.verdict);
      return { waitMs: POLL_INTERVAL_MS };
    }
    if (r.seen) {
      const since = ctx.changeAt(opts.teamVar ? (ctx.vars[opts.teamVar] as string) : undefined) ?? poll.startedMs;
      const lag = now - since;
      const latencies = ((ctx.vars.latencies as Record<string, number>) ??= {});
      latencies[name] = lag;
      ctx.step(name, 'WORKS', `${r.detail}; visible ${secs(lag)} after the change (${poll.attempts} read(s))`, opts.info);
      return;
    }
    if (elapsed < timeoutMs) return { waitMs: POLL_INTERVAL_MS };
    fail({ ok: false, outcome: 'INCONCLUSIVE', reason: `not visible after ${secs(timeoutMs)}: ${r.detail}` });
  });
}

/** Creates a ZZ-FEAS- team and stores its ID in `vars[varName]`. */
export function createTeamPhase(
  name: string,
  o: Common & {
    varName: string;
    suffix: string;
    membership: MembershipSettings;
    members: (ctx: PhaseCtx) => string[];
    caller?: 'user' | 'app';
    fixture?: string;
  },
): Phase {
  return phase(name, async (ctx) => {
    if (o.skip?.(ctx)) return;
    const displayName = teamName(ctx.state.runId, ctx.state.testId, o.suffix);
    const r = await ctx.teams(o.caller ?? 'user').createTeam({
      displayName,
      membershipSettings: o.membership,
      memberAccountIds: o.members(ctx),
    });
    if (r.team) {
      ctx.vars[o.varName] = r.team.id;
      ctx.vars[`${o.varName}Name`] = displayName;
      ctx.vars[`${o.varName}Permissions`] = r.team.permissions;
      if (o.fixture) await ctx.setFixture(o.fixture, r.team.id);
    }
    if (!r.verdict.ok) {
      const leftover = r.team ? ' The team exists anyway and was saved for clean-up.' : '';
      ctx.step(name, r.verdict.outcome, verdictDetail(r.verdict) + leftover, o.info);
      if (o.required) ctx.stop();
      return;
    }
    if (!r.team) {
      ctx.step(name, 'INCONCLUSIVE', 'Accepted, but the payload has no team ID.', o.info);
      if (o.required) ctx.stop();
      return;
    }
    ctx.markChange();
    ctx.note(`${name}: accepted as "${displayName}"; caller's permissions: ${(r.team.permissions ?? []).join(', ') || '(none)'}`);
  });
}

/** Runs one mutation. Failures become steps; success only means "accepted" until a read confirms it. */
export function mutatePhase(name: string, run: (ctx: PhaseCtx) => Promise<MutationResult>, o: Common = {}): Phase {
  return phase(name, async (ctx) => {
    if (o.skip?.(ctx)) return;
    const r = await run(ctx);
    ctx.vars[`accepted:${name}`] = r.verdict.ok;
    if (!r.verdict.ok) {
      ctx.vars[`verdict:${name}`] = r.verdict;
      ctx.step(name, r.verdict.outcome, verdictDetail(r.verdict), o.info);
      if (o.required) ctx.stop();
      return;
    }
    ctx.markChange();
    ctx.note(`${name}: accepted.`);
  });
}

export const accepted = (ctx: PhaseCtx, mutationName: string) => ctx.vars[`accepted:${mutationName}`] === true;

const ids = (ctx: PhaseCtx, names: AccountName[] | ((ctx: PhaseCtx) => string[]) | undefined) =>
  typeof names === 'function' ? names(ctx) : (names ?? []).map((n) => ctx.account(n));

/** Polls a team's members until they match. Use `exactly` to check nobody else changed. */
export function expectMembers(
  name: string,
  o: Common & {
    teamVar: string;
    caller?: 'user' | 'app';
    has?: AccountName[] | ((ctx: PhaseCtx) => string[]);
    lacks?: AccountName[] | ((ctx: PhaseCtx) => string[]);
    exactly?: (ctx: PhaseCtx) => string[];
    /** Runs on every successful read, e.g. to save what was seen. */
    onRead?: (ctx: PhaseCtx, members: string[]) => void;
    timeoutMs?: number;
  },
): Phase {
  const poll = pollUntil(
    name,
    async (ctx) => {
      const teamId = ctx.vars[o.teamVar] as string | undefined;
      if (!teamId) return { verdict: { ok: false, outcome: 'INCONCLUSIVE', reason: `no team in ${o.teamVar}` }, seen: false, detail: '' };
      const r = await ctx.teams(o.caller ?? 'user').readTeam(teamId);
      if (!r.verdict.ok || !r.members) return { verdict: r.verdict, seen: false, detail: '' };
      const members = r.members;
      o.onRead?.(ctx, members);
      const has = ids(ctx, o.has);
      const lacks = ids(ctx, o.lacks);
      const exactly = o.exactly?.(ctx);
      const seen =
        has.every((id) => members.includes(id)) &&
        lacks.every((id) => !members.includes(id)) &&
        (!exactly || (exactly.length === members.length && exactly.every((id) => members.includes(id))));
      const expected = exactly ? `; expected exactly ${ctx.names(exactly)}` : '';
      return { verdict: r.verdict, seen, detail: `members: ${ctx.names(members)}${expected}` };
    },
    o,
  );
  return { ...poll, run: (ctx) => (o.skip?.(ctx) || !ctx.vars[o.teamVar] ? Promise.resolve() : poll.run(ctx)) };
}
