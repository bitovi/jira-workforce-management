import Resolver from '@forge/resolver';
import { appCaller, userCaller } from './forgeClient';
import { rawCloudId } from './ids';
import { Refused, Workforce } from './service';
import { forgeStore } from './store';

interface Ctx {
  accountId?: string;
  cloudId?: string;
}

const workforce = (context: unknown) => {
  const ctx = context as Ctx;
  if (!ctx.accountId) throw new Refused('Sign in to use this app.');
  return new Workforce({ store: forgeStore, app: appCaller(), user: userCaller(), cloudId: ctx.cloudId ?? '', accountId: ctx.accountId });
};

const isNeedsAuth = (e: unknown) => (e as { name?: string })?.name === 'NEEDS_AUTHENTICATION_ERR';

/** Every resolver returns `{ data }` or `{ error }`, so the screen can show a refusal as is. */
const define = <P>(resolver: Resolver, key: string, run: (w: Workforce, payload: P, context: unknown) => Promise<unknown>) =>
  resolver.define(key, async ({ payload, context }) => {
    try {
      return { data: await run(workforce(context), (payload ?? {}) as P, context) };
    } catch (e) {
      // Consent prompts must reach the screen so Forge can ask the user to allow access.
      if (isNeedsAuth(e)) throw e;
      if (e instanceof Refused) return { error: e.message, refused: true };
      console.error(key, e);
      return { error: `Something went wrong: ${(e as Error)?.message ?? String(e)}` };
    }
  });

const resolver = new Resolver();

define(resolver, 'whoami', async (w, _p, context) => ({
  accountId: w.me,
  admin: await w.isAdmin(),
  appAccountId: await w.appAccountId(),
  cloudId: rawCloudId((context as Ctx).cloudId ?? ''),
  settings: await w.settings(),
}));
define(resolver, 'listTeams', (w) => w.listTeams());
define(resolver, 'getTeam', (w, p: { teamId: string }) => w.getTeam(p.teamId));
define(resolver, 'createTeam', (w, p: { name: string; placeholderAccountId?: string }) => w.createTeam(p));
define(resolver, 'connectTeam', (w, p: { teamRef: string }) => w.connectTeam(p));
define(resolver, 'disconnectTeam', (w, p: { teamId: string; removeApp?: boolean }) => w.disconnectTeam(p));
define(resolver, 'openRequest', (w, p: { teamId: string; roleTitle: string; notes?: string }) => w.openRequest(p));
define(resolver, 'editRequest', (w, p: { teamId: string; requestId: string; roleTitle: string; notes?: string }) => w.editRequest(p));
define(resolver, 'cancelRequest', (w, p: { teamId: string; requestId: string }) => w.cancelRequest(p));
define(resolver, 'fillRequest', (w, p: { teamId: string; requestId: string; accountId: string }) => w.fillRequest(p));
define(resolver, 'confirmFill', (w, p: { teamId: string; requestId: string }) => w.confirmFill(p));
define(resolver, 'removeMember', (w, p: { teamId: string; accountId: string }) => w.removeMember(p));
define(resolver, 'searchEpics', (w, p: { text?: string }) => w.searchEpics(p.text));
define(resolver, 'assignEpic', (w, p: { teamId: string; issueKey: string }) => w.assignEpic(p));
define(resolver, 'exportLogCsv', (w) => w.exportLogCsv());
define(resolver, 'saveSettings', (w, p: { placeholderAccountId?: string; allowedCloudIds?: string }) => w.saveSettings(p));

export const handler = resolver.getDefinitions();
