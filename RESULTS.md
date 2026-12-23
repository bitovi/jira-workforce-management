Verdict: Forge can't change Atlassian Teams as the signed-in user, because Forge doesn't offer the Teams scopes for user consent. It can as the app: the app can read members, create teams, and add and remove members on any team it belongs to (it adds itself when creating one). So the product is buildable on Forge with the app making the changes and enforcing its own permission checks.

# Teams feasibility results

Site: bitovi-training.atlassian.net (`74eb923a-a968-44b2-8b4c-5b69e7266b8c`), app "Teams feasibility" (development environment). Run on 2026-12-22 by Justin Meyer, an admin, who filled both the Admin and the Manager role. So no result here shows what an ordinary (non-admin) user can do. Candidate = Arthur Pankiewicz, Placeholder = Travis Draper.

| # | Question | Outcome | Evidence | Surprise |
| --- | --- | --- | --- | --- |
| 1 | Can Forge read a team's members? | **SCOPE_BLOCKED** as user; works as app | As user: `teamV2` returned `InsufficientOAuthGrants`, `failedGrants: [{scope: "view:team:teams"}]`, 403. As app: both members came back, `permissions: [CAN_VIEW_TEAM]` | The scope is in the manifest and approved at install, but the user grant lacks it |
| 2 | Can it create a team with a placeholder? | **SCOPE_BLOCKED** as user | `createTeam` as user: `InsufficientOAuthGrants`, missing `write:team:teams` | Same cause as test 1 |
| 3 | Can it add someone? | Not run | Blocked as user by the same missing grant (see test 9 for the app) | |
| 4 | Can it remove the placeholder? | Not run | Depends on test 3 | |
| 5 | Can an empty team be assigned to an epic? | Not run yet | Doesn't need the Teams scopes for the Jira part, but needs a Placeholder-only team, which only the app can make | |
| 6 | Can a team have no members? | Not run | Blocked as user | Atlassian's docs say a team needs at least one member when created |
| 7 | Is someone without rights refused? | Not run | Needs an Outsider account, and the user path is blocked anyway | |
| 8 | Can someone outside the team see its members? | Not run | Needs an Outsider account | |
| 9 | Can the app do this as itself? | **Yes, when the app is a member of the team** | Original run: `createTeam` as app with Placeholder only worked; `addMembers` on that team was `NotPermitted` (403), and the app had only `CAN_VIEW_TEAM`. Follow-up (`app-manages` part, 10:42 PM): (A) app created an invite-only team with members Placeholder **and the app's own account**, got `CAN_VIEW_TEAM, CAN_MANAGE_TEAM, CAN_DELETE_TEAM`, added Candidate (read showed it in 0.5s) and removed Candidate (read showed it in 0.7s), with nobody else's membership changing. (B) app created an OPEN team without itself; `addMembers` was `NotPermitted` and the app had only `CAN_VIEW_TEAM` | Team membership, not OPEN vs invite-only, decides what the app can do. Atlassian's "anyone can manage an open team" doesn't cover apps. Steps 2–3 (adding the app's account to a team someone else made) are still untested |
| 10 | Can a status change fill a role in the background? | Not run | Needs the impersonation deploy; and the user grant has no Teams scopes to impersonate with | |
| 11 | Join dates, IDs on rename? | Not run | | |
| 12 | Another organization? | Not run | Needs a second site | |

## The finding that decides the product

The consent screen (Allow access) for this app lists only:

- Jira: view `jira-user`, `jira-work`; update `jira-work`
- User: view `account`
- Teamwork: view Team, User (Teamwork Graph)

**None of the four Teams scopes are on it.** The manifest declares them, `forge deploy` accepted them, and the install approved them for the app. But the user grant (also seen at id.atlassian.com → Connected apps) never includes them. Every `asUser()` Teams call fails with `InsufficientOAuthGrants`. Removing the grant and allowing access again gave the same list, and rerunning test 1 right after the new approval (10:38 PM) was still `SCOPE_BLOCKED`.

Using the spec's decision table:

- 1 fails as user, so the "Fill" button acting as the current user can't be built on Forge today.
- `asApp()` can read members, create teams, and add and remove members, **as long as the app's account is a member of the team**. It can add itself when it creates a team. On OPEN teams it isn't on, it is refused like anywhere else.
- So: build the "Fill" button on `asApp()`. Every change will be credited to the app, so the app must check who may fill a role itself. For example, it can read the team's members as the app and allow only members, or keep its own role list. Teams made outside the app need the app's account added once (untested).

## Next checks

- **Test 9 steps 2–3:** add the app's account to a team someone else made, then have the app add someone. This decides whether existing teams can be brought under the app.
- **Test 5:** assign an app-made Placeholder-only team to a GROUPER epic and find it with JQL.
- **Test 8 via Teamwork Graph:** the user grant does include Teamwork Graph team and user reads, so members may be readable as the user through `atlassianTeamMembers`.
- **GraphQL explorer:** run the same `teamV2` query as the same user, to confirm the API works with a normal user token. If so, Forge's consent is the only blocker.
- Ask Atlassian (developer community or support) whether the Teams scopes will be offered for user consent.

## Spec differences found

- The Team field on this site has `schema.custom` `com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team`, not `com.atlassian.teams:rm-teams-custom-field-team`. The app now accepts both.
- Atlassian's "Create team" form defaults to the admin-managed "Official team" type on this site.

## Other findings

- `@forge/manifest` 13.11.0 accepts both manifests. The scope map with `allowImpersonation` is labeled "not yet supported" in its schema.
- Forge CLI 16.2.0 refuses Node versions before 22.23.4.
- bitovi-training's organization already has real teams (e.g. A-team, ADJI-Team), which the spec's site rule says shouldn't be there.

## Left behind (to clean up)

- `ZZ-FEAS-mqdje8z-9-app` (`3820abe0-47a8-4dc7-8ec8-0f160562f64a`) and `ZZ-FEAS-ncy47em-9-open`, created by the app without itself as a member. The app can't delete them, so an org admin must delete them by hand.
- `ZZ-FEAS-ncy47em-9-withApp`, created by the app with itself as a member. The app holds `CAN_DELETE_TEAM` on it, so Clean up should delete it.
- `ZZ-FEAS-manual-1` (`3e372290-623b-4251-ae6e-3475614c3546`), made by hand for test 1. Delete it by hand.
