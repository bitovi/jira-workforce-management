# Workforce management (prototype Forge app)

A Forge app for Jira that lets people request roles on an Atlassian team, fill them, and plan "empty" teams against epics. Good enough to demo and learn from, not to sell. The spec is [../specs/prototype-spec.md](../specs/prototype-spec.md); why it works this way is in [../RESULTS.md](../RESULTS.md).

**How it changes teams.** Forge doesn't offer the Teams scopes for user consent, so the app makes every Teams change as itself (`asApp()`), and its own account is a member of every team it manages. The backend checks who may do what before every change, and writes each change to its own activity log with the real person's name, because Atlassian credits it to the app.

## Layout

| Path | Does |
| --- | --- |
| `manifest.yml` | Global page (Teams), admin page (Settings), one resolver |
| `src/backend/service.ts` | Permission checks, features, activity log. All logic lives here |
| `src/backend/resolver.ts` | Forge resolver; every call answers `{ data }` or `{ error }` |
| `src/backend/teamsApi.ts` | Every Teams GraphQL call (from the feasibility app, plus `readTeamDetails`) |
| `src/backend/jira.ts` | Team field, JQL, admin check, display names |
| `src/backend/classify.ts`, `transport.ts`, `ids.ts` | From the feasibility app: outcomes, timeouts and 429 retries, ID ↔ ARI |
| `src/backend/store.ts` | `@forge/kvs` keys: `team:`, `request:`, `log:`, `settings` |
| `src/frontend/teams.tsx` | Teams list and team page (UI Kit) |
| `src/frontend/settings.tsx` | Settings, connected teams, CSV export (UI Kit) |

## Setup

Needs Node 22.23.4 or later (`nvm use`).

```sh
cd prototype
npm install
cp .env.example .env    # never commit .env
```

The app is registered as "Workforce management" in the Bitovi developer space that owns the feasibility app (`7f0a19bb…`). Its ID is in `.env`; `manifest.yml` keeps the `${APP_ID}` placeholder. To register your own copy: `npm run forge -- register "Workforce management" -s <developer space id>`.

```sh
npm run check     # type check, lint, unit tests, forge lint
npm run deploy
npm run forge -- install --site bitovi-training.atlassian.net --product jira -e development
```

After installing, a Jira admin opens **Settings → Apps → Workforce management** and sets the default Placeholder account and the allowed sites. With no allowed sites, the app makes changes on any site it is installed on.

## Who can do what

Checked in the backend on every call, not only on screen. "Member" means a read of the team as the app shows the person as a full member.

| Person | Can |
| --- | --- |
| Team member | Open requests, fill or cancel them, remove members, assign the team to epics |
| Requester | Edit or cancel their own request |
| App admin (Jira global Administer) | Everything, plus disconnect teams, settings, CSV export |
| Anyone else | Create a new empty team; see connected teams and requests, read-only |

Nobody can remove the app's own account through the app. Setting an epic's Team is done as the signed-in user, so Jira's own edit permission also applies.

## Demo script

1. **Create empty team.** Name it and keep the default Placeholder. Atlassian creates an invite-only team with Placeholder and the app, then the app adds you. *Say:* in Atlassian, the team shows the app as a member named "Workforce management", so an "empty" team shows 2 members (live check C3).
2. **Request a role** on the team page, e.g. "Backend engineer".
3. **Fill** it: pick a person and press Fill. The app adds them once, then reads the team until they appear (usually under a second, up to 60 seconds). Only then is the request Filled.
4. **Remove Placeholder** from the message that appears after the first fill.
5. **Assign to an epic**: search for an epic and press Assign. The epic shows under Epics once Jira's search catches up (about 5 seconds).
6. **Activity** at the bottom of the team page names the real person for every change. Admins can export it as CSV from Settings.
7. **Connect a team** made outside the app: paste its page link. Atlassian's Add people picker doesn't list apps, so the app shows a request to paste into Atlassian's GraphQL explorer while signed in. After running it, press Check again. Teams whose type is verified (members from the organization's directory) are refused.

## Not built

Skills, approvals, velocity and tracks, synced (verified) teams, deleting teams, Marketplace listing, and anything beyond UI Kit defaults.
