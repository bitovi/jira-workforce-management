/** Jira REST calls. Paths are built here with encodeURIComponent, so they are safe to pass as trusted routes. */
import { classifyRest, type Verdict } from './classify';
import { rawTeamId } from './ids';
import type { CallCtx } from './teamsApi';
import { send } from './transport';

type Obj = Record<string, unknown>;
const enc = encodeURIComponent;

const rest = (ctx: CallCtx, operation: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) =>
  send(ctx.recorder, ctx.caller, operation, () => ctx.caller.jira(method, path, body), ctx.opts);

/** The Team field's type in Atlassian's docs. */
export const TEAM_FIELD_TYPE = 'com.atlassian.teams:rm-teams-custom-field-team';
/** The type bitovi-training's Team field actually has (Dec 2026). */
export const TEAM_FIELD_TYPE_LIVE = 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team';
const TEAM_FIELD_TYPES = [TEAM_FIELD_TYPE_LIVE, TEAM_FIELD_TYPE];

export async function findTeamField(
  ctx: CallCtx,
): Promise<{ verdict: Verdict; fieldId?: string; name?: string; type?: string; candidates?: string[] }> {
  const sent = await rest(ctx, 'GET /field', 'GET', '/rest/api/3/field');
  const verdict = classifyRest(sent);
  if (!verdict.ok) return { verdict };
  const fields = Array.isArray(sent.body) ? (sent.body as Obj[]) : [];
  const typeOf = (f: Obj) => (f.schema as Obj | undefined)?.custom as string | undefined;
  const matches = fields.filter((f) => TEAM_FIELD_TYPES.includes(typeOf(f) ?? ''));
  const candidates = matches.map((f) => `${f.id} "${f.name}" (${typeOf(f)})`);
  const rank = (f: Obj) => TEAM_FIELD_TYPES.indexOf(typeOf(f)!) * 2 + (f.name === 'Team' ? 0 : 1);
  const field = [...matches].sort((a, b) => rank(a) - rank(b))[0];
  if (!field) return { verdict: { ok: false, outcome: 'INCONCLUSIVE', reason: `no field with schema.custom ${TEAM_FIELD_TYPES.join(' or ')}` } };
  return { verdict, fieldId: String(field.id), name: String(field.name), type: typeOf(field), candidates };
}

export async function myself(ctx: CallCtx): Promise<{ verdict: Verdict; accountId?: string; displayName?: string }> {
  const sent = await rest(ctx, 'GET /myself', 'GET', '/rest/api/3/myself');
  const verdict = classifyRest(sent);
  const body = (sent.body ?? {}) as Obj;
  return { verdict, accountId: body.accountId as string | undefined, displayName: body.displayName as string | undefined };
}

export async function setTeamField(
  ctx: CallCtx,
  input: { key: string; fieldId: string; teamId: string | null },
): Promise<{ verdict: Verdict }> {
  const value = input.teamId === null ? null : rawTeamId(input.teamId);
  const sent = await rest(ctx, `PUT /issue (Team = ${value === null ? 'null' : 'team'})`, 'PUT', `/rest/api/3/issue/${enc(input.key)}`, {
    fields: { [input.fieldId]: value },
  });
  return { verdict: classifyRest(sent) };
}

export async function getFields(ctx: CallCtx, key: string, fields: string[]): Promise<{ verdict: Verdict; fields?: Obj }> {
  const sent = await rest(ctx, 'GET /issue', 'GET', `/rest/api/3/issue/${enc(key)}?fields=${fields.map(enc).join(',')}`);
  const verdict = classifyRest(sent);
  return { verdict, fields: verdict.ok ? ((sent.body as Obj)?.fields as Obj) : undefined };
}

export interface IssueSummary {
  key: string;
  summary: string;
  status?: string;
}

export async function searchJql(ctx: CallCtx, jql: string, maxResults = 50): Promise<{ verdict: Verdict; issues?: IssueSummary[] }> {
  const sent = await rest(ctx, 'POST /search/jql', 'POST', '/rest/api/3/search/jql', {
    jql,
    fields: ['summary', 'status'],
    maxResults,
  });
  const verdict = classifyRest(sent);
  const issues = (sent.body as Obj | undefined)?.issues;
  return {
    verdict,
    issues: Array.isArray(issues)
      ? issues.map((i) => {
          const fields = ((i as Obj).fields ?? {}) as Obj;
          return { key: String((i as Obj).key), summary: String(fields.summary ?? ''), status: (fields.status as Obj | undefined)?.name as string | undefined };
        })
      : undefined,
  };
}

/** JQL for a team's epics. Team IDs are UUIDs, so they are safe unquoted (live check C2). */
export const teamEpicsJql = (teamId: string) => `"Team[Team]" = ${rawTeamId(teamId)} AND issuetype = Epic ORDER BY updated DESC`;

/** True when the caller holds Jira's global Administer permission. */
export async function isJiraAdmin(ctx: CallCtx): Promise<{ verdict: Verdict; admin: boolean }> {
  const sent = await rest(ctx, 'GET /mypermissions', 'GET', '/rest/api/3/mypermissions?permissions=ADMINISTER');
  const verdict = classifyRest(sent);
  const perm = ((sent.body as Obj | undefined)?.permissions as Obj | undefined)?.ADMINISTER as Obj | undefined;
  return { verdict, admin: verdict.ok && perm?.havePermission === true };
}

/** Display names for account IDs, as the app. Unknown IDs are left out. */
export async function displayNames(ctx: CallCtx, accountIds: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const ids = [...new Set(accountIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 50) {
    const query = ids.slice(i, i + 50).map((id) => `accountId=${enc(id)}`).join('&');
    const sent = await rest(ctx, 'GET /user/bulk', 'GET', `/rest/api/3/user/bulk?maxResults=50&${query}`);
    const values = (sent.body as Obj | undefined)?.values;
    for (const u of Array.isArray(values) ? (values as Obj[]) : []) out[String(u.accountId)] = String(u.displayName ?? u.accountId);
  }
  return out;
}
