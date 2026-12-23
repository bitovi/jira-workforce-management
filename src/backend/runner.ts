/**
 * Runs a live test in phases. A Forge resolver call must finish in about 25
 * seconds, but the spec polls for up to 60 seconds after each change, so the
 * screen calls `advance` repeatedly and the run's state lives in KVS between
 * calls. Each call runs one phase; a polling phase can ask to be called again.
 */
import type { Verdict } from './classify';
import { GuardError, GuardedJira, GuardedTeams } from './guards';
import { keys, type Store } from './store';
import { Recorder, type Caller, type SendOptions } from './transport';
import type { AccountName, Call, CalledAs, Outcome, Result, Role, Setup, Step } from './types';
import { ACCOUNT_NAMES } from './types';

export class Stop extends Error {
  constructor() {
    super('stop');
    this.name = 'Stop';
  }
}

export interface RunState {
  runId: string;
  testId: string;
  part: string;
  ranBy: Role;
  accountId: string;
  cloudId: string;
  calledAs: CalledAs;
  startedAt: string;
  startedMs: number;
  phase: number;
  vars: Record<string, unknown>;
  calls: Call[];
  steps: Step[];
  notes: string[];
  polls: Record<string, { startedMs: number; attempts: number }>;
  droppedPollReads: number;
  passed?: boolean | null;
  outcome?: Outcome;
}

export interface Env {
  store: Store;
  user: Caller;
  app: Caller;
  now?: () => number;
  sendOpts?: SendOptions;
  allowedCloudIds?: string[];
}

export type PhaseReturn = void | { waitMs: number };

export interface Phase {
  name: string;
  run(ctx: PhaseCtx): Promise<PhaseReturn>;
}

export interface TestPart {
  key: string;
  title: string;
  roles: Role[];
  calledAs: CalledAs;
  /** Shown on screen before running, e.g. what to do by hand first. */
  instructions?: string;
  phases: Phase[];
  /** Sets `ctx.state.outcome` and `ctx.state.passed`. Defaults to the first failed counted step. */
  conclude?(ctx: PhaseCtx): void;
}

export interface LiveTest {
  id: string;
  question: string;
  signedInAs: string;
  mustPass: string;
  parts: TestPart[];
}

export class PhaseCtx {
  readonly recorder = new Recorder();
  private readonly guardCtx;

  constructor(
    readonly state: RunState,
    readonly setup: Setup,
    readonly env: Env,
    readonly appAccountId?: string,
  ) {
    this.guardCtx = {
      store: env.store,
      cloudId: state.cloudId,
      testId: state.testId,
      runId: state.runId,
      accountId: state.accountId,
      allowed: env.allowedCloudIds,
      onChange: (teamId: string) => {
        this.vars[`changeAt:${teamId}`] = this.now();
      },
    };
  }

  /** When the given team last changed in this run, else the last change of any kind. */
  changeAt(teamId?: string): number | undefined {
    const perTeam = teamId ? this.vars[`changeAt:${teamId}`] : undefined;
    const value = perTeam ?? this.vars.changeAt;
    return typeof value === 'number' ? value : undefined;
  }

  get vars() {
    return this.state.vars;
  }
  get store() {
    return this.env.store;
  }
  now() {
    return (this.env.now ?? Date.now)();
  }

  private callCtx(kind: 'user' | 'app') {
    return { caller: kind === 'user' ? this.env.user : this.env.app, recorder: this.recorder, opts: this.env.sendOpts };
  }
  teams(kind: 'user' | 'app' = 'user') {
    return new GuardedTeams(this.guardCtx, this.callCtx(kind));
  }
  jira(kind: 'user' | 'app' = 'user') {
    return new GuardedJira(this.guardCtx, this.callCtx(kind));
  }

  /** A configured account's ID. Stops the test if setup is missing it. */
  account(name: AccountName): string {
    const id = this.setup.accounts?.[name];
    if (!id) {
      this.step(`setup: ${name}`, 'INCONCLUSIVE', `No ${name} account in setup.`);
      throw new Stop();
    }
    return id;
  }

  /** An account's name from the spec's accounts table, never its ID. */
  nameOf(accountId: string): string {
    const match = ACCOUNT_NAMES.find((n) => this.setup.accounts?.[n] === accountId);
    if (match) return match;
    if (accountId === (this.vars.appAccountId ?? this.appAccountId)) return 'App';
    return 'another account';
  }
  names(accountIds: string[] | undefined): string {
    if (!accountIds) return '(unknown)';
    if (!accountIds.length) return '(none)';
    return accountIds.map((id) => this.nameOf(id)).join(', ');
  }

  step(name: string, outcome: Outcome, detail: string, info = false) {
    this.state.steps.push({ name, outcome, detail, ...(info ? { info } : {}) });
  }

  /** Records a failed verdict as a step and stops the test. */
  require(verdict: Verdict, name: string): void {
    if (!verdict.ok) {
      this.step(name, verdict.outcome, verdictDetail(verdict));
      throw new Stop();
    }
  }

  /** Returns `value`, or records an INCONCLUSIVE step with `message` and stops the test. */
  need<T>(value: T | null | undefined, name: string, message: string): T {
    if (value === undefined || value === null || value === '') {
      this.step(name, 'INCONCLUSIVE', message);
      throw new Stop();
    }
    return value;
  }

  note(text: string) {
    this.state.notes.push(text);
  }

  markChange() {
    this.vars.changeAt = this.now();
  }

  fixture<T>(name: string) {
    return this.store.get<T>(keys.fixture(name));
  }
  setFixture<T>(name: string, value: T) {
    return this.store.set(keys.fixture(name), value);
  }

  stop(): never {
    throw new Stop();
  }
}

export const verdictDetail = (v: Verdict) =>
  v.ok
    ? 'ok'
    : [
        v.reason,
        v.requiredScopes?.length ? `requiredScopes: ${v.requiredScopes.join(', ')}` : '',
        v.providedScopes?.length ? `providedScopes: ${v.providedScopes.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('; ');

export const newRunId = (now = Date.now()) =>
  now.toString(36).slice(-5) + Math.floor(Math.random() * 36 * 36).toString(36).padStart(2, '0');

export function defaultConclusion(steps: Step[]): Outcome {
  const counted = steps.filter((s) => !s.info);
  const failed = counted.find((s) => s.outcome !== 'WORKS');
  if (failed) return failed.outcome;
  if (counted.length) return 'WORKS';
  return steps.find((s) => s.outcome !== 'WORKS')?.outcome ?? (steps.length ? 'WORKS' : 'INCONCLUSIVE');
}

export async function startRun(
  env: Env,
  part: TestPart,
  init: { testId: string; ranBy: Role; accountId: string; cloudId: string },
): Promise<RunState> {
  const now = (env.now ?? Date.now)();
  const state: RunState = {
    runId: newRunId(now),
    testId: init.testId,
    part: part.key,
    ranBy: init.ranBy,
    accountId: init.accountId,
    cloudId: init.cloudId,
    calledAs: part.calledAs,
    startedAt: new Date(now).toISOString(),
    startedMs: now,
    phase: 0,
    vars: {},
    calls: [],
    steps: [],
    notes: [],
    polls: {},
    droppedPollReads: 0,
  };
  await env.store.set(keys.run(state.runId), state);
  return state;
}

export interface AdvanceResult {
  done: boolean;
  waitMs?: number;
  /** The phase that runs next, or that is still polling. */
  phase?: string;
  result?: Result;
}

const isNeedsAuth = (e: unknown) => (e as { name?: string })?.name === 'NEEDS_AUTHENTICATION_ERR';

export async function advance(env: Env, part: TestPart, runId: string): Promise<AdvanceResult> {
  const state = await env.store.get<RunState>(keys.run(runId));
  if (!state) throw new Error(`No run ${runId}; it may have finished already.`);
  const setup = (await env.store.get<Setup>(keys.setup)) ?? { accounts: {} };
  const ctx = new PhaseCtx(state, setup, env, await env.store.get<string>(keys.appAccountId));
  const phase = part.phases[state.phase];

  let waitMs: number | undefined;
  let stopped = false;
  if (phase) {
    try {
      const ret = await phase.run(ctx);
      if (ret && typeof ret.waitMs === 'number') waitMs = ret.waitMs;
    } catch (e) {
      // Consent prompts must reach the screen; the phase reruns after the user allows access.
      if (isNeedsAuth(e)) throw e;
      stopped = true;
      if (e instanceof GuardError) ctx.step(phase.name, 'INCONCLUSIVE', `Refused by the app's own guard: ${e.message}`);
      else if (!(e instanceof Stop)) ctx.step(phase.name, 'INCONCLUSIVE', `App error: ${(e as Error)?.message ?? String(e)}`);
    }
    // Keep only the first and the last read of a poll, to stay under KVS size limits.
    const poll = state.polls[phase.name];
    if (waitMs !== undefined && poll && poll.attempts > 1) state.droppedPollReads += ctx.recorder.calls.length;
    else state.calls.push(...ctx.recorder.calls);
  }

  if (waitMs !== undefined && !stopped) {
    await env.store.set(keys.run(runId), state);
    return { done: false, waitMs, phase: phase?.name };
  }
  state.phase += 1;
  const next = part.phases[state.phase];
  if (next && !stopped) {
    await env.store.set(keys.run(runId), state);
    return { done: false, waitMs: 0, phase: next.name };
  }

  try {
    part.conclude?.(ctx);
  } catch (e) {
    ctx.note(`conclude failed: ${(e as Error)?.message ?? String(e)}`);
  }
  if (stopped && state.phase < part.phases.length) {
    ctx.note(`Stopped at "${phase?.name}"; later steps did not run.`);
  }
  if (state.droppedPollReads) ctx.note(`${state.droppedPollReads} intermediate poll reads were not stored (first and last are).`);
  const outcome = state.outcome ?? defaultConclusion(state.steps);
  const now = ctx.now();
  const result: Result = {
    testId: state.testId,
    part: state.part,
    runId: state.runId,
    ranBy: state.ranBy,
    calledAs: state.calledAs,
    outcome,
    passed: state.passed !== undefined ? state.passed : outcome === 'WORKS',
    startedAt: state.startedAt,
    durationMs: now - state.startedMs,
    calls: state.calls,
    steps: state.steps,
    notes: state.notes.join('\n'),
  };
  await env.store.set(keys.result(result.testId, result.part, result.startedAt, result.runId), result);
  await env.store.delete(keys.run(runId));
  return { done: true, result };
}
