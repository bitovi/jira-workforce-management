import type { Sent } from './classify';
import type { Call, CalledAs } from './types';

/** The parts of a Forge `Response` this app uses, so tests can fake it. */
export interface RawResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** One way of calling Atlassian: as the current user, as the app, or as a named user in the background. */
export interface Caller {
  calledAs: CalledAs;
  graph(query: string, variables: unknown): Promise<RawResponse>;
  /** Only `asUser` has Teamwork Graph. */
  teamworkGraph?(query: string, variables: unknown, operationName: string): Promise<RawResponse>;
  /** `path` must already be URL-safe (see jira.ts). */
  jira(method: HttpMethod, path: string, body?: unknown): Promise<RawResponse>;
}

export class Recorder {
  readonly calls: Call[] = [];
  record(call: Call) {
    this.calls.push(call);
  }
}

export interface SendOptions {
  timeoutMs?: number;
  /** Retries happen only after a 429, because then the request did not run. */
  max429Retries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Called if an answer arrives after the timeout, e.g. to save a team that was created anyway. */
  onLateResponse?: (sent: Sent) => void | Promise<void>;
  /**
   * In the resolver, a consent error must reach the screen so Forge can ask the
   * user to allow access. In the background there is no screen, so it is recorded.
   */
  rethrowNeedsAuth?: boolean;
}

export const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_STORED_RESPONSE_CHARS = 30_000;
const TIMEOUT = Symbol('timeout');

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const parse = (body: string): unknown => {
  if (!body) return '';
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
};

/** Keeps stored results under the KVS value size limit. */
export const storable = (response: unknown): unknown => {
  const json = JSON.stringify(response) ?? '';
  return json.length <= MAX_STORED_RESPONSE_CHARS
    ? response
    : { truncated: true, totalChars: json.length, head: json.slice(0, MAX_STORED_RESPONSE_CHARS) };
};

const isNeedsAuth = (e: unknown) => (e as { name?: string })?.name === 'NEEDS_AUTHENTICATION_ERR';

async function readResponse(res: RawResponse): Promise<Sent & { traceId?: string; retryAfter?: number }> {
  const body = parse(await res.text());
  const traceId =
    res.headers.get('atl-traceid') ?? res.headers.get('x-b3-traceid') ?? res.headers.get('x-trace-id') ?? undefined;
  const retryAfter = Number(res.headers.get('retry-after'));
  return { httpStatus: res.status, body, traceId, retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined };
}

/**
 * Sends one request and records it. Never resends after a timeout or a thrown
 * error: the request may have run. Resends only after a 429.
 */
export async function send(
  recorder: Recorder,
  caller: Caller,
  operation: string,
  request: () => Promise<RawResponse>,
  opts: SendOptions = {},
): Promise<Sent> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const max429 = opts.max429Retries ?? 2;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;

  for (let attempt = 0; ; attempt++) {
    const started = now();
    const pending = request();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);
    });
    let res: RawResponse | typeof TIMEOUT;
    try {
      res = await Promise.race([pending, timeout]);
    } catch (e) {
      if (isNeedsAuth(e) && opts.rethrowNeedsAuth !== false) throw e;
      const err = e as { name?: string; message?: string; errorCode?: string; status?: number };
      const thrown = { name: err?.name, message: String(err?.message ?? e), errorCode: err?.errorCode, status: err?.status };
      recorder.record({ operation, calledAs: caller.calledAs, httpStatus: 0, durationMs: now() - started, response: { thrown } });
      return { httpStatus: 0, thrown };
    } finally {
      clearTimeout(timer);
    }

    if (res === TIMEOUT) {
      recorder.record({
        operation,
        calledAs: caller.calledAs,
        httpStatus: 0,
        durationMs: now() - started,
        response: { timedOut: true, afterMs: timeoutMs, note: 'not resent; the request may have run' },
      });
      pending
        .then(readResponse)
        .then((late) => opts.onLateResponse?.(late))
        .catch(() => undefined);
      return { httpStatus: 0, timedOut: true };
    }

    const sent = await readResponse(res);
    recorder.record({
      operation,
      calledAs: caller.calledAs,
      httpStatus: sent.httpStatus,
      traceId: sent.traceId,
      durationMs: now() - started,
      response: storable(sent.body),
    });
    if (sent.httpStatus === 429 && attempt < max429) {
      await sleep(Math.min((sent.retryAfter ?? 2) * 1000, 10_000));
      continue;
    }
    return { httpStatus: sent.httpStatus, body: sent.body };
  }
}
