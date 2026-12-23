import Resolver from '@forge/resolver';
import { cleanupStep } from './cleanup';
import { appCaller, userCaller } from './forgeClient';
import { allowedCloudIds, isAllowedSite } from './guards';
import { rawCloudId } from './ids';
import * as jira from './jira';
import { exportJson, exportMarkdown, latest, listResults, loadForExport } from './results';
import { advance, startRun, type Env } from './runner';
import { forgeStore, keys } from './store';
import { findPart, LIVE_TESTS } from './tests';
import { Recorder } from './transport';
import { ACCOUNT_NAMES, ROLES, type Result, type Setup } from './types';

interface Ctx {
  accountId?: string;
  cloudId?: string;
}

const env = (): Env => ({ store: forgeStore, user: userCaller(), app: appCaller(), allowedCloudIds: allowedCloudIds() });

const loadSetup = async () => (await forgeStore.get<Setup>(keys.setup)) ?? { accounts: {} };

/** An account can hold more than one role, e.g. when one admin also stands in as Manager. */
const rolesOf = (setup: Setup, accountId?: string) => ROLES.filter((r) => !!accountId && setup.accounts?.[r] === accountId);

const cloudIdOf = (context: Ctx) => rawCloudId(context.cloudId ?? '');

const resolver = new Resolver();

resolver.define('getState', async ({ context }) => {
  const ctx = context as Ctx;
  const setup = await loadSetup();
  const results = await listResults(forgeStore);
  // Also prompts the user to allow access on first use, before any test runs.
  const me = await jira.myself({ caller: userCaller(), recorder: new Recorder() });
  const last = latest(results);
  return {
    me: { accountId: ctx.accountId, displayName: me.displayName, roles: rolesOf(setup, ctx.accountId) },
    siteAllowed: isAllowedSite(cloudIdOf(ctx)),
    allowedConfigured: allowedCloudIds().length > 0,
    setup,
    tests: LIVE_TESTS.map((t) => ({
      id: t.id,
      question: t.question,
      signedInAs: t.signedInAs,
      mustPass: t.mustPass,
      parts: t.parts.map((p) => ({
        key: p.key,
        title: p.title,
        roles: p.roles,
        calledAs: p.calledAs,
        instructions: p.instructions ?? null,
        last: last.filter((r) => r.testId === t.id && r.part === p.key),
      })),
    })),
  };
});

resolver.define('saveSetup', async ({ payload }) => {
  const input = payload as Setup;
  const accounts: Setup['accounts'] = {};
  for (const name of ACCOUNT_NAMES) {
    const id = input.accounts?.[name]?.trim();
    if (id) accounts[name] = id;
  }
  const clean = (v?: string) => v?.trim() || undefined;
  const setup: Setup = {
    accounts,
    spaceKey: clean(input.spaceKey)?.toUpperCase(),
    manualTeamId: clean(input.manualTeamId),
    placeholderTeamId: clean(input.placeholderTeamId),
    siteLabel: clean(input.siteLabel),
  };
  await forgeStore.set(keys.setup, setup);
  return setup;
});

resolver.define('startRun', async ({ payload, context }) => {
  const { testId, part: partKey } = payload as { testId: string; part: string };
  const ctx = context as Ctx;
  const cloudId = cloudIdOf(ctx);
  if (!isAllowedSite(cloudId)) throw new Error(`This site (${cloudId}) is not in ALLOWED_CLOUD_IDS. Tests are refused here.`);
  const { part } = findPart(testId, partKey);
  const setup = await loadSetup();
  const roles = rolesOf(setup, ctx.accountId);
  if (!roles.length) throw new Error('Your account is not Admin, Manager or Outsider in setup.');
  const role = part.roles.find((r) => roles.includes(r));
  if (!role) throw new Error(`This part must be run by ${part.roles.join(' or ') || 'the trigger'}, not ${roles.join(' or ')}.`);
  const state = await startRun(env(), part, { testId, ranBy: role, accountId: ctx.accountId!, cloudId });
  if (roles.length > 1) {
    state.notes.push(`Ran as ${role} by an account that is also ${roles.filter((r) => r !== role).join(' and ')} in setup.`);
    await forgeStore.set(keys.run(state.runId), state);
  }
  return { runId: state.runId };
});

resolver.define('advance', async ({ payload }) => {
  const { testId, part: partKey, runId } = payload as { testId: string; part: string; runId: string };
  const { part } = findPart(testId, partKey);
  const r = await advance(env(), part, runId);
  return { done: r.done, waitMs: r.waitMs ?? 0, phase: r.phase ?? null, outcome: r.result?.outcome ?? null };
});

resolver.define('getResult', async ({ payload }) => {
  const { key } = payload as { key: string };
  if (!key.startsWith('result:')) throw new Error('Not a result key.');
  const [result, setup, appAccountId] = await Promise.all([
    forgeStore.get<Result>(key),
    loadSetup(),
    forgeStore.get<string>(keys.appAccountId),
  ]);
  if (!result) return null;
  // Same redaction as the export, so the screen never shows raw account IDs either.
  return JSON.parse(exportJson([result], setup, appAccountId)).results[0];
});

resolver.define('exportResults', async ({ payload }) => {
  const { format } = payload as { format: 'json' | 'markdown' };
  const { results, setup, appAccountId } = await loadForExport(forgeStore);
  return { text: format === 'json' ? exportJson(results, setup, appAccountId) : exportMarkdown(results, setup, appAccountId) };
});

resolver.define('cleanup', async ({ payload, context }) => {
  const { passId } = payload as { passId: string };
  const recorder = new Recorder();
  const report = await cleanupStep({
    store: forgeStore,
    cloudId: cloudIdOf(context as Ctx),
    user: userCaller(),
    app: appCaller(),
    recorder,
    passId,
    allowedCloudIds: allowedCloudIds(),
  });
  return report;
});

export const handler = resolver.getDefinitions();
