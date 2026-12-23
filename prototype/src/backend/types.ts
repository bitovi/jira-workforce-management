export const OUTCOMES = ['WORKS', 'SCOPE_BLOCKED', 'AUTH_BLOCKED', 'PERMISSION_DENIED', 'BAD_QUERY', 'INCONCLUSIVE'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type FailureOutcome = Exclude<Outcome, 'WORKS'>;

export type CalledAs = 'user' | 'app';

/** One request to Atlassian, as recorded by the transport. */
export interface Call {
  operation: string;
  calledAs: CalledAs;
  httpStatus: number;
  traceId?: string;
  durationMs: number;
  response: unknown;
}

/** A team the app manages. The app's own account is on every connected team. */
export interface ConnectedTeam {
  teamId: string;
  name: string;
  connectedBy: string;
  connectedAt: string;
  createdByApp: boolean;
  /** The Placeholder the team was created with, if the app created it. */
  placeholderAccountId?: string;
}

export type RequestStatus = 'Open' | 'Filled' | 'Cancelled';

export interface RoleRequest {
  id: string;
  teamId: string;
  roleTitle: string;
  notes: string;
  status: RequestStatus;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
  filledBy?: string;
  filledWith?: string;
  filledAt?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  /** Set while the app waits for Atlassian to show an added person. The add is never resent. */
  pendingFill?: { accountId: string; by: string; startedAt: string };
}

export interface LogEntry {
  id: string;
  teamId: string;
  action: string;
  actorAccountId: string;
  targetAccountId?: string;
  /** `OK`, or the failure outcome with Atlassian's message. */
  result: string;
  traceId?: string;
  timestamp: string;
}

export interface Settings {
  placeholderAccountId?: string;
  /** Raw cloud IDs where the app may make changes. Empty means any site it is installed on. */
  allowedCloudIds: string[];
}
