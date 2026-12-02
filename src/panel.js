// Resolver for the Jira issue panel and the overview page. The UI calls these definitions with invoke().
import Resolver from "@forge/resolver";
import { censusStats } from "./census.js";
import { checkVersion, createFixIssues, loadResult, lockfileAttachments, postComment, runScan } from "./forge.js";
import { expandResult } from "./check.js";

const resolver = new Resolver();

// The issue key comes from Jira's context, never from the browser, so a user cannot point the app at another issue.
const issueKeyOf = (context) => context?.extension?.issue?.key || null;

resolver.define("init", async ({ context }) => {
  const issueKey = issueKeyOf(context);
  if (!issueKey) return { issueKey: null, attachments: [], last: null, stats: censusStats() };
  const [{ attachments }, last] = await Promise.all([lockfileAttachments(issueKey), loadResult(issueKey).catch(() => null)]);
  return { issueKey, attachments, last: expandResult(last), stats: censusStats() };
});

resolver.define("scan", async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  const mode = ["paste", "attachments", "repo"].includes(payload.mode) ? payload.mode : "paste";
  if (mode === "attachments" && !issueKey) return { error: "Attachments can only be scanned from an issue." };
  return runScan({
    issueKey,
    accountId: context?.accountId,
    source: { mode, text: payload.text, kind: payload.kind, ids: payload.ids, url: payload.url },
  });
});

resolver.define("check", async ({ payload }) => checkVersion(payload));

resolver.define("createFixes", async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  if (!issueKey) return { error: "Open an issue to create remediation issues." };
  return createFixIssues({ issueKey, minSeverity: payload.minSeverity || "high" });
});

resolver.define("comment", async ({ context }) => {
  const issueKey = issueKeyOf(context);
  return issueKey ? postComment(issueKey) : { error: "Open an issue to post a comment." };
});

export const handler = resolver.getDefinitions();
