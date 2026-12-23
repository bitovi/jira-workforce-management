/** Test doubles: an in-memory Teams GraphQL API and a small Jira. Used only by unit tests. */
import { rawAccountId, rawTeamId } from '../ids';
import type { Caller, HttpMethod, RawResponse } from '../transport';
import type { CalledAs } from '../types';

export const response = (status: number, body: unknown, headers: Record<string, string> = {}): RawResponse => ({
  status,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

const ok = (body: unknown) => response(200, body, { 'atl-traceid': 'trace-1' });

export interface FakeTeam {
  id: string;
  displayName: string;
  members: string[];
  isVerified?: boolean;
  type?: { name: string; verified: boolean; default: string };
  /** Members added but not yet visible to reads, with the number of reads before they show. */
  pending?: { accountId: string; readsLeft: number }[];
}

export const APP_ACCOUNT = '712020:app-account';

/**
 * Answers the app's Teams queries by operation name. `deny` holds `Op:teamId`
 * pairs to refuse; `lagReads` delays when an added member shows in reads.
 */
export class FakeAtlassian {
  teams = new Map<string, FakeTeam>();
  requests: { op: string; variables: Record<string, unknown>; calledAs: CalledAs }[] = [];
  jiraCalls: { method: HttpMethod; path: string; body?: unknown; calledAs: CalledAs }[] = [];
  deny = new Set<string>();
  lagReads = 0;
  private next = 1;

  caller(calledAs: CalledAs): Caller {
    return {
      calledAs,
      graph: async (query, variables) => this.graph(query, variables as Record<string, unknown>, calledAs),
      jira: async (method, path, body) => this.jira(method, path, body, calledAs),
    };
  }

  add(team: Partial<FakeTeam> & { id: string }) {
    this.teams.set(team.id, { displayName: 'A team', members: [], ...team });
  }

  ops(op: string) {
    return this.requests.filter((r) => r.op === op);
  }

  private jira(method: HttpMethod, path: string, body: unknown, calledAs: CalledAs): RawResponse {
    this.jiraCalls.push({ method, path, body, calledAs });
    if (path === '/rest/api/3/myself') return ok({ accountId: calledAs === 'app' ? APP_ACCOUNT : 'user', accountType: calledAs });
    if (path.startsWith('/rest/api/3/search/jql')) return ok({ issues: [] });
    if (path === '/rest/api/3/field') {
      return ok([{ id: 'customfield_10001', name: 'Team', schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team' } }]);
    }
    if (method === 'PUT' && path.startsWith('/rest/api/3/issue/')) return response(204, '');
    return response(404, { errorMessages: [`fake: no ${method} ${path}`] });
  }

  private graph(query: string, v: Record<string, unknown>, calledAs: CalledAs): RawResponse {
    const op = /(?:mutation|query) (\w+)/.exec(query)?.[1] ?? '?';
    this.requests.push({ op, variables: v, calledAs });
    if (calledAs !== 'app') {
      return ok({ errors: [{ message: 'InsufficientOAuthGrants', extensions: { errorType: 'InsufficientOAuthGrants', requiredScopes: ['view:team:teams'] } }] });
    }
    const input = (v.input ?? {}) as Record<string, unknown>;
    const teamId = input.teamId ? rawTeamId(String(input.teamId)) : String(v.id ?? '');
    const denied = { success: false, errors: [{ message: 'The caller is not permitted to change this team', extensions: { statusCode: 403, errorType: 'NotPermitted' } }] };
    switch (op) {
      case 'CreateTeam': {
        const id = `00000000-0000-0000-0000-00000000000${this.next++}`;
        const team: FakeTeam = { id, displayName: String(input.displayName), members: ((input.members as string[]) ?? []).map(rawAccountId) };
        this.teams.set(id, team);
        const payload = { success: true, errors: [], team: { id: `ari:cloud:identity::team/${id}`, displayName: team.displayName, permissions: ['CAN_MANAGE_TEAM'] } };
        return ok({ data: { team: { createTeam: payload } } });
      }
      case 'AddMembers':
      case 'RemoveMembers': {
        const field = op === 'AddMembers' ? 'addMembers' : 'removeMembers';
        if (this.deny.has(`${op}:${teamId}`)) return ok({ data: { team: { [field]: denied } } });
        const team = this.teams.get(teamId)!;
        const ids = (input.memberIds as string[]).map(rawAccountId);
        if (op === 'AddMembers') {
          if (this.lagReads) team.pending = [...(team.pending ?? []), ...ids.map((accountId) => ({ accountId, readsLeft: this.lagReads }))];
          else team.members = [...new Set([...team.members, ...ids])];
        } else team.members = team.members.filter((m) => !ids.includes(m));
        return ok({ data: { team: { [field]: { success: true, errors: [], failedMembers: [] } } } });
      }
      case 'TeamMembers': {
        const team = this.teams.get(teamId);
        if (!team) return ok({ data: { team: { teamV2: null } }, errors: [{ message: 'Not found', extensions: { statusCode: 404 } }] });
        for (const p of team.pending ?? []) p.readsLeft -= 1;
        const shown = (team.pending ?? []).filter((p) => p.readsLeft < 0).map((p) => p.accountId);
        team.members = [...new Set([...team.members, ...shown])];
        team.pending = (team.pending ?? []).filter((p) => p.readsLeft >= 0);
        return ok({
          data: {
            team: {
              teamV2: {
                id: `ari:cloud:identity::team/${team.id}`,
                displayName: team.displayName,
                state: 'ACTIVE',
                permissions: ['CAN_VIEW_TEAM'],
                members: { nodes: team.members.map((accountId) => ({ member: { accountId } })), pageInfo: { hasNextPage: false, endCursor: null } },
              },
            },
          },
        });
      }
      case 'TeamDetails': {
        const team = this.teams.get(teamId);
        if (!team) return ok({ data: { team: { teamV2: null } } });
        return ok({
          data: {
            team: {
              teamV2: {
                id: `ari:cloud:identity::team/${team.id}`,
                displayName: team.displayName,
                isVerified: team.isVerified ?? false,
                type: team.type ?? { name: 'Team', verified: false, default: 'USER_MANAGED' },
              },
            },
          },
        });
      }
      default:
        return ok({ errors: [{ message: `fake: unsupported ${op}` }] });
    }
  }
}
