/** Test doubles: a fake Forge response, and an in-memory Teams GraphQL API. Used only by unit tests. */
import { rawAccountId, rawTeamId } from '../ids';
import type { Caller, HttpMethod, RawResponse } from '../transport';
import type { CalledAs } from '../types';

export const response = (status: number, body: unknown, headers: Record<string, string> = {}): RawResponse => ({
  status,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

export const ok = (body: unknown) => response(200, body);

export interface FakeTeam {
  id: string;
  displayName: string;
  membershipSettings: string;
  members: string[];
  state: string;
}

/** Answers the app's Teams queries by operation name. Every caller may do everything unless `deny` says otherwise. */
export class FakeTeamsApi {
  teams = new Map<string, FakeTeam>();
  requests: { op: string; variables: Record<string, unknown>; calledAs: CalledAs }[] = [];
  deny = new Set<string>();
  private next = 1;

  caller(calledAs: CalledAs = 'user'): Caller {
    return {
      calledAs,
      graph: async (query, variables) => this.handle(query, variables as Record<string, unknown>, calledAs),
      jira: async (method: HttpMethod, path: string) => response(404, { errorMessages: [`fake: no ${method} ${path}`] }),
    };
  }

  add(team: Partial<FakeTeam> & { id: string }) {
    this.teams.set(team.id, { displayName: 'ZZ-FEAS-x', membershipSettings: 'MEMBER_INVITE', members: [], state: 'ACTIVE', ...team });
  }

  private handle(query: string, v: Record<string, unknown>, calledAs: CalledAs): RawResponse {
    const op = /(?:mutation|query) (\w+)/.exec(query)?.[1] ?? '?';
    this.requests.push({ op, variables: v, calledAs });
    const input = (v.input ?? {}) as Record<string, unknown>;
    const teamId = input.teamId ? rawTeamId(String(input.teamId)) : '';
    const denied = { success: false, errors: [{ message: 'Forbidden', extensions: { statusCode: 403, errorType: 'Forbidden' } }] };
    switch (op) {
      case 'CreateTeam': {
        const id = `team-${this.next++}`;
        const team: FakeTeam = {
          id,
          displayName: String(input.displayName),
          membershipSettings: String(input.membershipSettings),
          members: ((input.members as string[]) ?? []).map(rawAccountId),
          state: 'ACTIVE',
        };
        this.teams.set(id, team);
        const payload = {
          success: true,
          errors: [],
          team: { id: `ari:cloud:identity::team/${id}`, displayName: team.displayName, permissions: ['CAN_MANAGE_TEAM'] },
        };
        return ok({ data: { team: { createTeam: payload } } });
      }
      case 'AddMembers':
      case 'RemoveMembers': {
        const field = op === 'AddMembers' ? 'addMembers' : 'removeMembers';
        if (this.deny.has(`${op}:${teamId}`)) return ok({ data: { team: { [field]: denied } } });
        const team = this.teams.get(teamId)!;
        const ids = input.memberIds as string[];
        team.members = op === 'AddMembers' ? [...new Set([...team.members, ...ids])] : team.members.filter((m) => !ids.includes(m));
        return ok({ data: { team: { [field]: { success: true, errors: [], failedMembers: [] } } } });
      }
      case 'DeleteTeam': {
        if (this.deny.has(`DeleteTeam:${teamId}`)) return ok({ data: { team: { deleteTeam: denied } } });
        this.teams.delete(teamId);
        return ok({ data: { team: { deleteTeam: { success: true, errors: [] } } } });
      }
      case 'TeamMembers': {
        const team = this.teams.get(String(v.id));
        if (!team) return ok({ data: { team: { teamV2: null } }, errors: [{ message: 'Not found', extensions: { statusCode: 404 } }] });
        const first = Number(v.first);
        const start = v.after ? Number(v.after) : 0;
        const page = team.members.slice(start, start + first);
        const end = start + page.length;
        return ok({
          data: {
            team: {
              teamV2: {
                id: team.id,
                displayName: team.displayName,
                state: team.state,
                permissions: ['CAN_VIEW_TEAM', 'CAN_MANAGE_TEAM'],
                members: {
                  nodes: page.map((accountId) => ({ member: { accountId } })),
                  pageInfo: { hasNextPage: end < team.members.length, endCursor: String(end) },
                },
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
