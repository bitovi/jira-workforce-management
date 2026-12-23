import api, { assumeTrustedRoute } from '@forge/api';
import type { Caller, HttpMethod } from './transport';

type Requester = ReturnType<typeof api.asApp> | ReturnType<typeof api.asUser>;

const jiraVia = (requester: Requester) => (method: HttpMethod, path: string, body?: unknown) =>
  requester.requestJira(assumeTrustedRoute(path), {
    method,
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** The signed-in user (resolver) or, with an account ID, that user in the background (test 10). */
export function userCaller(backgroundAccountId?: string): Caller {
  const user = backgroundAccountId ? api.asUser(backgroundAccountId) : api.asUser();
  return {
    calledAs: backgroundAccountId ? 'background-user' : 'user',
    graph: (query, variables) => user.requestGraph(query, variables),
    teamworkGraph: (query, variables, operationName) => user.requestTeamworkGraph(query, variables, operationName),
    jira: jiraVia(user),
  };
}

export function appCaller(): Caller {
  const app = api.asApp();
  return {
    calledAs: 'app',
    graph: (query, variables) => app.requestGraph(query, variables),
    jira: jiraVia(app),
  };
}
