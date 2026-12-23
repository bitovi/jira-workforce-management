import type { FailureOutcome } from './types';

/** What came back from one request, before any interpretation. */
export interface Sent {
  /** 0 when no HTTP response arrived. */
  httpStatus: number;
  /** Parsed JSON, or the raw text when the body wasn't JSON. */
  body?: unknown;
  timedOut?: boolean;
  thrown?: { name?: string; message: string; errorCode?: string; status?: number };
}

export type Verdict =
  | { ok: true }
  | {
      ok: false;
      outcome: FailureOutcome;
      reason: string;
      requiredScopes?: string[];
      providedScopes?: string[];
    };

export interface GqlError {
  message?: string;
  path?: unknown[];
  extensions?: Record<string, unknown>;
}

export interface FailedMember {
  accountId?: string;
  code?: string;
  message?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const at = (value: unknown, path: string[]): unknown =>
  path.reduce<unknown>((v, key) => (isObject(v) ? v[key] : undefined), value);

/** Finds every array under `key` at any depth, since scope details aren't always in the same place. */
function collect(value: unknown, key: string, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => collect(v, key, out));
  else if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (k === key && Array.isArray(v)) out.push(...v.map(String));
      else collect(v, key, out);
    }
  }
  return out;
}

const text = (e: GqlError) => {
  const ext = e.extensions ?? {};
  return [e.message, ext.errorType, ext.classification, ext.code, ext.errorCode]
    .filter((v) => typeof v === 'string')
    .join(' | ');
};

const statusOf = (e: GqlError, fallback?: number) => {
  const s = e.extensions?.statusCode ?? e.extensions?.status;
  return typeof s === 'number' ? s : fallback;
};

const SCOPE = /\bscopes?\b/i;
const AUTH_CATEGORY = /auth(entication)?[ _-]?category|NEEDS_AUTHENTICATION|not allowed for (this )?(auth|caller|principal|app|user)|AUTH_CATEGORY/i;
const BAD_QUERY =
  /validation ?error|InvalidSyntax|invalid syntax|optIn|opt-in|Cannot query field|Unknown (type|argument|field)|Field '?[\w.]+'? (is )?undefined|Variable '?\$?\w+'? .*(type|required|coerce)|must be (defined|provided)|is not defined by type|Unknown operation/i;
const PERMISSION =
  /permission|forbidden|not authori[sz]ed|unauthori[sz]ed|access denied|not allowed|PERMISSION_DENIED|NOT_PERMITTED/i;
const NOT_FOUND = /not ?found|\bgone\b|does not exist/i;
const RATE = /rate ?limit|too many requests|RATE_LIMITED/i;

/**
 * Picks the most specific outcome across a list of errors. Scope beats auth
 * category beats query problems beats permissions, because each earlier kind
 * explains the later ones.
 */
export function classifyErrors(errors: GqlError[], httpStatus?: number): Exclude<Verdict, { ok: true }> {
  const reason = errors.map((e) => text(e) || JSON.stringify(e)).join('; ') || `HTTP ${httpStatus}`;
  const required = collect(errors, 'requiredScopes');
  const provided = collect(errors, 'providedScopes');
  if (required.length || provided.length || errors.some((e) => SCOPE.test(text(e)))) {
    return { ok: false, outcome: 'SCOPE_BLOCKED', reason, requiredScopes: required, providedScopes: provided };
  }
  if (errors.some((e) => AUTH_CATEGORY.test(text(e)))) return { ok: false, outcome: 'AUTH_BLOCKED', reason };
  const statuses = errors.map((e) => statusOf(e, httpStatus));
  if (errors.some((e) => BAD_QUERY.test(text(e))) || statuses.includes(400)) {
    return { ok: false, outcome: 'BAD_QUERY', reason };
  }
  if (statuses.includes(429) || errors.some((e) => RATE.test(text(e)))) {
    return { ok: false, outcome: 'INCONCLUSIVE', reason: `rate limited: ${reason}` };
  }
  if (statuses.some((s) => s === 401 || s === 403) || errors.some((e) => PERMISSION.test(text(e)))) {
    return { ok: false, outcome: 'PERMISSION_DENIED', reason };
  }
  if (statuses.some((s) => s === 404 || s === 410) || errors.some((e) => NOT_FOUND.test(text(e)))) {
    return { ok: false, outcome: 'INCONCLUSIVE', reason: `not found (wrong ID, or not visible to this caller): ${reason}` };
  }
  return { ok: false, outcome: 'INCONCLUSIVE', reason };
}

/** Transport-level problems: no answer, a thrown error, or a body that isn't GraphQL. */
function classifyTransport(sent: Sent): Verdict | undefined {
  if (sent.timedOut) return { ok: false, outcome: 'INCONCLUSIVE', reason: 'timed out; not resent' };
  if (sent.thrown) {
    const { message, errorCode, name, status } = sent.thrown;
    return classifyErrors([{ message, extensions: { errorType: errorCode ?? name } }], status);
  }
  if (sent.httpStatus === 429) return { ok: false, outcome: 'INCONCLUSIVE', reason: 'rate limited (HTTP 429)' };
  if (!isObject(sent.body)) {
    const bodyText = typeof sent.body === 'string' ? sent.body.slice(0, 500) : '';
    if (sent.httpStatus >= 200 && sent.httpStatus < 300) {
      return { ok: false, outcome: 'INCONCLUSIVE', reason: `HTTP ${sent.httpStatus} with no JSON body` };
    }
    return classifyErrors([{ message: bodyText || `HTTP ${sent.httpStatus}` }], sent.httpStatus);
  }
  return undefined;
}

const topErrors = (body: unknown): GqlError[] => {
  const errors = at(body, ['errors']);
  return Array.isArray(errors) ? (errors as GqlError[]) : [];
};

/**
 * A mutation answer. HTTP 200 is not success: top-level `errors`, `success`,
 * payload `errors` and `failedMembers` are all checked. `ok` here only means
 * the mutation was accepted; a separate read decides WORKS.
 */
export function classifyMutation(sent: Sent, payloadPath: string[]): Verdict {
  const transport = classifyTransport(sent);
  if (transport) return transport;
  const top = topErrors(sent.body);
  if (top.length) return classifyErrors(top, sent.httpStatus);
  if (sent.httpStatus < 200 || sent.httpStatus >= 300) {
    return classifyErrors([{ message: `HTTP ${sent.httpStatus}` }], sent.httpStatus);
  }
  const payload = at(sent.body, ['data', ...payloadPath]);
  if (!isObject(payload)) return { ok: false, outcome: 'INCONCLUSIVE', reason: 'no mutation payload in the response' };
  const payloadErrors = Array.isArray(payload.errors) ? (payload.errors as GqlError[]) : [];
  if (payloadErrors.length) return classifyErrors(payloadErrors);
  const failed = Array.isArray(payload.failedMembers) ? (payload.failedMembers as FailedMember[]) : [];
  if (failed.length) {
    // A rejected person appears only here, with an empty errors list.
    const verdict = classifyErrors(failed.map((m) => ({ message: [m.code, m.message].filter(Boolean).join(': ') })));
    return { ...verdict, reason: `failedMembers: ${verdict.reason}` };
  }
  if (payload.success !== true) {
    return { ok: false, outcome: 'INCONCLUSIVE', reason: `success=${String(payload.success)} with no error message` };
  }
  return { ok: true };
}

/** A `teamV2` read. `members: null` means the read failed; an empty team is `nodes: []`. */
export function classifyTeamRead(sent: Sent, opts: { expectMembers: boolean }): Verdict {
  const transport = classifyTransport(sent);
  if (transport) return transport;
  const top = topErrors(sent.body);
  const team = at(sent.body, ['data', 'team', 'teamV2']);
  if (top.length) return classifyErrors(top, sent.httpStatus);
  if (sent.httpStatus < 200 || sent.httpStatus >= 300) {
    return classifyErrors([{ message: `HTTP ${sent.httpStatus}` }], sent.httpStatus);
  }
  if (!isObject(team)) return { ok: false, outcome: 'INCONCLUSIVE', reason: 'teamV2 is null with no error' };
  if (opts.expectMembers && !isObject(team.members)) {
    return { ok: false, outcome: 'INCONCLUSIVE', reason: 'members is null: the read failed, it is not an empty team' };
  }
  return { ok: true };
}

/** Any other GraphQL query (Teamwork Graph, introspection). */
export function classifyQuery(sent: Sent, dataPath: string[]): Verdict {
  const transport = classifyTransport(sent);
  if (transport) return transport;
  const top = topErrors(sent.body);
  if (top.length) return classifyErrors(top, sent.httpStatus);
  if (sent.httpStatus < 200 || sent.httpStatus >= 300) {
    return classifyErrors([{ message: `HTTP ${sent.httpStatus}` }], sent.httpStatus);
  }
  if (at(sent.body, ['data', ...dataPath]) == null) {
    return { ok: false, outcome: 'INCONCLUSIVE', reason: `data.${dataPath.join('.')} is null with no error` };
  }
  return { ok: true };
}

/** A Jira REST answer. */
export function classifyRest(sent: Sent): Verdict {
  if (sent.timedOut || sent.thrown) return classifyTransport(sent)!;
  if (sent.httpStatus >= 200 && sent.httpStatus < 300) return { ok: true };
  const body = sent.body;
  const messages: string[] = [];
  if (isObject(body)) {
    if (Array.isArray(body.errorMessages)) messages.push(...body.errorMessages.map(String));
    if (isObject(body.errors)) messages.push(...Object.entries(body.errors).map(([k, v]) => `${k}: ${String(v)}`));
    if (typeof body.message === 'string') messages.push(body.message);
  } else if (typeof body === 'string') messages.push(body.slice(0, 500));
  return classifyErrors([{ message: messages.join('; ') || `HTTP ${sent.httpStatus}` }], sent.httpStatus);
}
