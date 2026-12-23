/**
 * Every Teams GraphQL call the app makes. The prototype calls these only as
 * the app (see RESULTS.md: Forge doesn't offer the Teams scopes to users).
 * The queries are the ones Atlassian's Terraform provider sends
 * (internal/aggClient/team.go), except where noted.
 */
import { classifyMutation, classifyQuery, classifyTeamRead, type Sent, type Verdict } from './classify';
import { rawAccountId, rawCloudId, rawTeamId, siteAri, teamAri, userAri } from './ids';
import { send, type Caller, type Recorder, type SendOptions } from './transport';

export interface CallCtx {
  caller: Caller;
  recorder: Recorder;
  opts?: SendOptions;
}

export type MembershipSettings = 'OPEN' | 'MEMBER_INVITE';

export interface TeamInfo {
  id: string;
  displayName?: string;
  state?: string;
  permissions?: string[];
  membershipSettings?: string;
}

const PAYLOAD_ERRORS = 'errors { message extensions { statusCode errorType } }';

export const CREATE_TEAM = `mutation CreateTeam($input: TeamCreateTeamInput!) {
  team @optIn(to: "Team-crud") {
    createTeam(input: $input) {
      team { id displayName description membershipSettings state permissions }
      success
      ${PAYLOAD_ERRORS}
    }
  }
}`;

export const DELETE_TEAM = `mutation DeleteTeam($input: TeamDeleteTeamInput!) {
  team @optIn(to: "Team-crud") {
    deleteTeam(input: $input) {
      success
      ${PAYLOAD_ERRORS}
    }
  }
}`;

const membersMutation = (name: 'AddMembers' | 'RemoveMembers') => {
  const field = name === 'AddMembers' ? 'addMembers' : 'removeMembers';
  return `mutation ${name}($input: Team${name}Input!) {
  team @optIn(to: "Team") @optIn(to: "Team-members") {
    ${field}(input: $input) {
      success
      ${PAYLOAD_ERRORS}
      failedMembers { accountId code message }
    }
  }
}`;
};
export const ADD_MEMBERS = membersMutation('AddMembers');
export const REMOVE_MEMBERS = membersMutation('RemoveMembers');

/** The provider's TeamV2 and TeamMembers queries merged into one. */
export const TEAM_MEMBERS = `query TeamMembers($id: ID!, $siteId: String!, $first: Int!, $after: String) {
  team @optIn(to: "Team-crud") {
    teamV2(id: $id, siteId: $siteId) {
      id displayName state permissions membershipSettings
      members(first: $first, after: $after, state: FULL_MEMBER) {
        nodes { member { accountId } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

type Obj = Record<string, unknown>;
const get = (v: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Obj)[k] : undefined), v);

const toTeamInfo = (t: unknown): TeamInfo | undefined => {
  const id = get(t, 'id');
  if (typeof id !== 'string' || !id) return undefined;
  const team = t as Obj;
  return {
    id: rawTeamId(id),
    displayName: team.displayName as string | undefined,
    state: team.state as string | undefined,
    permissions: Array.isArray(team.permissions) ? (team.permissions as string[]) : undefined,
    membershipSettings: team.membershipSettings as string | undefined,
  };
};

const graph = (ctx: CallCtx, operation: string, query: string, variables: unknown, opts?: SendOptions) =>
  send(ctx.recorder, ctx.caller, operation, () => ctx.caller.graph(query, variables), { ...ctx.opts, ...opts });

export interface MutationResult {
  verdict: Verdict;
  sent: Sent;
}

export interface CreateTeamResult extends MutationResult {
  /** Present whenever the payload names a team, even if the mutation reported a failure. */
  team?: TeamInfo;
}

export const createTeamTeam = (body: unknown) => toTeamInfo(get(body, 'data', 'team', 'createTeam', 'team'));

export async function createTeam(
  ctx: CallCtx,
  input: {
    cloudId: string;
    displayName: string;
    description: string;
    membershipSettings: MembershipSettings;
    memberAccountIds: string[];
  },
  opts?: SendOptions,
): Promise<CreateTeamResult> {
  const sent = await graph(
    ctx,
    'createTeam',
    CREATE_TEAM,
    {
      input: {
        displayName: input.displayName,
        description: input.description,
        membershipSettings: input.membershipSettings,
        scopeId: siteAri(input.cloudId),
        members: input.memberAccountIds.map(userAri),
      },
    },
    opts,
  );
  return { sent, verdict: classifyMutation(sent, ['team', 'createTeam']), team: createTeamTeam(sent.body) };
}

export async function deleteTeam(ctx: CallCtx, input: { cloudId: string; teamId: string }): Promise<MutationResult> {
  const sent = await graph(ctx, 'deleteTeam', DELETE_TEAM, {
    input: { teamId: teamAri(input.teamId), scopeId: siteAri(input.cloudId) },
  });
  return { sent, verdict: classifyMutation(sent, ['team', 'deleteTeam']) };
}

/** True when a delete failed only because the team is already gone (404/410). */
export function alreadyGone(sent: Sent): boolean {
  const errors = get(sent.body, 'data', 'team', 'deleteTeam', 'errors');
  return (
    Array.isArray(errors) &&
    errors.some((e) => {
      const ext = get(e, 'extensions') as Obj | undefined;
      return ext?.statusCode === 404 || ext?.statusCode === 410 || ext?.errorType === 'Gone' || ext?.errorType === 'NotFound';
    })
  );
}

async function changeMembers(
  ctx: CallCtx,
  kind: 'addMembers' | 'removeMembers',
  input: { cloudId: string; teamId: string; accountIds: string[] },
): Promise<MutationResult> {
  const sent = await graph(ctx, kind, kind === 'addMembers' ? ADD_MEMBERS : REMOVE_MEMBERS, {
    input: {
      teamId: teamAri(input.teamId),
      scopeId: siteAri(input.cloudId),
      memberIds: input.accountIds.map(rawAccountId),
    },
  });
  return { sent, verdict: classifyMutation(sent, ['team', kind]) };
}

export const addMembers = (ctx: CallCtx, input: { cloudId: string; teamId: string; accountIds: string[] }) =>
  changeMembers(ctx, 'addMembers', input);
export const removeMembers = (ctx: CallCtx, input: { cloudId: string; teamId: string; accountIds: string[] }) =>
  changeMembers(ctx, 'removeMembers', input);

export interface TeamRead {
  verdict: Verdict;
  team?: TeamInfo;
  /** Raw account IDs of full members, across all pages. */
  members?: string[];
  pages: number;
}

/** Reads a team and all its full members, page by page. */
export async function readTeam(
  ctx: CallCtx,
  input: { cloudId: string; teamId: string; pageSize?: number; maxPages?: number },
): Promise<TeamRead> {
  const pageSize = input.pageSize ?? 50;
  const maxPages = input.maxPages ?? 20;
  const members: string[] = [];
  let after: string | undefined;
  let team: TeamInfo | undefined;
  for (let page = 1; page <= maxPages; page++) {
    const sent = await graph(ctx, 'teamV2', TEAM_MEMBERS, {
      id: rawTeamId(input.teamId),
      siteId: rawCloudId(input.cloudId),
      first: pageSize,
      ...(after ? { after } : {}),
    });
    const verdict = classifyTeamRead(sent, { expectMembers: true });
    const t = get(sent.body, 'data', 'team', 'teamV2');
    team = toTeamInfo(t) ?? team;
    if (!verdict.ok) return { verdict, team, pages: page };
    const nodes = get(t, 'members', 'nodes');
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const id = get(node, 'member', 'accountId');
      if (typeof id === 'string') members.push(rawAccountId(id));
    }
    const hasNext = get(t, 'members', 'pageInfo', 'hasNextPage') === true;
    const cursor = get(t, 'members', 'pageInfo', 'endCursor');
    if (!hasNext) return { verdict, team, members, pages: page };
    if (typeof cursor !== 'string' || cursor === after) {
      return { verdict: { ok: false, outcome: 'INCONCLUSIVE', reason: 'hasNextPage with no new endCursor' }, team, members, pages: page };
    }
    after = cursor;
  }
  return { verdict: { ok: false, outcome: 'INCONCLUSIVE', reason: `more than ${maxPages} pages of members` }, team, members, pages: maxPages };
}

/** Fields that say whether a team's members are managed outside Atlassian Teams. Found by introspection, Dec 2026. */
export const TEAM_DETAILS = `query TeamDetails($id: ID!, $siteId: String!) {
  team @optIn(to: "Team-crud") {
    teamV2(id: $id, siteId: $siteId) {
      id displayName state membershipSettings isVerified
      type { name verified default }
    }
  }
}`;

export interface TeamDetails {
  id: string;
  displayName?: string;
  isVerified?: boolean;
  type?: { name?: string; verified?: boolean; default?: string };
}

export async function readTeamDetails(ctx: CallCtx, input: { cloudId: string; teamId: string }): Promise<{ verdict: Verdict; team?: TeamDetails }> {
  const sent = await graph(ctx, 'teamV2 details', TEAM_DETAILS, { id: rawTeamId(input.teamId), siteId: rawCloudId(input.cloudId) });
  const verdict = classifyQuery(sent, ['team', 'teamV2']);
  const t = get(sent.body, 'data', 'team', 'teamV2') as Obj | undefined;
  if (!verdict.ok || !t) return { verdict };
  return {
    verdict,
    team: {
      id: rawTeamId(String(t.id)),
      displayName: t.displayName as string | undefined,
      isVerified: t.isVerified as boolean | undefined,
      type: t.type as TeamDetails['type'],
    },
  };
}
