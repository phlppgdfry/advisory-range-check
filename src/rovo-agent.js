// Forge function handlers for the Rovo agent's actions.
// Rovo passes the action inputs (declared in manifest.yml) in `payload`, plus `payload.context` with the Jira
// issue the user is looking at. The returned string is what the agent reads and relays.
import { censusSummary, formatCheck, formatScan } from "./check.js";
import { checkVersion, createFixIssues, runScan } from "./forge.js";

const issueKeyOf = (payload) => {
  const k = payload?.issueKey || payload?.context?.jira?.issueKey;
  return typeof k === "string" && /^[A-Z][A-Z0-9_]+-\d+$/.test(k) ? k : null;
};

/** Action "check-package-version": one version, live drift detection plus census evidence. */
export async function checkPackageVersion(payload) {
  const input = { ecosystem: payload.ecosystem, package: payload.package, version: payload.version };
  return formatCheck(input, await checkVersion(input));
}

/** Action "scan-dependencies": a repository URL, pasted lockfile text, or the lockfiles attached to the issue. */
export async function scanDependencies(payload) {
  const issueKey = issueKeyOf(payload);
  const url = String(payload.repositoryUrl || "").trim();
  const text = String(payload.lockfileText || "").trim();
  let source;
  if (url) source = { mode: "repo", url };
  else if (text) source = { mode: "paste", text };
  else if (issueKey) source = { mode: "attachments", ids: [] };
  else return "Give me a repository URL (Bitbucket, GitHub or GitLab), paste a lockfile, or ask from a Jira issue that has a lockfile attached.";
  const result = await runScan({ issueKey, source, timeLimitMs: 55_000 });
  if (result.error) return result.error;
  const saved = issueKey ? `\n\nThe result is saved on ${issueKey} (Advisory Range Check panel). I can create remediation issues for it.` : "";
  return formatScan(result, result.origin) + saved;
}

/** Action "create-fix-issues": one linked remediation issue per vulnerable dependency from the last scan. */
export async function createFixes(payload) {
  const issueKey = issueKeyOf(payload);
  if (!issueKey) return "Open the Jira issue that holds the scan, or give me its key.";
  const sev = ["critical", "high", "moderate", "low"].includes(String(payload.minSeverity).toLowerCase()) ? String(payload.minSeverity).toLowerCase() : "high";
  const r = await createFixIssues({ issueKey, minSeverity: sev });
  if (r.error) return r.error;
  if (!r.created.length) return r.skipped.length ? `Nothing new: remediation issues already exist (${r.skipped.join(", ")}).` : `No dependency on ${issueKey} met the threshold (${sev} or drift).`;
  return [`Created ${r.created.length} remediation issue(s), linked to ${issueKey}:`, ...r.created.map((c) => `- ${c.key}: ${c.summary}${c.drift ? " (drift)" : ""}`), ...(r.skipped.length ? [`Already existed: ${r.skipped.join(", ")}.`] : [])].join("\n");
}

/** Action "explain-census": what the data is and how drift is detected. */
export async function explainCensus() {
  return censusSummary();
}
