import { invoke } from '@forge/bridge';

/** Resolvers answer `{ data }` or `{ error }`; this turns an `error` into a thrown Error with Atlassian's message. */
export async function call<T>(key: string, payload: Record<string, unknown> = {}): Promise<T> {
  const r = (await invoke(key, payload)) as { data?: T; error?: string };
  if (r?.error) throw new Error(r.error);
  return r.data as T;
}

export const errorText = (e: unknown) => String((e as Error)?.message ?? e);

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface ConnectedTeam {
  teamId: string;
  name: string;
  connectedBy: string;
  connectedAt: string;
  createdByApp: boolean;
  placeholderAccountId?: string;
}

export interface RoleRequest {
  id: string;
  teamId: string;
  roleTitle: string;
  notes: string;
  status: 'Open' | 'Filled' | 'Cancelled';
  requestedBy: string;
  createdAt: string;
  filledBy?: string;
  filledWith?: string;
  filledAt?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  pendingFill?: { accountId: string; by: string; startedAt: string };
}

export interface LogEntry {
  id: string;
  action: string;
  actorAccountId: string;
  targetAccountId?: string;
  result: string;
  traceId?: string;
  timestamp: string;
}

export interface Issue {
  key: string;
  summary: string;
  status?: string;
}

export interface Whoami {
  accountId: string;
  admin: boolean;
  appAccountId: string;
  cloudId: string;
  settings: { placeholderAccountId?: string; allowedCloudIds: string[] };
}

export const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '');
