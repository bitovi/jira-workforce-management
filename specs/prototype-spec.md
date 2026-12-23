# Workforce management prototype: spec

Dec 22, 2026 · based on [RESULTS.md](../RESULTS.md)

## Goal

Build a small Forge app for Jira that lets people request roles on a team, fill them, and plan "empty" teams against epics. It should be good enough to demo to a customer and to learn from, not to sell.

The feasibility test settled how the app can change Atlassian Teams:

- **The app can't act on Teams as the signed-in user.** Forge doesn't offer the Teams scopes for user consent, so every `asUser()` Teams call fails with `InsufficientOAuthGrants`.
- **The app can act as itself on any team it belongs to.** With its own account as a member, `asApp()` can add and remove members and delete the team. On teams it isn't on, it can only view them, even OPEN ones.

So the app makes every Teams change itself, puts its own account on every team it manages, and decides itself who may do what.

**Out of scope:** skills, approvals, velocity and tracks, Workday or synced teams, changes to jira-timeline-report, Marketplace listing and billing, and polish beyond Atlassian's UI Kit defaults.

## What to confirm before or while building

These were not tested. Each one changes part of this spec, so run them first, as small additions to the feasibility app.

| # | Question | If the answer is no |
| --- | --- | --- |
| C1 | After someone adds the app's account to a team they made, can the app add and remove members? (feasibility test 9, steps 2–3) | The app can only manage teams it created. Drop "Connect an existing team" |
| C2 | Can an app-made, Placeholder-only team be set as an epic's Team, and does JQL find the epic? (test 5) | Planning empty teams against epics doesn't work. Stop and rethink that feature |
| C3 | Does the app's account appear in the Team picker and on the team's page, and is that acceptable to show? | Note it in the demo script. No code change |
| C4 | Can the app read members of a team it isn't on? (test 1 said yes, as `CAN_VIEW_TEAM`) | Show only teams the app belongs to |

## Users and permissions

The app records who did what in its own log, because Atlassian credits every change to the app.

| Person | Can |
| --- | --- |
| **Team member** (someone on the Atlassian team, per a read as the app) | Open requests on the team, fill or cancel them, see the team |
| **Requester** (whoever opened a request) | Edit or cancel their own request |
| **App admin** (Jira admin, via `jira:adminPage`) | Everything, plus disconnect teams and change settings |
| **Anyone else** | See connected teams and open requests, read-only |

Check every action in the backend, not just on the screen. The resolver reads the team's members as the app, and refuses the action if the caller isn't allowed.

## Features

### 1. Create an empty team

1. A person enters a team name and picks a Placeholder account. The default comes from app settings.
2. The app calls `createTeam` as the app, with `members: [Placeholder, app account]` and `membershipSettings: MEMBER_INVITE`.
3. The app adds the creator as a member too, so they count as a team member under the permission rules.
4. The app saves the team as **connected** and shows it in the team list.

### 2. Connect an existing team (needs C1)

1. A person picks an Atlassian team.
2. If the app isn't a member, the app shows how to add it: "Open the team page and add *Workforce management* as a member." Include a link to the team's page.
3. When a read shows the app's account on the team, the app saves the team as connected.

Refuse synced and verified teams, and say why: "This team's members come from <source>, so they can't be changed here."

### 3. Request a role

A request is: team, role title, notes, requested by, created at and status. Status is one of `Open`, `Filled` or `Cancelled`.

Only team members and app admins can open a request.

### 4. Fill a role

1. On an open request, a team member picks the person who fills it and presses **Fill**.
2. The app calls `addMembers` as the app. It sends the mutation once, and retries only after a 429.
3. The app reads the team back, polling for up to 60 seconds, until the person shows as a full member.
4. Then it marks the request `Filled`, and records who filled it, with whom, and when.
5. If this was the team's first real member, the app offers to remove Placeholder.

If the add fails, the request stays `Open` and the screen shows the error as Atlassian gave it.

### 5. Remove someone

A team member or app admin can remove a member, except the app's own account. Use `removeMembers` as the app, then read back to confirm. Removing Placeholder is a normal removal.

### 6. Assign a team to an epic (needs C2)

From the team page, pick an epic and set its Team field. Use `PUT /rest/api/3/issue/{key}` as the **user**, so Jira's own edit permission applies. Find the Team field by its type, and accept both `com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team` and `com.atlassian.teams:rm-teams-custom-field-team`.

Show each connected team's epics with JQL: `"Team[Team]" = <raw team id>`.

### 7. Activity log

Every change through the app gets a log entry: what changed, on which team, by whom, when, and the Atlassian response. People can see the log on the team page. App admins can export it as CSV.

## Screens

| Screen | Module | Shows |
| --- | --- | --- |
| Teams | `jira:globalPage` | Connected teams, each with open-request count, members and epics. Buttons: **Create empty team**, **Connect a team** |
| Team | Same page, team view | Members, open and filled requests, epics, activity log |
| Settings | `jira:adminPage` | Default Placeholder account, allowed sites, disconnect a team |

UI Kit only. No Custom UI.

## Data

Use `@forge/kvs`, or Forge SQL if lists grow beyond a few hundred rows per site.

| Record | Fields |
| --- | --- |
| Connected team | team ID, name, connected by, connected at, created by the app (yes/no) |
| Request | ID, team ID, role title, notes, status, requested by, filled by, filled with, timestamps |
| Log entry | ID, team ID, action, actor account ID, target account ID, result, trace ID, timestamp |
| Settings | placeholder account ID |

Store raw IDs. Convert to ARIs only in the API layer.

## Manifest

```yaml
permissions:
  scopes:
    - read:jira-work
    - write:jira-work
    - read:jira-user
    - storage:app
    - read:account
    - view:team:teams
    - view:membership:teams
    - write:team:teams
    - write:membership:teams
```

The four Teams scopes are used only through `asApp()`. Don't call Teams as the user.

## Code to reuse from the feasibility app

| From | For |
| --- | --- |
| `src/backend/teamsApi.ts` | Every Teams call and its queries |
| `src/backend/classify.ts` | Turning responses into outcomes ("HTTP 200 is not success") |
| `src/backend/transport.ts` | Timeouts, no resend after a timeout, retry only after a 429 |
| `src/backend/ids.ts` | ID ↔ ARI |
| `src/backend/jira.ts` | Finding the Team field, setting it, JQL |
| `scripts/forge.sh` | Keeping the app ID out of the manifest |

Don't reuse the test runner, guards or the `ZZ-FEAS-` naming. Those were for the throwaway app.

## Tests

Unit tests against mocked responses:

- Permission checks: a member can fill a request, a non-member is refused, and an app admin can do anything
- Fill only marks a request `Filled` after a read shows the person as a member
- A failed add leaves the request `Open` and logs the error
- The app's own account can't be removed through the app
- Synced and verified teams are refused when connecting

Live checks on bitovi-training, as an ordinary user (not an admin):

- Create an empty team, fill a role, remove Placeholder, and assign the team to an epic
- A non-member is refused, both on the screen and when calling the resolver directly
- Run Clean up, or delete the demo teams by hand

## Done when

- C1 to C4 have answers recorded in RESULTS.md, and this spec is updated to match
- An ordinary user can create an empty team, fill a role and see the team on an epic, on bitovi-training
- A non-member can't change anything
- Every change appears in the activity log with the real person's name
- Unit tests, type check, lint and `forge lint` pass

## Risks

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Atlassian blocks apps from changing membership later | Fill stops working | Keep the link-out fallback: open the team page, then detect the change on the next read |
| Customers dislike a bot account on their teams | Adoption | Explain it during connect, and let admins disconnect a team and remove the app from it |
| The Teams GraphQL API is beta and needs `@optIn` | Queries break | Keep every query in `teamsApi.ts`, and watch for `BAD_QUERY` outcomes |
| Atlassian credits every change to the app | Atlassian's own records don't show who did what | The activity log names the real person |
