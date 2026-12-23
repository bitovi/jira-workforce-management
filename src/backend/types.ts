export const OUTCOMES = [
  'WORKS',
  'SCOPE_BLOCKED',
  'AUTH_BLOCKED',
  'PERMISSION_DENIED',
  'BAD_QUERY',
  'INCONCLUSIVE',
] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type FailureOutcome = Exclude<Outcome, 'WORKS'>;

export type Role = 'Admin' | 'Manager' | 'Outsider';
export const ROLES: Role[] = ['Admin', 'Manager', 'Outsider'];
export type AccountName = Role | 'Candidate' | 'Placeholder';
export const ACCOUNT_NAMES: AccountName[] = ['Admin', 'Manager', 'Outsider', 'Candidate', 'Placeholder'];

export type CalledAs = 'user' | 'app' | 'background-user';

export interface Call {
  operation: string;
  calledAs: CalledAs;
  httpStatus: number;
  traceId?: string;
  durationMs: number;
  response: unknown;
}

/** One checked step inside a test, e.g. "add Candidate as user". `info` steps are recorded but don't decide the outcome. */
export interface Step {
  name: string;
  outcome: Outcome;
  detail: string;
  info?: boolean;
}

/**
 * The spec's result record, plus `part` (which role-specific part of the test
 * ran), `steps` (per-step outcomes) and `passed` (the test's own pass rule;
 * null for tests that only record).
 */
export interface Result {
  testId: string;
  part: string;
  runId: string;
  ranBy: Role;
  calledAs: CalledAs;
  outcome: Outcome;
  passed: boolean | null;
  startedAt: string;
  durationMs: number;
  calls: Call[];
  steps: Step[];
  notes: string;
}

export interface Setup {
  /** Raw account IDs for each name in the spec's accounts table. */
  accounts: Partial<Record<AccountName, string>>;
  spaceKey?: string;
  /** Test 1: a team made by hand with Manager and Candidate. */
  manualTeamId?: string;
  /** Test 5 fallback: a team made by hand whose only member is Placeholder. */
  placeholderTeamId?: string;
  /** Free text such as "site 1" or "site 2", for test 12 reports. */
  siteLabel?: string;
}

/** A team this app created; only these may be changed or deleted (safety rule 3). */
export interface SavedTeam {
  teamId: string;
  displayName: string;
  testId: string;
  runId: string;
  createdAs: CalledAs;
  createdBy?: string;
  createdAt: string;
}

export interface SavedIssue {
  key: string;
  testId: string;
  runId: string;
  createdAt: string;
}
