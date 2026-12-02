// Orchestration for the panel, the overview page and the Rovo actions. No Forge imports: unit-tested with node:test.
//
//   checkOne       – one package version (Rovo "check-package-version")
//   scanTexts      – one or more lockfiles (pasted text, Jira attachments or repository files)
//   formatCheck / formatScan – plain text the Rovo agent relays
//   compactResult  – a small copy of a scan, stored as a Jira issue property (max 32 KB)
//   fixIssuePayload / commentAdf – Jira REST bodies (Atlassian Document Format)

import { CENSUS_SOURCE, PAPER_DOI, censusSummary, resolveEcosystem } from "./census.js";
import { KIND_LABELS, parseDependencies } from "./lockfile.js";
import { scanDependencies } from "./scan.js";

export { censusSummary, resolveEcosystem };

const DRIFT_EXPLAINED =
  "the advisory page (and GitHub's REST API filter) lists this version as NOT affected, while the advisory's machine range, which Dependabot and OSV.dev use, says it IS affected";

/** Normalise ecosystems; returns { deps, skipped } where skipped counts lines with an unknown ecosystem. */
export function normaliseDeps(deps) {
  const out = [];
  let skipped = 0;
  for (const d of deps) {
    const eco = resolveEcosystem(d.ecosystem);
    if (!eco || !d.package || !d.version) skipped++;
    else out.push({ ecosystem: eco, package: String(d.package).trim(), version: String(d.version).trim() });
  }
  return { deps: out, skipped };
}

/**
 * Scan one or more files: [{ name, text, kind? }]. kind defaults to "auto" (detected from name and contents).
 * Returns the scan result plus `sources` ([{ name, kind, label, count, error }]).
 */
export async function scanTexts(files, options = {}) {
  const sources = [];
  const all = [];
  for (const f of files) {
    const { deps, kind, error } = parseDependencies(f.kind || "auto", f.text || "", f.name || "");
    const { deps: norm, skipped } = normaliseDeps(deps);
    sources.push({ name: f.name || "pasted text", kind, label: KIND_LABELS[kind] || kind, count: norm.length, skipped, error });
    all.push(...norm);
  }
  const seen = new Set();
  const deps = all.filter((d) => {
    const k = `${d.ecosystem}|${d.package.toLowerCase()}|${d.version}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
  if (!deps.length) {
    const why = sources.find((s) => s.error)?.error || "No pinned dependency versions were found.";
    return { checked: 0, findings: [], upgrades: [], counts: emptyCounts(), errors: [why], sources };
  }
  const result = await scanDependencies(deps, options);
  return { ...result, sources };
}

const emptyCounts = () => ({ vulnerableDeps: 0, advisories: 0, drift: 0, confirmed: 0, critical: 0, high: 0 });

/** Check one package version. Returns the scan result for that single dependency, or { error }. */
export async function checkOne({ ecosystem, package: pkg, version }, options = {}) {
  const eco = resolveEcosystem(ecosystem);
  if (!eco) return { error: `Unknown ecosystem "${ecosystem}". Use one of: npm, PyPI, RubyGems, Packagist, NuGet, Go, crates.io.` };
  if (!pkg || !version) return { error: "Please give a package name and a version, for example: npm, lodash, 4.17.20." };
  return scanDependencies([{ ecosystem: eco, package: String(pkg).trim(), version: String(version).trim() }], options);
}

function evidence(f) {
  if (f.census?.confirmed) return "drift confirmed in the code (census): this release lacks the fix";
  if (f.census?.verdict === "machine_too_wide") return "drift, but git history shows this release already has the fix (machine range too wide)";
  if (f.drift) return "drift detected live: treat as vulnerable until verified";
  return "";
}

const findingLine = (f) =>
  `- ${f.id} (${f.severity})${f.summary ? ` ${f.summary}` : ""}. Page shows: ${f.displayed || "n/a"}; actually affected: ${f.machine || "n/a"}; first patched: ${f.patched || "none yet"}.${f.drift ? ` DRIFT: ${evidence(f)}.` : ""} ${f.url}`;

/** Plain-text report for a single version (Rovo). */
export function formatCheck(input, result) {
  if (result.error) return result.error;
  const eco = resolveEcosystem(input.ecosystem);
  const v = String(input.version).trim().replace(/^v(?=\d)/i, "");
  const head = `Advisory Range Check for ${input.package}@${v} (${eco})`;
  const lines = [head];
  const drift = result.findings.filter((f) => f.drift);
  if (drift.length) {
    lines.push("", `WARNING: ${drift.length} advisor${drift.length === 1 ? "y is" : "ies are"} in drift for this version: ${DRIFT_EXPLAINED}.`);
    drift.forEach((f) => lines.push(findingLine(f)));
  }
  const rest = result.findings.filter((f) => !f.drift);
  if (rest.length) {
    lines.push("", `${rest.length} other advisor${rest.length === 1 ? "y affects" : "ies affect"} this version (page and data agree):`);
    rest.slice(0, 15).forEach((f) => lines.push(findingLine(f)));
    if (rest.length > 15) lines.push(`- …and ${rest.length - 15} more.`);
  }
  if (!result.findings.length && !result.errors.length) lines.push("", "No known advisory affects this version (OSV.dev, all sources), and it is not in any census gap.");
  const up = result.upgrades[0];
  if (up?.to) lines.push("", `Upgrade to ${up.to} or later to clear all ${up.advisories} advisor${up.advisories === 1 ? "y" : "ies"} listed.`);
  result.errors.forEach((e) => lines.push("", `Note: ${e}`));
  lines.push("", `Sources: OSV.dev (live) and the advisory range census (${CENSUS_SOURCE}, doi:${PAPER_DOI}).`);
  return lines.join("\n");
}

/** Plain-text report for a whole scan (Rovo). */
export function formatScan(result, origin = "") {
  const c = result.counts;
  const lines = [`Advisory Range Check${origin ? ` of ${origin}` : ""}: ${result.checked} pinned dependencies checked.`];
  (result.sources || []).forEach((s) => lines.push(`- ${s.name}: ${s.label}, ${s.count} dependencies${s.error ? ` (${s.error})` : ""}`));
  if (!result.findings.length) {
    lines.push("", result.checked ? "No known advisory affects any of them." : "Nothing to check.");
  } else {
    lines.push("", `${c.vulnerableDeps} vulnerable dependencies, ${c.advisories} advisories (${c.critical} critical, ${c.high} high).`);
    if (c.drift) {
      lines.push(`${c.drift} of them are DRIFT: ${DRIFT_EXPLAINED}. A reviewer reading the advisory page would wrongly call these safe.`);
      result.findings.filter((f) => f.drift).slice(0, 10).forEach((f) => lines.push(`- ${f.package}@${f.version}: ${findingLine(f).slice(2)}`));
    }
    lines.push("", "Upgrade plan (drift first):");
    [...result.upgrades]
      .sort((a, b) => Number(b.drift) - Number(a.drift))
      .slice(0, 15)
      .forEach((u) => lines.push(`- ${u.package} ${u.version} -> ${u.to || "no fixed version yet"} (${u.advisories} advisories${u.drift ? ", includes drift" : ""})`));
  }
  result.errors.forEach((e) => lines.push("", `Note: ${e}`));
  return lines.join("\n");
}

/** A compact copy of a scan for the Jira issue property (Jira limits property values to 32 KB). */
export function compactResult(result, meta = {}) {
  const pick = (f) => ({
    e: f.ecosystem, p: f.package, v: f.version, id: f.id, s: f.severity, d: f.displayed.slice(0, 80), m: f.machine.slice(0, 80),
    f: f.patched, x: f.drift, c: f.census ? (f.census.confirmed ? "confirmed" : f.census.verdict) : "",
  });
  let n = Math.min(result.findings.length, 80);
  let value;
  // Shrink until it fits comfortably below 32 KB.
  do {
    value = {
      at: meta.at || new Date().toISOString(), origin: meta.origin || "", by: meta.by || "",
      checked: result.checked, counts: result.counts, errors: result.errors.slice(0, 3),
      sources: (result.sources || []).map((s) => ({ name: s.name, label: s.label, count: s.count })),
      findings: result.findings.slice(0, n).map(pick), more: Math.max(0, result.findings.length - n),
      upgrades: result.upgrades.slice(0, 60).map((u) => ({ e: u.ecosystem, p: u.package, v: u.version, to: u.to, n: u.advisories, x: u.drift })),
      created: meta.created || {},
    };
    n = Math.floor(n * 0.7);
  } while (JSON.stringify(value).length > 30_000 && n > 0);
  return value;
}

/** Expand a stored compact result back into the shape the UI uses. */
export function expandResult(v) {
  if (!v) return null;
  return {
    ...v,
    findings: (v.findings || []).map((f) => ({
      ecosystem: f.e, package: f.p, version: f.v, id: f.id, severity: f.s, displayed: f.d, machine: f.m, patched: f.f, drift: f.x,
      census: f.c ? { confirmed: f.c === "confirmed", verdict: f.c === "confirmed" ? "stale_display" : f.c } : null,
      url: f.id.startsWith("GHSA-") ? `https://github.com/advisories/${f.id}` : `https://osv.dev/vulnerability/${f.id}`,
    })),
    upgrades: (v.upgrades || []).map((u) => ({ ecosystem: u.e, package: u.p, version: u.v, to: u.to, advisories: u.n, drift: u.x })),
  };
}

// ---- Atlassian Document Format helpers ----
const text = (t, marks) => ({ type: "text", text: String(t), ...(marks ? { marks } : {}) });
const link = (t, href) => text(t, [{ type: "link", attrs: { href } }]);
const para = (...content) => ({ type: "paragraph", content });
const cell = (type, ...content) => ({ type, content: [para(...content)] });
const status = (t, color) => ({ type: "status", attrs: { text: t, color } });
const SEV_COLOR = { critical: "red", high: "red", moderate: "yellow", medium: "yellow", low: "neutral" };

/** Body for a remediation issue for one dependency upgrade. */
export function fixIssuePayload({ projectKey, issueTypeId, upgrade, findings, sourceKey }) {
  const related = findings.filter((f) => f.package === upgrade.package && f.version === upgrade.version);
  const worst = related.map((f) => f.severity).sort((a, b) => ["critical", "high", "moderate", "low"].indexOf(a) - ["critical", "high", "moderate", "low"].indexOf(b))[0] || "unknown";
  const summary = `Upgrade ${upgrade.package} ${upgrade.version} → ${upgrade.to || "a fixed version"}${upgrade.drift ? " (advisory page wrongly shows it as safe)" : ""}`;
  const rows = related.map((f) =>
    ({ type: "tableRow", content: [
      cell("tableCell", link(f.id, f.url)),
      cell("tableCell", status(f.severity, SEV_COLOR[f.severity] || "neutral")),
      cell("tableCell", text(f.displayed || "n/a")),
      cell("tableCell", text(f.machine || "n/a")),
      cell("tableCell", text(f.patched || "none yet")),
      cell("tableCell", f.drift ? status(f.census?.confirmed ? "drift · confirmed in code" : "drift", "purple") : text("—")),
    ] }));
  const description = {
    type: "doc", version: 1,
    content: [
      para(text(`${upgrade.package} ${upgrade.version} (${upgrade.ecosystem}) is affected by ${related.length} advisor${related.length === 1 ? "y" : "ies"}. Upgrade to `), text(upgrade.to || "a fixed version", [{ type: "strong" }]), text(" or later.")),
      ...(upgrade.drift
        ? [{ type: "panel", attrs: { panelType: "warning" }, content: [para(text("Drift: the advisory page lists this version as not affected, but the advisory's machine range (used by Dependabot and OSV.dev) says it is. Do not close this issue on the strength of the advisory page."))] }]
        : []),
      { type: "table", content: [
        { type: "tableRow", content: ["Advisory", "Severity", "Page shows", "Actually affected", "Fixed in", "Drift"].map((h) => cell("tableHeader", text(h))) },
        ...rows,
      ] },
      para(text(`Found by Advisory Range Check on ${sourceKey}. Sources: OSV.dev and the advisory range census (doi:${PAPER_DOI}).`)),
    ],
  };
  return {
    fields: {
      project: { key: projectKey },
      issuetype: { id: issueTypeId },
      summary: summary.slice(0, 250),
      description,
      labels: ["advisory-range-check", "dependency-upgrade", `severity-${worst}`],
    },
  };
}

/** Comment body summarising a scan. */
export function commentAdf(result) {
  const c = result.counts;
  const top = result.findings.slice(0, 25);
  return {
    type: "doc", version: 1,
    content: [
      { type: "heading", attrs: { level: 3 }, content: [text("Advisory Range Check")] },
      para(
        text(`${result.checked} pinned dependencies checked: ${c.vulnerableDeps} vulnerable, ${c.advisories} advisories (${c.critical} critical, ${c.high} high). `),
        ...(c.drift ? [status(`${c.drift} drift`, "purple"), text(" — the advisory page shows these as safe while they are affected.")] : [text("No drift.")]),
      ),
      ...(top.length
        ? [{ type: "table", content: [
            { type: "tableRow", content: ["Dependency", "Advisory", "Severity", "Page shows", "Fixed in", "Drift"].map((h) => cell("tableHeader", text(h))) },
            ...top.map((f) => ({ type: "tableRow", content: [
              cell("tableCell", text(`${f.package}@${f.version}`)),
              cell("tableCell", link(f.id, f.url)),
              cell("tableCell", status(f.severity, SEV_COLOR[f.severity] || "neutral")),
              cell("tableCell", text(f.displayed || "n/a")),
              cell("tableCell", text(f.patched || "none yet")),
              cell("tableCell", f.drift ? status(f.census?.confirmed ? "confirmed" : "drift", "purple") : text("—")),
            ] })),
          ] }]
        : []),
      ...(result.findings.length > top.length ? [para(text(`…and ${result.findings.length - top.length} more in the Advisory Range Check panel.`))] : []),
    ],
  };
}
