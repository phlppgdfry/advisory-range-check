// Live dependency scan: which pinned versions are vulnerable, and which of those does the advisory PAGE
// show as safe ("drift")?
//
// 1. OSV.dev `querybatch` answers, for every dependency in one request, which advisories affect it.
//    OSV evaluates the MACHINE range (the same data Dependabot uses).
// 2. For each advisory, the OSV record of a GitHub advisory (GHSA-…) also carries the range that the
//    GitHub advisory page DISPLAYS (`database_specific.last_known_affected_version_range`).
//    src/version.js evaluates that string. Machine says affected + page says not affected = drift.
// 3. The bundled census adds the strongest evidence: drift that was confirmed in the code.
//
// Network access is injected (`fetchFn`) and so is the cache, so this module runs in node:test unchanged.

import { censusHits } from "./census.js";
import { compareVersions, satisfiesEvents, satisfiesRange } from "./version.js";

const OSV = "https://api.osv.dev/v1";

// Forge allows 100 outbound requests per invocation. One detail request per vulnerable dependency; leave room
// for the batch call and the repository files.
export const MAX_DETAIL_REQUESTS = 90;
const CONCURRENCY = 12;
const SEVERITY_ORDER = { critical: 0, high: 1, moderate: 2, medium: 2, low: 3, unknown: 4 };

const normVersion = (v) => String(v ?? "").trim().replace(/^v(?=\d)/i, "");
const pypiName = (n) => String(n).toLowerCase().replace(/[-_.]+/g, "-");
const samePackage = (ecosystem, a, b) =>
  ecosystem === "PyPI" ? pypiName(a) === pypiName(b) : String(a).toLowerCase() === String(b).toLowerCase();

/** One OSV querybatch call per 1000 dependencies. Returns, per dependency, the ids of affecting advisories. */
export async function queryBatch(deps, fetchFn) {
  const out = [];
  for (let start = 0; start < deps.length; start += 1000) {
    const chunk = deps.slice(start, start + 1000);
    const res = await fetchFn(`${OSV}/querybatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queries: chunk.map((d) => ({ package: { ecosystem: d.ecosystem, name: d.package }, version: normVersion(d.version) })),
      }),
    });
    if (!res.ok) throw new Error(`OSV.dev answered HTTP ${res.status}`);
    const body = await res.json();
    for (const r of body.results || []) out.push((r.vulns || []).map((v) => ({ id: v.id, modified: v.modified })));
  }
  return out;
}

/** Keep only what the app needs from an OSV record, so it fits comfortably in the cache. */
export function compactVuln(v) {
  return {
    id: v.id,
    aliases: v.aliases || [],
    summary: v.summary || (v.details ? String(v.details).split("\n")[0].slice(0, 160) : ""),
    severity: String(v.database_specific?.severity || "unknown").toLowerCase(),
    withdrawn: Boolean(v.withdrawn),
    affected: (v.affected || []).map((a) => ({
      ecosystem: a.package?.ecosystem,
      name: a.package?.name,
      displayed: a.database_specific?.last_known_affected_version_range || "",
      events: (a.ranges || []).filter((r) => r.type !== "GIT").flatMap((r) => r.events || []),
    })),
  };
}

/**
 * Load full advisory records, cheaply and within Forge's limits (100 requests, 25 s for UI calls).
 *  - A dependency with a few advisories: one OSV /v1/query call returns all its full records.
 *  - A dependency with many (langflow has 50+): /v1/query gets slow, so fetch /v1/vulns/<id> in parallel,
 *    GitHub advisories first, then only the other ids that no GitHub advisory lists as an alias.
 * Records are cached under id + OSV "modified", so a dependency whose advisories are all cached costs nothing.
 * Stops starting new requests at `deadline` (epoch ms); what is left is counted in `skipped`.
 */
export async function fetchDetails(work, fetchFn, cache, { budget = MAX_DETAIL_REQUESTS, deadline = Infinity } = {}) {
  const details = new Map();
  let requests = 0;
  let skipped = 0;
  const keyOf = (r) => `osv:${r.id}:${r.modified || ""}`;
  const canSpend = () => requests < budget && Date.now() < deadline;

  // Resolve cache hits first, in batches when the cache supports it (Forge KVS: 25 keys per call).
  const allRefs = work.flatMap(({ refs }) => refs);
  let hits = new Map();
  if (cache?.getMany) hits = await cache.getMany(allRefs.map(keyOf)).catch(() => new Map());
  else if (cache) for (const r of allRefs) {
    const v = await cache.get(keyOf(r)).catch(() => undefined);
    if (v) hits.set(keyOf(r), v);
  }
  const pending = [];
  for (const { dep, refs } of work) {
    const missing = [];
    for (const r of refs) {
      const cached = hits.get(keyOf(r));
      if (cached) details.set(r.id, cached);
      else missing.push(r);
    }
    if (missing.length) pending.push({ dep, missing });
  }

  const writes = new Map(); // keyed: one advisory can arrive for several versions, and KVS batches reject duplicate keys
  const store = async (ref, record) => {
    const compact = compactVuln(record);
    details.set(record.id, compact);
    if (ref) writes.set(keyOf(ref), compact);
  };
  // A request still running at the hard deadline is abandoned: its advisories count as skipped and the
  // next round fetches them, so one slow OSV answer cannot push the call past Forge's 25 s limit.
  const hardDeadline = deadline + 2_500;
  const withDeadline = (promise) =>
    Number.isFinite(deadline)
      ? Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("deadline")), Math.max(0, hardDeadline - Date.now())).unref?.())])
      : promise;
  const runPool = async (jobs) => {
    const queue = [...jobs];
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      while (queue.length) {
        const job = queue.shift();
        if (!canSpend()) { skipped += job.count; continue; }
        requests++;
        try {
          await withDeadline(job.run());
        } catch {
          skipped += job.count;
        }
      }
    }));
  };
  const vulnJob = (ref) => ({
    count: 1,
    run: async () => {
      const res = await fetchFn(`${OSV}/vulns/${encodeURIComponent(ref.id)}`);
      if (!res.ok) throw new Error(String(res.status));
      await store(ref, await res.json());
    },
  });

  const small = pending.filter((p) => p.missing.length <= 6);
  const large = pending.filter((p) => p.missing.length > 6);
  // Pass 1: whole small dependencies, and the GitHub advisories of large ones.
  await runPool([
    ...small.map(({ dep, missing }) => ({
      count: missing.length,
      run: async () => {
        const res = await fetchFn(`${OSV}/query`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ package: { ecosystem: dep.ecosystem, name: dep.package }, version: normVersion(dep.version) }),
        });
        if (!res.ok) throw new Error(String(res.status));
        const body = await res.json();
        for (const v of body.vulns || []) await store(missing.find((r) => r.id === v.id), v);
      },
    })),
    ...large.flatMap(({ missing }) => missing.filter((r) => r.id.startsWith("GHSA-")).map(vulnJob)),
  ]);
  // Pass 2: the remaining ids of large dependencies that are not aliases of a loaded GitHub advisory.
  const aliased = new Set([...details.values()].flatMap((d) => d.aliases));
  await runPool(large.flatMap(({ missing }) => missing.filter((r) => !r.id.startsWith("GHSA-") && !aliased.has(r.id) && !details.has(r.id)).map(vulnJob)));
  if (cache && writes.size) {
    if (cache.setMany) await cache.setMany([...writes]).catch(() => {});
    else await Promise.all([...writes].map(([k, v]) => cache.set(k, v).catch(() => {})));
  }
  return { details, requests, skipped };
}

/** Render OSV events the way GitHub writes ranges: ">= 1.0.0, < 1.2.3" (introduced "0" is left out). */
export function eventsToRange(events) {
  const parts = [];
  for (const e of events || []) {
    if (e.introduced !== undefined && e.introduced !== "0") parts.push(`>= ${e.introduced}`);
    if (e.fixed !== undefined) parts.push(`< ${e.fixed}`);
    if (e.last_affected !== undefined) parts.push(`<= ${e.last_affected}`);
  }
  return parts.join(", ") || ">= 0";
}

/**
 * Classify one advisory for one dependency.
 * Returns { displayed, machine, patched, shownAffected } where shownAffected is true/false/null (unknown).
 */
export function classify(vuln, dep) {
  const entries = vuln.affected.filter((a) => a.ecosystem === dep.ecosystem && samePackage(dep.ecosystem, a.name, dep.package));
  if (!entries.length) return null;
  const version = normVersion(dep.version);
  const shown = entries.map((a) =>
    a.displayed ? satisfiesRange(version, a.displayed, dep.ecosystem) : satisfiesEvents(version, a.events, dep.ecosystem),
  );
  const shownAffected = shown.some((x) => x === true) ? true : shown.every((x) => x === false) ? false : null;
  // First patched version: the lowest "fixed" event above the installed version.
  const fixes = entries
    .flatMap((a) => a.events.filter((e) => e.fixed !== undefined).map((e) => e.fixed))
    .filter((f) => compareVersions(f, version, dep.ecosystem) === 1)
    .sort((a, b) => compareVersions(a, b, dep.ecosystem) ?? 0);
  return {
    displayed: entries.map((a) => a.displayed || eventsToRange(a.events)).join(" || "),
    machine: entries.map((a) => eventsToRange(a.events)).join(" || "),
    patched: fixes[0] || "",
    shownAffected,
  };
}

const advisoryUrl = (id) => (id.startsWith("GHSA-") ? `https://github.com/advisories/${id}` : `https://osv.dev/vulnerability/${id}`);

/**
 * Scan a list of dependencies. Options:
 *   fetchFn  – fetch implementation (Forge fetch in production, a stub in tests)
 *   cache    – optional { get(key), set(key, value) } (Forge Key-Value Store in production)
 * Never throws for network problems: they are reported in `errors`, and census data is still used.
 */
export async function scanDependencies(deps, { fetchFn, cache, timeBudgetMs, requestBudget } = {}) {
  const started = Date.now();
  const errors = [];
  let idsPerDep = deps.map(() => []);
  try {
    if (fetchFn && deps.length) idsPerDep = await queryBatch(deps, fetchFn);
  } catch (e) {
    errors.push(`Live lookup unavailable (${e.message}); showing census results only.`);
  }

  let details = new Map();
  let skipped = 0;
  const work = deps.map((dep, i) => ({ dep, refs: idsPerDep[i] || [] })).filter((w) => w.refs.length);
  if (fetchFn && work.length) {
    try {
      ({ details, skipped } = await fetchDetails(work, fetchFn, cache, { deadline: started + (timeBudgetMs ?? 17_000), budget: requestBudget ?? MAX_DETAIL_REQUESTS }));
    } catch (e) {
      errors.push(`Some advisory details could not be loaded (${e.message}).`);
    }
  }

  const findings = [];
  deps.forEach((dep, i) => {
    const ids = idsPerDep[i] || [];
    // Drop PYSEC/GO/RUSTSEC ids that are aliases of a GHSA advisory already listed for this dependency.
    const covered = new Set();
    for (const r of ids) {
      const d = details.get(r.id);
      if (d && r.id.startsWith("GHSA-")) d.aliases.forEach((a) => covered.add(a));
    }
    const census = censusHits(dep.ecosystem, dep.package, dep.version);
    for (const r of ids) {
      if (covered.has(r.id)) continue;
      const d = details.get(r.id);
      if (d?.withdrawn) continue;
      if (d && !r.id.startsWith("GHSA-") && d.aliases.some((a) => ids.some((x) => x.id === a && x.id.startsWith("GHSA-")))) continue;
      const c = d ? classify(d, dep) : null;
      const hit = census.find((h) => h.ghsa === r.id);
      findings.push({
        ecosystem: dep.ecosystem, package: dep.package, version: normVersion(dep.version),
        id: r.id, url: advisoryUrl(r.id),
        severity: d?.severity || "unknown", summary: d?.summary || "",
        displayed: c?.displayed || "", machine: c?.machine || "", patched: c?.patched || hit?.patched || "",
        // Drift: the advisory page does not list this version, while the machine range does.
        drift: c ? c.shownAffected === false : hit ? true : null,
        census: hit ? { confirmed: hit.confirmed, verdict: hit.verdict } : null,
      });
    }
    // Census hits that the live lookup did not return (OSV unreachable, or data changed since): keep them.
    for (const h of census) {
      if (findings.some((f) => f.id === h.ghsa && f.package === dep.package && f.version === normVersion(dep.version))) continue;
      findings.push({
        ecosystem: dep.ecosystem, package: dep.package, version: normVersion(dep.version),
        id: h.ghsa, url: h.url, severity: h.severity, summary: "",
        displayed: h.displayed, machine: h.machine, patched: h.patched,
        drift: true, census: { confirmed: h.confirmed, verdict: h.verdict },
      });
    }
  });

  findings.sort(
    (a, b) =>
      Number(b.drift === true) - Number(a.drift === true) ||
      (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
      a.package.localeCompare(b.package),
  );

  // One upgrade target per vulnerable dependency: the highest first-patched version among its advisories.
  const upgrades = new Map();
  for (const f of findings) {
    const k = `${f.ecosystem}|${f.package}|${f.version}`;
    const u = upgrades.get(k) || { ecosystem: f.ecosystem, package: f.package, version: f.version, to: "", advisories: 0, drift: false };
    u.advisories++;
    u.drift ||= f.drift === true;
    if (f.patched && (!u.to || compareVersions(f.patched, u.to, f.ecosystem) === 1)) u.to = f.patched;
    upgrades.set(k, u);
  }

  if (skipped) errors.push(`${skipped} advisories were not inspected in detail yet (per-call request limit); they are listed without ranges. Scan again: details are cached, so each run inspects the next batch.`);
  return {
    checked: deps.length,
    // Advisories whose details did not fit this call's request budget; a repeat call continues from the cache.
    pending: skipped,
    findings,
    upgrades: [...upgrades.values()],
    counts: {
      vulnerableDeps: upgrades.size,
      advisories: findings.length,
      drift: findings.filter((f) => f.drift === true).length,
      confirmed: findings.filter((f) => f.census?.confirmed).length,
      critical: findings.filter((f) => f.severity === "critical").length,
      high: findings.filter((f) => f.severity === "high").length,
    },
    errors,
  };
}
