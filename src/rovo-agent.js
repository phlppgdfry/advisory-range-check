// Forge function handlers for the Rovo agent's actions.
// Rovo passes the action inputs (declared in manifest.yml) in `payload`; the returned string is what the agent reads.
import { fetch } from "@forge/api";
import { checkPackage, censusSummary } from "./check.js";

/**
 * Action "check-package-version".
 * An optional GitHub token can be stored as an encrypted Forge variable (GITHUB_TOKEN) to raise the
 * GitHub API rate limit; without it, unauthenticated requests are used.
 */
export async function checkPackageVersion(payload) {
  return checkPackage(
    { ecosystem: payload.ecosystem, package: payload.package, version: payload.version },
    { fetchFn: fetch, token: process.env.GITHUB_TOKEN },
  );
}

/** Action "explain-census": what the bundled data is and how it was made. */
export async function explainCensus() {
  return censusSummary();
}
