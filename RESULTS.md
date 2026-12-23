Verdict: Forge can't change Atlassian Teams as the signed-in user, because Forge doesn't offer the Teams scopes for user consent. It can as the app: the app can read members, create teams, and add and remove members on any team it belongs to (it adds itself when creating one). So the product is buildable on Forge with the app making the changes and enforcing its own permission checks.

# Teams feasibility results

Site: bitovi-training.atlassian.net (`74eb923a-a968-44b2-8b4c-5b69e7266b8c`), app "Teams feasibility" (development environment). Run on 2026-12-22 by Justin Meyer, an admin, who filled both the Admin and the Manager role. So no result here shows what an ordinary (non-admin) user can do. Candidate = Arthur Pankiewicz, Placeholder = Travis Draper.

| # | Question | Outcome | Evidence | Surprise |
| --- | --- | --- | --- | --- |
| 1 | Can Forge read a team's members? | **SCOPE_BLOCKED** as user; works as app | As user: `teamV2` returned `InsufficientOAuthGrants`, `failedGrants: [{scope: "view:team:teams"}]`, 403. As app: both members came back, `permissions: [CAN_VIEW_TEAM]` | The scope is in the manifest and approved at install, but the user grant lacks it |
| 2 | Can it create a team with a placeholder? | **SCOPE_BLOCKED** as user | `createTeam` as user: `InsufficientOAuthGrants`, missing `write:team:teams` | Same cause as test 1 |
| 3 | Can it add someone? | Not run | Blocked as user by the same missing grant (see test 9 for the app) | |
| 4 | Can it remove the placeholder? | Not run | Depends on test 3 | |
| 5 | Can an empty team be assigned to an epic? | **WORKS** with an app-made team (see C2 below) | Test 13 `c2-epic`: app-made team of Placeholder and the app, set on GROUPER-25 as the user, found by unquoted JQL | The team counts the app as a member |
| 6 | Can a team have no members? | Not run | Blocked as user | Atlassian's docs say a team needs at least one member when created |
| 7 | Is someone without rights refused? | Not run | Needs an Outsider account, and the user path is blocked anyway | |
| 8 | Can someone outside the team see its members? | Not run | Needs an Outsider account | |
| 9 | Can the app do this as itself? | **Yes, when the app is a member of the team** | Original run: `createTeam` as app with Placeholder only worked; `addMembers` on that team was `NotPermitted` (403), and the app had only `CAN_VIEW_TEAM`. Follow-up (`app-manages` part, 10:42 PM): (A) app created an invite-only team with members Placeholder **and the app's own account**, got `CAN_VIEW_TEAM, CAN_MANAGE_TEAM, CAN_DELETE_TEAM`, added Candidate (read showed it in 0.5s) and removed Candidate (read showed it in 0.7s), with nobody else's membership changing. (B) app created an OPEN team without itself; `addMembers` was `NotPermitted` and the app had only `CAN_VIEW_TEAM` | Team membership, not OPEN vs invite-only, decides what the app can do. Atlassian's "anyone can manage an open team" doesn't cover apps. Steps 2–3 (adding the app's account to a team someone else made) were answered by test 13: it works (see C1 below) |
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
- So: build the "Fill" button on `asApp()`. Every change will be credited to the app, so the app must check who may fill a role itself. For example, it can read the team's members as the app and allow only members, or keep its own role list. Teams made outside the app need the app's account added once. That works, but not from Atlassian's team page (see C1 below).

## Prototype checks C1 to C4 (test 13, 10:54–10:58 PM)

Run as Justin Meyer (Admin and Manager) against `ZZ-FEAS-manual-1`, the invite-only team made by hand for test 1. These are the checks the [prototype spec](specs/prototype-spec.md) asked for.

| # | Question | Answer | Evidence |
| --- | --- | --- | --- |
| C4 | Can the app read members of a team it isn't on? | **Yes** | `c4-read`: as app, `teamV2` on the hand-made invite-only team returned both members; the app had only `CAN_VIEW_TEAM` |
| C1 | After someone adds the app's account to a team they made, can the app add and remove members? | **Yes, but the person can't add the app from Atlassian's screens** | Atlassian's **Add people** picker on the team page doesn't list app accounts. Searching "Teams feasibility" only offered to invite an email address. Justin added the app's account (`712020:…`, display name "Teams feasibility") with the same `addMembers` mutation, sent as himself to `home.atlassian.com/gateway/api/graphql`: `success: true`. The app then had `CAN_VIEW_TEAM, CAN_MANAGE_TEAM, CAN_DELETE_TEAM`. `c1-existing`: it added Placeholder (seen in 0.5s) and removed Placeholder (seen in 0.5s). Later, the same mutation run by Justin in Atlassian's GraphQL explorer (developer.atlassian.com) also succeeded, adding the prototype's account |
| C2 | Can an app-made Placeholder-only team be an epic's Team, and does JQL find the epic? | **Yes** | `c2-epic`: app created `ZZ-FEAS-nstsi4m-13-c2` with Placeholder and the app's account. Justin set it on new epic GROUPER-25 as himself. The epic read back `{id, name, avatarUrl, isVisible, isVerified, title, isShared}` in 0.4s. `"Team[Team]" = 3e2190ea-…` (unquoted) found the epic in 4.5s |
| C3 | Does the app's account show in the Team picker and on the team page? | **Yes, as an ordinary member named after the app** | Team page: listed under Members as "Teams feasibility" (count 3). Jira Team picker: app-made teams appear normally, but the member count includes the app, so a Placeholder-only team shows "2 members". Searching the picker for `ZZ-FEAS-n` found nothing; `ZZ` or `nstsi4m` found the teams |

What this changes in the prototype:

- **Connect an existing team** works, but the person can't add the app from the team page. The prototype shows a ready-to-run mutation for Atlassian's GraphQL explorer instead.
- Once the app is on a team made by someone else, it can delete that team too (`CAN_DELETE_TEAM`). The app must never call `deleteTeam` on a connected team it didn't create.
- An "empty" team shows two members in Atlassian: Placeholder and the app. The demo script should say so.
- **Verified teams:** introspecting `TeamV2` (as Justin, through the same gateway) found `isVerified` and `type { name verified default }`, where `default` is one of `ADMIN`, `VERIFIED` or `USER_MANAGED`. No field names a sync source. Both test teams were `isVerified: false` and `USER_MANAGED`.

## Prototype live checks (11:19–11:26 PM)

The prototype in [prototype/](prototype/) was registered as "Workforce management" (app `33d2104c-…`, same developer space as this app), deployed to development and installed on bitovi-training. Justin approved its consent screen, which again listed only the Jira and account scopes. Run as Justin Meyer, **an admin**.

| Check | Result |
| --- | --- |
| Settings (admin page) | Saved Travis Draper as the default Placeholder and bitovi-training as the only allowed site |
| Create an empty team | `ZZ-WFM demo team` (`3c3ae7dc-1926-494a-bfea-a38514bcf845`) created as the app with Placeholder and the app, then Justin added. Logged twice |
| Fill a role | "Backend engineer" filled with Arthur Pankiewicz. Marked Filled after a read showed him (one call, about 3.5 s in total). The app then offered to remove Placeholder |
| Remove Placeholder | Removed and confirmed by a read |
| Assign the team to an epic | GROUPER-25's Team set as Justin, then found by `"Team[Team]" = <id>` |
| Connect an existing team | `ZZ-FEAS-manual-1`: the app first showed the add-the-app instructions. After the mutation ran in the GraphQL explorer, Connect succeeded |
| Activity log and CSV | Every change above is on the team page and in the CSV export with Justin's name, the person changed, the result and Atlassian's trace ID |
| A non-member is refused | **Not run live.** It needs a second, non-admin account, which isn't available to this session. Unit tests cover the refusals (member, non-member, admin; app account can't be removed) |

Found while testing:

- UI Kit text fields with a controlled `value` dropped keystrokes, so the prototype's fields are uncontrolled now.
- The Teams API works with Justin's own token: `addMembers` run as him in the GraphQL explorer succeeded. So Forge's consent screen is the only thing stopping the app from acting as the user (this answers the old "GraphQL explorer" next check).

## Next checks

- **Prototype as an ordinary user:** sign in as a non-admin who isn't on `ZZ-WFM demo team`, and check that the screen is read-only and that Fill, Remove and Assign are refused.
- **Test 8 via Teamwork Graph:** the user grant does include Teamwork Graph team and user reads, so members may be readable as the user through `atlassianTeamMembers`.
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
- `ZZ-FEAS-manual-1` (`3e372290-623b-4251-ae6e-3475614c3546`), made by hand for test 1. Since C1, both apps' accounts are members, and the prototype has it connected. Disconnect it in the prototype's Settings, then delete it by hand.
- `ZZ-FEAS-nstsi4m-13-c2` (`3e2190ea-3739-443e-9556-e8b48e25e309`), created by the app with itself as a member for C2, and epic GROUPER-25. Clean up clears the epic's Team field and deletes the team.
- `ZZ-WFM demo team` (`3c3ae7dc-1926-494a-bfea-a38514bcf845`), made by the prototype for the demo, with Justin and Arthur Pankiewicz. It is GROUPER-25's Team now. Left for the demo. The prototype never deletes teams, so delete it by hand afterwards.
