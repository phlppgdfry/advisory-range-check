# Advisory Range Check

**Finds the dependency versions a GitHub security advisory shows as safe while they are still vulnerable, and turns them into Jira work.**
A Forge app for Jira with a Rovo agent. Built for Codegeist 2026 (Apps for Software Teams · Best Agents).

## The problem

A GitHub security advisory stores its affected versions twice:

| | Read by | Example: GHSA-2gr4-ppc7-7mhx (CodeIgniter 4, critical) |
|---|---|---|
| **Machine range** (OSV `ranges`) | Dependabot, OSV.dev, scanners | `< 4.7.3`, so 4.7.2 is **affected** |
| **"Affected versions" text** on the advisory page | people triaging, and GitHub's REST API `affects=` filter | `< 4.7.2`, so 4.7.2 looks **safe** |

When the two disagree, a developer who checks the advisory page (or a tool that asks the REST API) closes the
ticket while the release still lacks the fix. A census of the whole GitHub Advisory Database found **278** such
records covering **1,892** releases shown as safe; for **59** an automated line-level check of the fix at each
release tag confirms the release really lacks it (4 critical, 20 high). Paper: [doi:10.5281/zenodo.24747190](https://doi.org/10.5281/zenodo.24747190) ·
open data on [Kaggle](https://www.kaggle.com/datasets/phlppgdfry/ghsa-displayed-vs-machine-version-ranges).
GitHub's curators have merged the first corrections, but new drift appears whenever an advisory is edited.

**Who is exposed.** On 3 December 2026, [deps.dev](https://deps.dev) counted **1,669 published packages (771 directly)**
whose dependency graph resolves to a release where git history shows the advisory page is wrong, and 5,348
(1,776 directly) that resolve to a release in drift. These are npm, PyPI, Go, crates.io, NuGet and RubyGems
only; deps.dev does not cover Packagist. Reproduce with `python3 scripts/impact-dependents.py`. Drift sits in
older pinned versions: a scan of the main branches of 39 popular projects (Grafana, n8n, React, Mastodon and
others; 54,250 pinned dependencies, 1,147 vulnerable) found no drift, because they track the newest releases. Teams on
LTS lines, pinned lockfiles and long-lived services are the ones who need this.

## What the app does

- **Detects drift live, for any package.** Every scan asks OSV.dev for the advisories that affect each pinned
  version, then evaluates the advisory page's own "Affected versions" text against that version with an
  ecosystem-aware version comparator (npm, PyPI, Packagist, Go, RubyGems, NuGet, crates.io). A finding where the
  machine range says *affected* and the page says *not affected* is **drift**. The census adds the verdict from git
  history where it exists (`Drift · confirmed in code`).
- **Scans what teams actually have:** lockfiles attached to an issue, a public **Bitbucket Cloud**, GitHub or
  GitLab repository (optionally a branch/folder), or pasted text. 14 formats: package-lock.json, yarn.lock (v1 and
  Berry), pnpm-lock.yaml, requirements.txt, Pipfile.lock, poetry.lock, uv.lock, pdm.lock, composer.lock,
  Cargo.lock, Gemfile.lock, go.mod, packages.lock.json, or one `ecosystem package version` per line.
- **Turns findings into work.** "Create fix issues" files one linked remediation issue per vulnerable dependency
  (drift first, then high and critical) with an ADF table of the advisories, a warning panel for drift, the
  upgrade target and labels. It remembers what it filed, so running it again never duplicates. "Post summary
  comment" writes the scan as a comment for the team.
- **Rovo agent "Advisory Range Check"** with four actions: check one version, scan dependencies (repo URL, pasted
  lockfile or the current issue's attachments), create fix issues (a CREATE action, so Rovo asks the user to
  confirm), and explain the census. Ask *"Is codeigniter4/framework 4.7.2 on Packagist safe?"*.
- **Global page** in Jira's Apps menu: what drift is, the census in charts, a one-version check and a repository
  scan that needs no issue.

## Built to stay inside Forge's limits

- A Forge call may make 100 outbound requests and a UI call may run 25 s. Advisory details are fetched in the
  cheapest order (one `/v1/query` per dependency with few advisories, `/v1/vulns/{id}` in parallel for large
  ones, GitHub IDs first and their aliases skipped) under a request budget and a hard deadline.
- Details are cached in Forge KVS for 7 days under `id + modified`, read and written in 25-key batches. A large
  repository is therefore scanned in **rounds**: the panel continues automatically and shows progress
  ("217 of 985 advisories inspected, round 1"). Atlassian's own `atlaskit-mk-2` monorepo (3,925 pinned
  dependencies, 981 advisories) completes in about two minutes.
- Results are stored on the issue as a compact issue property (under Jira's 32 KB limit), so the last scan is
  there for everyone who opens the issue, and the fix-issue step works from it.
- Fix issues are created four at a time, so ten issues plus their links stay well under 25 s.

## Try it

Install link: see the Devpost submission. Then open any Jira issue → **Advisory Range Check** →
*Repository* → **Try the demo repository** (this repo's [`demo/`](demo) folder: four lockfiles with five
drift findings, four confirmed in code) → **Create fix issues**. Or open Rovo, pick the agent and use a
conversation starter.

## Develop

```bash
npm install
npm test                     # 29 unit tests (node:test), no network
forge lint
forge deploy -e development
forge install --site <site>.atlassian.net --product jira -e development
npm run data                 # rebuild src/data/gaps.json from the census CSV
```

## Layout

| File | What it does |
|---|---|
| `manifest.yml` | Rovo agent + 4 actions, Jira issue panel, Jira global page; scopes `read:jira-work`, `write:jira-work`, `storage:app` |
| `src/version.js` | Version parsing and range evaluation per ecosystem (pre-releases, PEP 440 post-releases, Go `v` prefixes) |
| `src/scan.js` | OSV lookup, detail fetching under budget and deadline, drift classification, upgrade plan |
| `src/lockfile.js` | The lockfile parsers and format detection |
| `src/repo.js` | Bitbucket/GitHub/GitLab URL parsing and lockfile discovery |
| `src/census.js` | Bundled census data and its explanation |
| `src/check.js` | Orchestration, compact issue-property format, ADF for fix issues and comments (no Forge imports, fully tested) |
| `src/forge.js` | The thin Forge layer: Jira REST, KVS cache, issue properties, issue creation |
| `src/panel.js`, `src/rovo-agent.js` | Resolver and action handlers |
| `src/frontend/` | UI Kit: issue panel, global page, shared results view |

Privacy: [PRIVACY.md](PRIVACY.md) · Terms: [TERMS.md](TERMS.md) · License: [LICENSE](LICENSE)
