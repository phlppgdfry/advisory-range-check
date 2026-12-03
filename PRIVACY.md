# Privacy policy: Advisory Range Check

Last updated: 3 December 2026

Advisory Range Check is a Forge app for Jira. It runs on Atlassian's Forge platform and has no servers of its own.

## What the app reads in Jira

With the `read:jira-work` scope, and always as the signed-in user (it can only see what that user can see):

- the issue you open the panel on: its project and its attachments that look like lockfiles (it reads only those
  you choose to scan);
- the app's own scan result stored on that issue.

## What the app writes in Jira

With the `write:jira-work` scope, and only when a user clicks a button or confirms a Rovo action:

- the scan result, as an issue property named `advisory-range-check` on the issue it was run from;
- remediation issues ("Create fix issues"), linked to that issue;
- a summary comment ("Post summary comment").

## What the app stores outside Jira

With the `storage:app` scope, Forge's key-value store holds a cache of **public advisory records** from OSV.dev
(advisory ID, summary, severity, affected ranges) for seven days. It contains no user, site or issue data.

## What leaves Atlassian

- **OSV.dev** (`api.osv.dev`, operated by Google): the ecosystem, name and version of each dependency being
  checked, for example `npm lodash 4.17.20`. Nothing else: no user, site, issue or repository names.
- **Repository hosts**, only when you ask the app to scan a public repository: requests for that repository's
  files go to `api.bitbucket.org`, `raw.githubusercontent.com` or `gitlab.com`. No credentials are sent; only public
  repositories can be scanned.

## Personal data

The app does not read user profiles, does not track usage and keeps no logs of its own beyond Forge's standard
function logs (errors), which Atlassian holds for the app owner. A remediation issue or comment is created as the
user who asked for it, under Jira's normal permissions.

## Contact

Open an issue at https://github.com/phlppgdfry/advisory-range-check/issues
