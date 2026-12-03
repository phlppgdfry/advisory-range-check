// The thin Forge layer: Jira REST calls, the advisory cache and the scan workflow shared by the issue panel,
// the overview page and the Rovo actions. All logic that can be tested without Forge lives in check.js,
// scan.js, lockfile.js, repo.js and version.js.

import api, { fetch, route } from "@forge/api";
import { kvs } from "@forge/kvs";
import { checkOne, compactResult, commentAdf, expandResult, fixIssuePayload, scanTexts } from "./check.js";
import { LOCKFILE_NAMES } from "./lockfile.js";
import { fetchLockfiles, parseRepoUrl } from "./repo.js";

const PROPERTY = "advisory-range-check";
const MAX_ATTACHMENT_BYTES = 3_000_000;
const SEVERITY_RANK = { critical: 0, high: 1, moderate: 2, medium: 2, low: 3, unknown: 4 };

// Advisory details change rarely and the cache key includes OSV's "modified" timestamp, so a week is safe.
const TTL = { ttl: { unit: "DAYS", value: 7 } };
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));
const cache = {
  get: (key) => kvs.get(key),
  set: (key, value) => kvs.set(key, value, TTL),
  // KVS batches hold at most 25 keys; a large lockfile can need a thousand advisory records.
  async getMany(keys) {
    const out = new Map();
    const parts = chunks([...new Set(keys)], 25);
    for (const group of chunks(parts, 8)) {
      const results = await Promise.all(group.map((part) => kvs.batchGet(part.map((key) => ({ key }))).catch((e) => { console.error("kvs.batchGet", e?.message); return null; })));
      for (const r of results) for (const item of r?.successfulKeys || []) out.set(item.key, item.value);
    }
    return out;
  },
  async setMany(entries) {
    const unique = [...new Map(entries)]; // KVS rejects a batch that names a key twice
    for (const group of chunks(chunks(unique, 25), 8)) {
      await Promise.all(group.map((part) => kvs.batchSet(part.map(([key, value]) => ({ key, value, options: TTL }))).then((r) => { if (r?.failedKeys?.length) console.error("kvs.batchSet failed", JSON.stringify(r.failedKeys.slice(0, 2))); }).catch((e) => { console.error("kvs.batchSet", e?.message); return null; })));
    }
  },
};

const asUser = () => api.asUser();

async function jira(method, path, body) {
  const res = await asUser().requestJira(path, {
    method,
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return res;
}

/** Attachments on the issue that look like lockfiles or dependency lists. */
export async function lockfileAttachments(issueKey) {
  const res = await jira("GET", route`/rest/api/3/issue/${issueKey}?fields=attachment,project`);
  if (!res.ok) return { projectKey: "", attachments: [] };
  const issue = await res.json();
  const attachments = (issue.fields?.attachment || [])
    .filter((a) => LOCKFILE_NAMES[a.filename] || /\.(lock|json|txt|ya?ml|mod|toml)$/i.test(a.filename))
    .map((a) => ({ id: String(a.id), filename: a.filename, size: a.size, created: a.created, known: Boolean(LOCKFILE_NAMES[a.filename]) }))
    .sort((a, b) => Number(b.known) - Number(a.known) || String(b.created).localeCompare(String(a.created)));
  return { projectKey: issue.fields?.project?.key || "", attachments };
}

async function readAttachment(id) {
  const res = await jira("GET", route`/rest/api/3/attachment/content/${id}`);
  if (!res.ok) throw new Error(`Jira answered HTTP ${res.status} for attachment ${id}`);
  const text = await res.text();
  if (text.length > MAX_ATTACHMENT_BYTES) throw new Error("attachment is larger than 3 MB");
  return text;
}

/** The last scan stored on the issue, or null. */
export async function loadResult(issueKey) {
  const res = await jira("GET", route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY}`);
  if (!res.ok) return null;
  return (await res.json()).value || null;
}

async function saveResult(issueKey, value) {
  await jira("PUT", route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY}`, value);
}

/**
 * Run a scan from one source and, when an issue is given, store the result on it.
 * source: { mode: "paste", text, kind } | { mode: "attachments", ids: [] } | { mode: "repo", url }
 */
export async function runScan({ issueKey, source, accountId, timeLimitMs = 25_000 }) {
  const t0 = Date.now();
  let files = [];
  let origin = "";
  let extraErrors = [];
  // Forge allows 100 outbound requests per call: the repository files and the OSV batch call come first.
  let requestBudget = 90;

  if (source.mode === "repo") {
    const repo = parseRepoUrl(source.url);
    if (repo.error) return { error: repo.error };
    const got = await fetchLockfiles(repo, fetch);
    if (got.error) return { error: got.error };
    files = got.files.map((f) => ({ name: f.path || f.name, text: f.text }));
    requestBudget = Math.max(10, 97 - got.requests - Math.ceil(files.length / 1000));
    origin = `${repo.label}${repo.path ? `/${repo.path}` : ""}${repo.ref !== "HEAD" ? ` @ ${repo.ref}` : ""}`;
  } else if (source.mode === "attachments") {
    const { attachments } = await lockfileAttachments(issueKey);
    const chosen = attachments.filter((a) => !source.ids?.length || source.ids.includes(a.id)).slice(0, 6);
    if (!chosen.length) return { error: "This issue has no lockfile attachment. Attach one, paste it, or scan a repository." };
    for (const a of chosen) {
      try {
        files.push({ name: a.filename, text: await readAttachment(a.id) });
      } catch (e) {
        extraErrors.push(`${a.filename}: ${e.message}`);
      }
    }
    origin = `attachment${chosen.length > 1 ? "s" : ""} ${chosen.map((a) => a.filename).join(", ")}`;
  } else {
    if (!String(source.text || "").trim()) return { error: "Paste a lockfile or a list first." };
    if (String(source.text).length > MAX_ATTACHMENT_BYTES) return { error: "That text is larger than 3 MB." };
    files = [{ name: "pasted text", text: source.text, kind: source.kind || "auto" }];
    origin = "pasted text";
  }

  // Leave room for storing the result and answering: detail fetching stops ~8 s before the platform limit.
  const timeBudgetMs = Math.max(4_000, timeLimitMs - 8_000 - (Date.now() - t0));
  const result = await scanTexts(files, { fetchFn: fetch, cache, requestBudget, timeBudgetMs });
  result.errors = [...extraErrors, ...result.errors];

  if (issueKey) {
    const previous = await loadResult(issueKey).catch(() => null);
    const stored = compactResult(result, { origin, by: accountId || "", created: previous?.created || {} });
    await saveResult(issueKey, stored).catch(() => {});
    return { ...expandResult(stored), more: 0, findings: result.findings, upgrades: result.upgrades, sources: result.sources, errors: result.errors, pending: result.pending || 0 };
  }
  return { ...result, origin, at: new Date().toISOString(), created: {} };
}

/** Single version check (Rovo action and the overview page). */
export const checkVersion = (input) => checkOne(input, { fetchFn: fetch, cache });

async function pickIssueType(projectKey) {
  const res = await jira("GET", route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=50`);
  if (!res.ok) return null;
  const body = await res.json();
  const types = (body.issueTypes || body.values || []).filter((t) => !t.subtask);
  const preferred = ["Task", "Bug", "Story"];
  for (const name of preferred) {
    const t = types.find((x) => x.name === name);
    if (t) return t.id;
  }
  return types[0]?.id || null;
}

const worstSeverity = (findings, u) =>
  findings
    .filter((f) => f.package === u.package && f.version === u.version)
    .map((f) => f.severity)
    .sort((a, b) => (SEVERITY_RANK[a] ?? 9) - (SEVERITY_RANK[b] ?? 9))[0] || "unknown";

/**
 * Create one linked remediation issue per vulnerable dependency from the stored scan.
 * Filter: drift dependencies always; others when their worst severity is at least `minSeverity`.
 * Dependencies that already have a remediation issue (remembered on the issue property) are skipped.
 */
export async function createFixIssues({ issueKey, minSeverity = "high", max = 10 }) {
  const stored = await loadResult(issueKey);
  if (!stored) return { error: "Scan the dependencies first; there is no result on this issue yet." };
  const result = expandResult(stored);
  const { projectKey } = await lockfileAttachments(issueKey);
  if (!projectKey) return { error: "Could not read the issue's project." };
  const issueTypeId = await pickIssueType(projectKey);
  if (!issueTypeId) return { error: `You cannot create issues in project ${projectKey}.` };

  const limit = SEVERITY_RANK[minSeverity] ?? 1;
  const created = { ...(stored.created || {}) };
  const made = [];
  const skipped = [];
  const candidates = result.upgrades
    .filter((u) => u.drift || (SEVERITY_RANK[worstSeverity(result.findings, u)] ?? 9) <= limit)
    .sort((a, b) => Number(b.drift) - Number(a.drift));
  const todo = [];
  for (const u of candidates) {
    const key = `${u.ecosystem}|${u.package}|${u.version}`;
    if (created[key]) skipped.push(created[key]);
    else if (todo.length < max) todo.push({ key, u });
  }
  // Create in small parallel batches: a sequential loop of create + link calls can approach the 25 s UI limit.
  let failure = null;
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(todo.slice(i, i + 4).map(async ({ key, u }) => {
      const res = await jira("POST", route`/rest/api/3/issue`, fixIssuePayload({ projectKey, issueTypeId, upgrade: u, findings: result.findings, sourceKey: issueKey }));
      if (!res.ok) {
        failure ||= `Jira refused to create an issue (HTTP ${res.status}). ${(await res.text().catch(() => "")).slice(0, 200)}`;
        return;
      }
      const issue = await res.json();
      await jira("POST", route`/rest/api/3/issueLink`, { type: { name: "Relates" }, inwardIssue: { key: issue.key }, outwardIssue: { key: issueKey } }).catch(() => {});
      created[key] = issue.key;
      made.push({ key: issue.key, summary: `${u.package} ${u.version} → ${u.to || "fixed version"}`, drift: u.drift });
    }));
  }
  // Keep the drift-first order for display.
  made.sort((a, b) => Number(b.drift) - Number(a.drift) || a.key.localeCompare(b.key, undefined, { numeric: true }));
  await saveResult(issueKey, { ...stored, created }).catch(() => {});
  if (failure && !made.length) return { error: failure, created: made };
  return { created: made, skipped, considered: candidates.length, warning: failure };
}

/** Post the stored scan as a comment on the issue. */
export async function postComment(issueKey) {
  const stored = await loadResult(issueKey);
  if (!stored) return { error: "Scan the dependencies first." };
  const res = await jira("POST", route`/rest/api/3/issue/${issueKey}/comment`, { body: commentAdf(expandResult(stored)) });
  return res.ok ? { ok: true } : { error: `Jira answered HTTP ${res.status}.` };
}
