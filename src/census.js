// The bundled census: GitHub advisories whose PAGE shows a vulnerable release as safe, checked against git
// history and, for the "confirmed" ones, against the fix's own code lines at every release tag.
// Source: Kaggle dataset phlppgdfry/ghsa-displayed-vs-machine-version-ranges (paper: doi:10.5281/zenodo.24747190).

import gapsFile from "./data/gaps.json" with { type: "json" };

export const CENSUS_SOURCE = gapsFile.source;
export const CENSUS_ENTRIES = gapsFile.entries;
export const PAPER_DOI = "10.5281/zenodo.24747190";
export const METHOD_URL = "https://github.com/phlppgdfry/github-security-intelligence/blob/main/docs/research/stale-range-census.md";

// Ecosystem names as users type them -> OSV/census names.
const ECOSYSTEMS = {
  npm: "npm", node: "npm", yarn: "npm", pnpm: "npm",
  pypi: "PyPI", pip: "PyPI", python: "PyPI",
  rubygems: "RubyGems", ruby: "RubyGems", gem: "RubyGems",
  packagist: "Packagist", composer: "Packagist", php: "Packagist",
  nuget: "NuGet", ".net": "NuGet", dotnet: "NuGet",
  go: "Go", golang: "Go",
  "crates.io": "crates.io", crates: "crates.io", cargo: "crates.io", rust: "crates.io",
};

/** Resolve a user-typed ecosystem to its OSV/census name; undefined when unknown. */
export function resolveEcosystem(raw) {
  return ECOSYSTEMS[String(raw || "").trim().toLowerCase()];
}

const normVersion = (v) => String(v || "").trim().replace(/^v(?=\d)/i, "");
// PyPI names are case-insensitive and treat -, _ and . as the same character (PEP 503).
const normPackage = (ecosystem, name) => {
  const n = String(name || "").trim();
  return ecosystem === "PyPI" ? n.toLowerCase().replace(/[-_.]+/g, "-") : n;
};

/** Census entries where `version` is a gap release: shown as unaffected, machine range says affected. */
export function censusHits(ecosystem, pkg, version, entries = CENSUS_ENTRIES) {
  const want = normPackage(ecosystem, pkg);
  const v = normVersion(version);
  return entries.filter(
    (e) => e.ecosystem === ecosystem && normPackage(ecosystem, e.package) === want && e.gap.some((g) => normVersion(g) === v),
  );
}

/** Aggregates for the explainer and the overview page. */
export function censusStats(entries = CENSUS_ENTRIES) {
  const by = (key) => entries.reduce((m, e) => ((m[e[key]] = (m[e[key]] || 0) + 1), m), {});
  const confirmed = entries.filter((e) => e.confirmed);
  return {
    records: entries.length,
    gapReleases: entries.reduce((n, e) => n + e.gap.length, 0),
    confirmed: confirmed.length,
    staleDisplay: entries.filter((e) => e.verdict === "stale_display").length,
    machineTooWide: entries.filter((e) => e.verdict === "machine_too_wide").length,
    byEcosystem: by("ecosystem"),
    confirmedBySeverity: confirmed.reduce((m, e) => ((m[e.severity] = (m[e.severity] || 0) + 1), m), {}),
  };
}

/** Short census summary for the "how does this work" question. */
export function censusSummary(entries = CENSUS_ENTRIES) {
  const s = censusStats(entries);
  return [
    "A reviewed GitHub advisory stores its affected versions twice: a machine range that Dependabot and OSV.dev read, and a displayed 'Affected versions' string on the advisory page (also what GitHub's REST API filter uses).",
    `In ${s.records} advisory-package records the two disagree on at least one real release (${s.gapReleases} releases in total).`,
    `Git history decides ${s.staleDisplay + s.machineTooWide} of them: in ${s.staleDisplay} the displayed string is stale (releases shown as safe lack the fix), in ${s.machineTooWide} the machine range is too wide.`,
    `An automated line-level check (the fix's changed code lines looked up at each release tag in git, no manual review) confirms ${s.confirmed} stale displayed ranges (${s.confirmedBySeverity.critical || 0} critical, ${s.confirmedBySeverity.high || 0} high).`,
    "Beyond the census, every scan detects this drift live for any package: OSV.dev gives the machine range, and the app evaluates the displayed range itself.",
    `Data: ${CENSUS_SOURCE}. Paper: https://doi.org/${PAPER_DOI}. Method: ${METHOD_URL}`,
  ].join(" ");
}
