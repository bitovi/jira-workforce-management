import { keys, type Store } from './store';
import type { Result, Setup } from './types';
import { ACCOUNT_NAMES } from './types';

export interface ResultSummary {
  key: string;
  testId: string;
  part: string;
  ranBy: Result['ranBy'];
  calledAs: Result['calledAs'];
  outcome: Result['outcome'];
  passed: boolean | null;
  startedAt: string;
  durationMs: number;
  runId: string;
  notes: string;
  steps: Result['steps'];
}

export async function listResults(store: Store): Promise<{ key: string; value: Result }[]> {
  const all = await store.list<Result>('result:');
  return all.sort((a, b) => a.value.startedAt.localeCompare(b.value.startedAt));
}

export const summarize = ({ key, value: r }: { key: string; value: Result }): ResultSummary => ({
  key,
  testId: r.testId,
  part: r.part,
  ranBy: r.ranBy,
  calledAs: r.calledAs,
  outcome: r.outcome,
  passed: r.passed,
  startedAt: r.startedAt,
  durationMs: r.durationMs,
  runId: r.runId,
  notes: r.notes,
  steps: r.steps,
});

/** The latest result for each test, part and role. */
export function latest(results: { key: string; value: Result }[]): ResultSummary[] {
  const byKey = new Map<string, { key: string; value: Result }>();
  for (const r of results) byKey.set(`${r.value.testId}|${r.value.part}|${r.value.ranBy}`, r);
  return [...byKey.values()].map(summarize);
}

const ACCOUNT_ID = /\b(?:\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24})\b/gi;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PERSON_FIELDS = ['name', 'displayName', 'emailAddress', 'email', 'nickname', 'avatarUrls', 'picture'];

/**
 * Replaces account IDs with the names in the spec's accounts table, other
 * account IDs with "Unknown account N", people's names next to an account ID
 * with the same label, and email addresses with "[email]".
 */
export function makeRedactor(setup: Setup, appAccountId?: string) {
  const labels = new Map<string, string>();
  for (const name of ACCOUNT_NAMES) {
    const id = setup.accounts?.[name];
    if (id) labels.set(id, name);
  }
  if (appAccountId) labels.set(appAccountId, 'App');
  let unknown = 0;
  const labelFor = (id: string) => {
    if (!labels.has(id)) labels.set(id, `Unknown account ${++unknown}`);
    return labels.get(id)!;
  };

  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = { ...(v as Record<string, unknown>) };
      if (typeof o.accountId === 'string') {
        const label = labelFor(o.accountId.replace(/^ari:cloud:identity::user\//, ''));
        for (const f of PERSON_FIELDS) if (f in o) o[f] = f === 'name' || f === 'displayName' ? label : '[redacted]';
      }
      for (const [k, val] of Object.entries(o)) o[k] = walk(val);
      return o;
    }
    return v;
  };

  return (value: unknown): unknown => {
    let text = JSON.stringify(walk(value)) ?? 'null';
    // Longest first, so an ID that contains another is replaced whole.
    for (const [id, label] of [...labels.entries()].sort((a, b) => b[0].length - a[0].length)) {
      text = text.split(id).join(label);
    }
    text = text.replace(ACCOUNT_ID, (id) => labelFor(id)).replace(EMAIL, '[email]');
    return JSON.parse(text);
  };
}

const byTest = (a: Result, b: Result) =>
  Number(a.testId) - Number(b.testId) || a.part.localeCompare(b.part) || a.startedAt.localeCompare(b.startedAt);

export function exportJson(results: Result[], setup: Setup, appAccountId?: string): string {
  const redact = makeRedactor(setup, appAccountId);
  return JSON.stringify(
    redact({ exportedAt: new Date().toISOString(), siteLabel: setup.siteLabel ?? null, results: [...results].sort(byTest) }),
    null,
    2,
  );
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
const passText = (p: boolean | null) => (p === null ? 'n/a (records only)' : p ? 'yes' : 'no');

export function exportMarkdown(results: Result[], setup: Setup, appAccountId?: string): string {
  const redact = makeRedactor(setup, appAccountId);
  const sorted = (redact([...results].sort(byTest)) as Result[]) ?? [];
  const lines = [
    '# Teams feasibility results',
    '',
    `Exported ${new Date().toISOString()}${setup.siteLabel ? ` from ${setup.siteLabel}` : ''}. Account IDs are replaced by the names in the spec's accounts table.`,
    '',
    '| Test | Part | Ran by | Called as | Outcome | Passed | Started | Duration |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...sorted.map(
      (r) =>
        `| ${r.testId} | ${cell(r.part)} | ${r.ranBy} | ${r.calledAs} | ${r.outcome} | ${passText(r.passed)} | ${r.startedAt} | ${(r.durationMs / 1000).toFixed(1)}s |`,
    ),
    '',
  ];
  for (const r of sorted) {
    lines.push(
      `## Test ${r.testId} · ${r.part} · ${r.ranBy} · run ${r.runId}`,
      '',
      `**Outcome:** ${r.outcome} · **Passed:** ${passText(r.passed)} · **Called as:** ${r.calledAs}`,
      '',
      '**Steps**',
      '',
      ...(r.steps.length ? r.steps.map((s) => `- ${s.outcome}${s.info ? ' (recorded only)' : ''}: ${s.name}. ${s.detail}`) : ['- (none)']),
      '',
    );
    if (r.notes) lines.push('**Notes**', '', ...r.notes.split('\n').map((n) => `- ${n}`), '');
    lines.push(
      `<details><summary>Raw calls (${r.calls.length})</summary>`,
      '',
      '```json',
      JSON.stringify(r.calls, null, 2),
      '```',
      '',
      '</details>',
      '',
    );
  }
  return lines.join('\n');
}

export async function loadForExport(store: Store) {
  const [results, setup, appAccountId] = await Promise.all([
    listResults(store),
    store.get<Setup>(keys.setup),
    store.get<string>(keys.appAccountId),
  ]);
  return { results: results.map((r) => r.value), setup: setup ?? { accounts: {} }, appAccountId };
}
