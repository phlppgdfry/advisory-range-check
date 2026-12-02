// Core logic of Advisory Range Check, kept free of Forge imports so it can be unit-tested with node:test.
//
// Two questions are answered for one package version:
//  1. Census: is this version one of the releases that a GitHub advisory page shows as NOT affected,
//     while the advisory's machine-readable range (what Dependabot reads) says it IS affected?
//     The answer comes from bundled data (src/data/gaps.json), built from the public census.
//  2. Live: which reviewed GitHub advisories currently affect this version, according to the
//     GitHub REST API (`GET /advisories?affects=pkg@version`)?

import gapsFile from "./data/gaps.json" with { type: "json" };
import { parseDependencies } from "./lockfile.js";

// Ecosystem names as users type them -> census names and GitHub REST API names.
const ECOSYSTEMS = {
  npm: { census: "npm", api: "npm" },
  pypi: { census: "PyPI", api: "pip" },
  pip: { census: "PyPI", api: "pip" },
  python: { census: "PyPI", api: "pip" },
  rubygems: { census: "RubyGems", api: "rubygems" },
  ruby: { census: "RubyGems", api: "rubygems" },
  packagist: { census: "Packagist", api: "composer" },
  composer: { census: "Packagist", api: "composer" },
  php: { census: "Packagist", api: "composer" },
  nuget: { census: "NuGet", api: "nuget" },
  go: { census: "Go", api: "go" },
  golang: { census: "Go", api: "go" },
  "crates.io": { census: "crates.io", api: "rust" },
  cargo: { census: "crates.io", api: "rust" },
  rust: { census: "crates.io", api: "rust" },
};

/** Resolve a user-typed ecosystem; returns undefined when unknown. */
export function resolveEcosystem(raw) {
  return ECOSYSTEMS[String(raw || "").trim().toLowerCase()];
}

// Versions are compared as strings after removing a leading "v" (Go tags) and surrounding spaces.
const normVersion = (v) => String(v || "").trim().replace(/^v/i, "");

// PyPI names are case-insensitive and treat -, _ and . as the same character (PEP 503).
function normPackage(ecosystem, name) {
  const n = String(name || "").trim();
  return ecosystem === "PyPI" ? n.toLowerCase().replace(/[-_.]+/g, "-") : n;
}

/** Census entries where `version` is a gap release: shown as unaffected, machine range says affected. */
export function censusHits(ecosystem, pkg, version, entries = gapsFile.entries) {
  const want = normPackage(ecosystem, pkg);
  const v = normVersion(version);
  return entries.filter(
    (e) => e.ecosystem === ecosystem && normPackage(ecosystem, e.package) === want && e.gap.some((g) => normVersion(g) === v),
  );
}

/** Census entries for the package at all, to tell the user the package was covered. */
export function censusEntriesForPackage(ecosystem, pkg, entries = gapsFile.entries) {
  const want = normPackage(ecosystem, pkg);
  return entries.filter((e) => e.ecosystem === ecosystem && normPackage(ecosystem, e.package) === want);
}

/**
 * Ask the GitHub REST API which reviewed advisories affect pkg@version.
 * `fetchFn` is injected: Forge's fetch in production, a stub in tests.
 */
export async function liveAdvisories(apiEcosystem, pkg, version, fetchFn, token) {
  const url =
    "https://api.github.com/advisories?type=reviewed&per_page=50" +
    `&ecosystem=${encodeURIComponent(apiEcosystem)}` +
    `&affects=${encodeURIComponent(`${pkg}@${normVersion(version)}`)}`;
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetchFn(url, { headers });
  if (!res.ok) {
    return { ok: false, status: res.status, advisories: [] };
  }
  const body = await res.json();
  const advisories = (Array.isArray(body) ? body : []).map((a) => {
    // An advisory can cover several packages; keep only the vulnerability entry for this package.
    const vuln = (a.vulnerabilities || []).find((x) => x.package && x.package.name && x.package.name.toLowerCase() === pkg.toLowerCase()) || {};
    return {
      ghsa: a.ghsa_id,
      severity: a.severity,
      summary: a.summary,
      range: vuln.vulnerable_version_range || "",
      patched: vuln.first_patched_version || "",
      url: a.html_url,
    };
  });
  return { ok: true, status: res.status, advisories };
}

/** Turn census and live results into a short, plain-language report for the Rovo agent to relay. */
export function formatReport({ ecosystem, pkg, version, hits, covered, live }) {
  const lines = [`Advisory Range Check for ${pkg}@${normVersion(version)} (${ecosystem})`];
  if (hits.length) {
    lines.push("", "WARNING: the advisory page shows this version as NOT affected, but the advisory's machine range says it IS:");
    for (const h of hits) {
      const status = h.confirmed
        ? "confirmed in the code (the fix is missing from this release)"
        : h.verdict === "machine_too_wide"
          ? "git says this release already has the fix, so here the machine range is too wide"
          : "not yet confirmed in the code";
      lines.push(`- ${h.ghsa} (${h.severity}): page says "${h.displayed}", machine range "${h.machine}", first patched ${h.patched}. Census: ${status}. ${h.url}`);
    }
  } else if (covered.length) {
    lines.push("", `The census covers ${covered.length} advisory record(s) for this package, but this version is not in a disputed gap.`);
  } else {
    lines.push("", "The census found no disagreement between the displayed and machine ranges for this package.");
  }
  if (live) {
    if (!live.ok) {
      lines.push("", `Live check: the GitHub API did not answer (HTTP ${live.status}). Try again later.`);
    } else if (!live.advisories.length) {
      lines.push("", "Live check: no reviewed GitHub advisory currently lists this version as affected.");
    } else {
      lines.push("", `Live check: ${live.advisories.length} reviewed GitHub advisor${live.advisories.length === 1 ? "y affects" : "ies affect"} this version:`);
      for (const a of live.advisories) {
        lines.push(`- ${a.ghsa} (${a.severity}) ${a.summary}. Affected: ${a.range || "?"}; first patched: ${a.patched || "none yet"}. ${a.url}`);
      }
    }
  }
  lines.push("", `Census data: ${gapsFile.source}. Method: https://github.com/phlppgdfry/github-security-intelligence/blob/main/docs/research/stale-range-census.md`);
  return lines.join("\n");
}

/** Full check, used by the Rovo action. */
export async function checkPackage({ ecosystem, package: pkg, version }, { fetchFn, token } = {}) {
  const eco = resolveEcosystem(ecosystem);
  if (!eco) {
    return `Unknown ecosystem "${ecosystem}". Use one of: npm, PyPI, RubyGems, Packagist, NuGet, Go, crates.io.`;
  }
  if (!pkg || !version) {
    return "Please give a package name and a version, for example: npm, music-metadata, 11.12.3.";
  }
  const hits = censusHits(eco.census, pkg, version);
  const covered = censusEntriesForPackage(eco.census, pkg);
  const live = fetchFn ? await liveAdvisories(eco.api, pkg, version, fetchFn, token) : null;
  return formatReport({ ecosystem: eco.census, pkg, version, hits, covered, live });
}

/** Short census summary for the "how does this work" question. */
export function censusSummary(entries = gapsFile.entries) {
  const confirmed = entries.filter((e) => e.confirmed).length;
  const stale = entries.filter((e) => e.verdict === "stale_display").length;
  const tooWide = entries.filter((e) => e.verdict === "machine_too_wide").length;
  return [
    "A reviewed GitHub advisory stores its affected versions twice: a machine range that Dependabot reads, and a displayed 'Affected versions' string on the advisory page.",
    `In ${entries.length} advisory-package records the two disagree on at least one real release.`,
    `Git history decides ${stale + tooWide} of them: in ${stale} the displayed string is stale (releases shown as safe lack the fix), in ${tooWide} the machine range is too wide.`,
    `A line-level check of the fix confirms ${confirmed} stale displayed ranges.`,
    `Data: ${gapsFile.source}.`,
  ].join(" ");
}

/**
 * Scan a pasted lockfile against the census. Returns rows for the issue panel table.
 * Only census data is used here (no network), so a large lockfile cannot exhaust the GitHub rate limit;
 * the Rovo action does the live lookup for single versions.
 */
export function scanLockfile(kind, text) {
  const { deps, error } = parseDependencies(kind, text);
  if (error) return { error, checked: 0, findings: [] };
  const findings = [];
  for (const d of deps) {
    const eco = resolveEcosystem(d.ecosystem);
    if (!eco) continue;
    for (const h of censusHits(eco.census, d.package, d.version)) {
      findings.push({
        package: d.package, version: d.version, ecosystem: eco.census, ghsa: h.ghsa, severity: h.severity,
        displayed: h.displayed, patched: h.patched, url: h.url,
        status: h.confirmed ? "confirmed" : h.verdict === "machine_too_wide" ? "machine range too wide" : "unconfirmed",
      });
    }
  }
  const order = { critical: 0, high: 1, moderate: 2, low: 3 };
  findings.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
  return { error: null, checked: deps.length, findings };
}
