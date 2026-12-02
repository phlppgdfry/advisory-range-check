# Privacy policy: Advisory Range Check

Last updated: 2 December 2026

Advisory Range Check is a Forge app for Jira. It is built to need as little data as possible.

**What the app stores:** nothing. It has no storage module and keeps no logs of its own beyond Forge's standard
function logs (errors), which Atlassian holds for the app owner.

**What the app processes:**
- *Issue panel:* the lockfile text you paste is sent to the app's Forge function, checked against data bundled with
  the app, and discarded. It never leaves Atlassian's Forge platform.
- *Rovo agent:* when you ask about a package version, the ecosystem, package name and version (for example
  `npm music-metadata 11.12.3`) are sent to the public GitHub REST API (`api.github.com/advisories`) to look up
  advisories. No user, site or issue data is sent.

**Personal data:** the app does not request Jira or Confluence API scopes and does not read user profiles, issues
or pages.

**Contact:** open an issue at https://github.com/phlppgdfry/advisory-range-check/issues
