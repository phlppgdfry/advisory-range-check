# Advisory Range Check (Codegeist 2026)

A Rovo agent for Jira that checks whether a dependency version is **shown as safe** on a GitHub security
advisory while the advisory's **machine range** (what Dependabot reads) says it is vulnerable.

It answers two questions for `package@version`:

1. **Census**: is this version in a range that the advisory page wrongly shows as unaffected? Bundled data
   from the open census of the GitHub Advisory Database (278 disagreements, 59 confirmed in the code):
   Kaggle `phlppgdfry/ghsa-displayed-vs-machine-version-ranges`.
2. **Live**: which reviewed GitHub advisories affect this version right now (GitHub REST API).

## Run

```bash
npm install
npm test                 # unit tests (node:test), no network
npm run data             # rebuild src/data/gaps.json from the census CSV
forge deploy -e development
forge install --site <site>.atlassian.net --product jira -e development
```

Optional: `forge variables set --encrypt GITHUB_TOKEN <token>` raises the GitHub API rate limit.

## Layout

- `manifest.yml`: Rovo agent `advisory-range-agent` (actions `check-package-version`, `explain-census`) and Jira issue panel
  `advisory-range-panel`; egress to api.github.com only.
- `src/frontend/index.jsx` + `src/panel.js`: issue panel. Paste package-lock.json, requirements.txt, composer.lock, Cargo.lock
  or a plain list; every pinned version is checked against the census (no network calls, so big lockfiles are fine).
- `src/lockfile.js`: lockfile parsers.
- `src/check.js`: all logic, no Forge imports (testable).
- `src/rovo-agent.js`: Forge handlers.
- `src/data/gaps.json`: bundled census data.
