# Teams feasibility (throwaway Forge app)

> The prototype built on these results is in [prototype/](./prototype/README.md): a separate Forge app, "Workforce management". Its spec is [specs/prototype-spec.md](./specs/prototype-spec.md).

Can a Forge app create Atlassian Teams and change their members? This app answers that with twelve live tests, run by hand from one Jira global page. The spec is `teams-feasibility-spec.md` (Dec 22, 2026). Results go in [RESULTS.md](./RESULTS.md).

**Test site:** `bitovi-training.atlassian.net`, cloud ID `74eb923a-a968-44b2-8b4c-5b69e7266b8c`. Before any live test, confirm the spec's requirement for this site: its organization has no real teams or customer data.

## Layout

| Path | Does |
| --- | --- |
| `manifest.yml` | The manifest Forge deploys. Always a copy of one file in `manifests/` |
| `manifests/standard.yml` | Tests 1 to 9, 11 and 12 |
| `manifests/impersonation.yml` | Test 10 only: scopes as a map, with `allowImpersonation` |
| `src/backend/teamsApi.ts` | One function per Teams GraphQL call; takes the caller (user, app, background user) |
| `src/backend/ids.ts` | Raw IDs ↔ ARIs |
| `src/backend/classify.ts` | Response → `WORKS`, `SCOPE_BLOCKED`, `AUTH_BLOCKED`, `PERMISSION_DENIED`, `BAD_QUERY` or `INCONCLUSIVE` |
| `src/backend/guards.ts` | Safety rules 1 to 3 |
| `src/backend/transport.ts` | Sends and records each call: 10 s timeout, no resend except after a 429 (rule 4) |
| `src/backend/runner.ts` | Runs a test in phases (see below) |
| `src/backend/tests/` | One file per live test |
| `src/backend/results.ts` | Results in `@forge/kvs`; JSON and Markdown export with account IDs replaced by names |
| `src/backend/cleanup.ts` | Clean up |
| `src/backend/backgroundFill.ts` | Test 10 trigger |
| `src/frontend/index.tsx` | The UI Kit page |

**Why tests run in phases.** A Forge resolver call must finish in about 25 seconds, and the spec polls for up to 60 seconds after each change. So the page calls the backend repeatedly. Each call runs one phase (a mutation, or one poll read), and the run's state is kept in KVS between calls. Only the first and last read of each poll are stored, to stay under the KVS value size limit.

**Additions to the spec's result record:** `part` (some tests have parts run by different people, such as test 7's `prepare` by Manager and `attempt` by Outsider), `steps` (an outcome per checked step; `info` steps are recorded but don't decide the outcome), and `passed` (the test's own pass rule, or `null` for tests that only record).

## Setup

Needs Node 22.23.4 or later (`nvm use`), because the Forge CLI refuses older Node 22 versions.

```sh
npm install
cp .env.example .env    # fill in FORGE_EMAIL and FORGE_API_TOKEN; never commit .env
```

Register the app once. Its ID goes into `.env`, and `manifest.yml` keeps the `${APP_ID}` placeholder. Your Atlassian login sees two Developer Spaces, both named "Bitovi". Pick the one that owns Bitovi's other Forge apps (see developer.atlassian.com/console):

```sh
npm run forge -- developer-spaces list
npm run forge -- register "Teams feasibility" -s <developer space id>
```

## Checks

```sh
npm run typecheck && npm run lint && npm test
npm run forge:lint      # needs the registered app
```

## Deploy to bitovi-training

Ask before installing on any site or approving scopes.

```sh
npm run forge -- variables set ALLOWED_CLOUD_IDS 74eb923a-a968-44b2-8b4c-5b69e7266b8c
npm run deploy
npm run forge -- install --site bitovi-training.atlassian.net --product jira   # an org admin approves the scopes
```

The app refuses every write on a site that isn't in `ALLOWED_CLOUD_IDS`, and it shows a warning on the page. For test 12, add the second site's cloud ID (comma-separated), share the app with a distribution link, and install it there.

If a scope blocks deploy or install, save the exact error in `RESULTS.md` as a finding, remove that scope from both files in `manifests/`, run `npm run manifest:standard`, and continue.

## Sign-in order

The app acts as whoever is signed in, and records which account ran each test. Fill in **Setup** first: the five accounts, the Jira space key (company-managed, with an Epic work type and the Team field on its screens), and the ID of a team made by hand with Manager and Candidate (test 1). Manager and Outsider must not be org admins.

1. **Admin**: test 1, test 2.
2. **Manager**: tests 1, 2, 3, 4, 5, 6, test 7 `prepare`, test 8 `change`, test 9, test 11.
3. **Outsider**: test 7 `attempt`, then test 8 `outsider` right after Manager's `change`.
4. **Admin**: test 8 `admin`.
5. **Test 10, in a separate deploy:** `npm run manifest:impersonation`, deploy, and have Admin approve the scopes again. As Manager, run `arm`, then move the armed work item to Done in Jira. The trigger records its result under `background`. Then run `npm run manifest:standard` and redeploy. `@forge/manifest` 13.11.0 accepts the scope map but labels it "not yet supported". If deploy or install refuses it, that error is the finding.
6. **Test 12:** on the second site, as its admin, press **Run tests 1 to 5 here**.
7. **Test 13** (the prototype spec's checks C1, C2 and C4), as Admin or Manager: run `c4-read` first. Then add the app's account to the hand-made team from test 1 and run `c1-existing`. Atlassian's Add people picker doesn't list apps, so use the `addMembers` mutation in the GraphQL explorer. `c2-epic` can run at any time.

If a test fails, run the same query as the same user in the [GraphQL explorer](https://developer.atlassian.com/platform/teams/graphql/). The queries are in `src/backend/teamsApi.ts`.

## Export and clean up

- **Export results as JSON / Markdown** shows the export, ready to copy. Account IDs become Admin, Manager, Outsider, Candidate, Placeholder, App or "Unknown account N". People's names next to an account ID become the same label, and email addresses are removed.
- **Clean up** clears the Team field on the test epics, then deletes every saved team. Teams created as the app are deleted as the app; the rest are deleted as the signed-in user. If removing the creator cost Manager control of a team (test 2), run Clean up as Admin. The report lists anything left behind, including any create that timed out. Check those by hand: the app never resends after a timeout.

Done when no `ZZ-FEAS-` teams remain on the site.
