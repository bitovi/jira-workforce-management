import api, { assumeTrustedRoute } from '@forge/api';
import type { Caller, HttpMethod } from './transport';

type Requester = ReturnType<typeof api.asApp> | ReturnType<typeof api.asUser>;

const jiraVia = (requester: Requester) => (method: HttpMethod, path: string, body?: unknown) =>
  requester.requestJira(assumeTrustedRoute(path), {
    method,
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** The signed-in user. Used only for Jira: Teams calls as the user fail with InsufficientOAuthGrants. */
export function userCaller(): Caller {
  const user = api.asUser();
  return {
    calledAs: 'user',
    graph: () => Promise.reject(new Error('Teams calls are made only as the app.')),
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
