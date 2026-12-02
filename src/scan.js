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

// Forge allows 100 outbound requests per invocation. Leave room for the batch call and repository files.
export const MAX_DETAIL_REQUESTS = 75;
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

/** Fetch advisory details with a small worker pool, reading and writing the cache. */
export async function fetchDetails(refs, fetchFn, cache) {
  const details = new Map();
  let requests = 0;
  let skipped = 0;
  const queue = [...refs];
  const worker = async () => {
    while (queue.length) {
      const ref = queue.shift();
      const key = `osv:${ref.id}:${ref.modified || ""}`;
      const cached = cache ? await cache.get(key).catch(() => undefined) : undefined;
      if (cached) {
        details.set(ref.id, cached);
        continue;
      }
      if (requests >= MAX_DETAIL_REQUESTS) {
        skipped++;
        continue;
      }
      requests++;
      const res = await fetchFn(`${OSV}/vulns/${encodeURIComponent(ref.id)}`);
      if (!res.ok) continue;
      const compact = compactVuln(await res.json());
      details.set(ref.id, compact);
      if (cache) await cache.set(key, compact).catch(() => {});
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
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
export async function scanDependencies(deps, { fetchFn, cache } = {}) {
  const errors = [];
  let idsPerDep = deps.map(() => []);
  try {
    if (fetchFn && deps.length) idsPerDep = await queryBatch(deps, fetchFn);
  } catch (e) {
    errors.push(`Live lookup unavailable (${e.message}); showing census results only.`);
  }

  // Unique advisories. Fetch GitHub-reviewed ones first: only they carry a displayed range.
  const refs = new Map();
  idsPerDep.flat().forEach((r) => refs.set(r.id, r));
  const ordered = [...refs.values()].sort((a, b) => Number(b.id.startsWith("GHSA-")) - Number(a.id.startsWith("GHSA-")));
  let details = new Map();
  let skipped = 0;
  if (fetchFn && ordered.length) {
    try {
      ({ details, skipped } = await fetchDetails(ordered, fetchFn, cache));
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

  if (skipped) errors.push(`${skipped} advisories were not inspected in detail (per-scan request limit); they are listed without ranges.`);
  return {
    checked: deps.length,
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
