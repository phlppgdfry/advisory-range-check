import { test } from "node:test";
import assert from "node:assert/strict";
import { censusHits, censusSummary, resolveEcosystem } from "../src/census.js";
import { scanDependencies, classify, compactVuln } from "../src/scan.js";
import { checkOne, formatCheck, formatScan, scanTexts, compactResult, expandResult, fixIssuePayload, commentAdf } from "../src/check.js";

// A tiny OSV.dev stand-in: querybatch answers from DB_AFFECTS, /vulns/<id> from DB.
const DB = {
  "GHSA-2gr4-ppc7-7mhx": {
    id: "GHSA-2gr4-ppc7-7mhx", aliases: ["CVE-2026-1"], summary: "RCE in CodeIgniter", database_specific: { severity: "CRITICAL" },
    affected: [{ package: { ecosystem: "Packagist", name: "codeigniter4/framework" }, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "4.7.3" }] }], database_specific: { last_known_affected_version_range: "< 4.7.2" } }],
  },
  "GHSA-live-only": {
    id: "GHSA-live-only", aliases: ["PYSEC-2026-1"], summary: "Not in the census", database_specific: { severity: "HIGH" },
    affected: [{ package: { ecosystem: "PyPI", name: "Some_Pkg" }, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "2.0.0" }] }], database_specific: { last_known_affected_version_range: "<= 1.4.0" } }],
  },
  "PYSEC-2026-1": { id: "PYSEC-2026-1", aliases: ["GHSA-live-only"], affected: [] },
  "GHSA-agree": {
    id: "GHSA-agree", summary: "Prototype pollution", database_specific: { severity: "MODERATE" },
    affected: [{ package: { ecosystem: "npm", name: "lodash" }, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "4.17.21" }] }], database_specific: { last_known_affected_version_range: "< 4.17.21" } }],
  },
  "GHSA-withdrawn": { id: "GHSA-withdrawn", withdrawn: "2026-01-01", affected: [] },
};
const DB_AFFECTS = {
  "Packagist|codeigniter4/framework|4.7.2": ["GHSA-2gr4-ppc7-7mhx"],
  "PyPI|some-pkg|1.5.0": ["GHSA-live-only", "PYSEC-2026-1"],
  "npm|lodash|4.17.20": ["GHSA-agree", "GHSA-withdrawn"],
};
function osvStub() {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push(url);
    if (url.endsWith("/querybatch")) {
      const { queries } = JSON.parse(opts.body);
      const results = queries.map((q) => ({ vulns: (DB_AFFECTS[`${q.package.ecosystem}|${q.package.name.toLowerCase().replace(/_/g, "-")}|${q.version}`] || []).map((id) => ({ id, modified: "2026-12-01T00:00:00Z" })) }));
      return { ok: true, status: 200, json: async () => ({ results }) };
    }
    if (url.endsWith("/query")) {
      const q = JSON.parse(opts.body);
      const ids = DB_AFFECTS[`${q.package.ecosystem}|${q.package.name.toLowerCase().replace(/_/g, "-")}|${q.version}`] || [];
      return { ok: true, status: 200, json: async () => ({ vulns: ids.map((id) => DB[id]) }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { fetchFn, calls };
}

test("ecosystem aliases resolve to OSV names", () => {
  assert.equal(resolveEcosystem("pip"), "PyPI");
  assert.equal(resolveEcosystem("Composer"), "Packagist");
  assert.equal(resolveEcosystem("cobol"), undefined);
});

test("census lookup: codeigniter4 4.7.2 is a confirmed gap, with or without a v prefix", () => {
  assert.ok(censusHits("Packagist", "codeigniter4/framework", "v4.7.2").some((h) => h.confirmed));
  assert.equal(censusHits("Packagist", "codeigniter4/framework", "4.7.3").length, 0);
});

test("scan flags census drift, live-only drift, and agreeing advisories; drops aliases and withdrawn records", async () => {
  const { fetchFn } = osvStub();
  const r = await scanDependencies(
    [
      { ecosystem: "Packagist", package: "codeigniter4/framework", version: "v4.7.2" },
      { ecosystem: "PyPI", package: "Some_Pkg", version: "1.5.0" },
      { ecosystem: "npm", package: "lodash", version: "4.17.20" },
      { ecosystem: "npm", package: "react", version: "18.3.1" },
    ],
    { fetchFn },
  );
  assert.deepEqual(r.findings.map((f) => [f.id, f.drift]), [
    ["GHSA-2gr4-ppc7-7mhx", true],
    ["GHSA-live-only", true],
    ["GHSA-agree", false],
  ]);
  assert.equal(r.findings[0].census.confirmed, true);
  assert.equal(r.findings[1].census, null); // detected live, not in the census
  assert.equal(r.findings[1].patched, "2.0.0");
  assert.deepEqual(r.counts, { vulnerableDeps: 3, advisories: 3, drift: 2, confirmed: 1, critical: 1, high: 1 });
});

test("cache hits avoid network calls", async () => {
  const { fetchFn, calls } = osvStub();
  const store = new Map();
  const cache = { get: async (k) => store.get(k), set: async (k, v) => store.set(k, v) };
  const deps = [{ ecosystem: "npm", package: "lodash", version: "4.17.20" }];
  await scanDependencies(deps, { fetchFn, cache });
  const first = calls.length;
  await scanDependencies(deps, { fetchFn, cache });
  assert.equal(calls.length - first, 1); // only the querybatch call
});

test("when OSV is down, census findings still come through with a plain note", async () => {
  const down = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const r = await scanDependencies([{ ecosystem: "Packagist", package: "codeigniter4/framework", version: "4.7.2" }], { fetchFn: down });
  assert.equal(r.findings[0].id, "GHSA-2gr4-ppc7-7mhx");
  assert.equal(r.findings[0].drift, true);
  assert.match(r.errors[0], /HTTP 503/);
});

test("classify uses the machine events when the page has no separate displayed text", () => {
  const v = compactVuln({ id: "GHSA-x", affected: [{ package: { ecosystem: "npm", name: "a" }, ranges: [{ type: "SEMVER", events: [{ introduced: "1.0.0" }, { fixed: "1.2.0" }] }] }] });
  assert.equal(classify(v, { ecosystem: "npm", package: "a", version: "1.1.0" }).shownAffected, true);
});

test("checkOne and formatCheck: warning first, upgrade target, sources", async () => {
  const { fetchFn } = osvStub();
  const input = { ecosystem: "composer", package: "codeigniter4/framework", version: "4.7.2" };
  const text = formatCheck(input, await checkOne(input, { fetchFn }));
  assert.match(text, /WARNING: 1 advisory is in drift/);
  assert.match(text, /confirmed in the code/);
  assert.match(text, /Upgrade to 4\.7\.3/);
  assert.match(await checkOne({ ecosystem: "cobol", package: "x", version: "1" }).then((r) => r.error), /Unknown ecosystem/);
});

test("scanTexts detects file types, merges files and reports per source", async () => {
  const { fetchFn } = osvStub();
  const r = await scanTexts(
    [
      { name: "composer.lock", text: JSON.stringify({ "content-hash": "x", packages: [{ name: "codeigniter4/framework", version: "v4.7.2" }] }) },
      { name: "pasted text", text: "lodash@4.17.20\nlodash@4.17.20" },
    ],
    { fetchFn },
  );
  assert.equal(r.checked, 2);
  assert.deepEqual(r.sources.map((s) => s.kind), ["composer.lock", "list"]);
  assert.match(formatScan(r, "demo"), /1 of them are DRIFT|DRIFT/);
});

test("stored result stays under Jira's 32 KB property limit and expands back", async () => {
  const findings = Array.from({ length: 400 }, (_, i) => ({ ecosystem: "npm", package: `pkg-${i}`, version: "1.0.0", id: `GHSA-${i}`, severity: "high", displayed: "< 1.0.0", machine: "< 1.1.0", patched: "1.1.0", drift: i % 2 === 0, census: null }));
  const compact = compactResult({ checked: 400, findings, upgrades: [], counts: {}, errors: [] }, { origin: "test" });
  assert.ok(JSON.stringify(compact).length <= 30000);
  assert.ok(compact.more > 0);
  const back = expandResult(compact);
  assert.equal(back.findings[0].url, "https://github.com/advisories/GHSA-0");
});

test("remediation issue and comment are valid ADF with the drift warning", async () => {
  const { fetchFn } = osvStub();
  const r = await scanTexts([{ name: "list", text: "Packagist codeigniter4/framework 4.7.2" }], { fetchFn });
  const body = fixIssuePayload({ projectKey: "CLSD", issueTypeId: "10001", upgrade: r.upgrades[0], findings: r.findings, sourceKey: "CLSD-2" });
  assert.equal(body.fields.summary, "Upgrade codeigniter4/framework 4.7.2 → 4.7.3 (advisory page wrongly shows it as safe)");
  assert.ok(body.fields.labels.includes("severity-critical"));
  assert.ok(body.fields.description.content.some((n) => n.type === "panel"));
  const adf = commentAdf(r);
  assert.equal(adf.type, "doc");
  assert.ok(adf.content.some((n) => n.type === "table"));
});

test("census summary carries the published numbers", () => {
  const s = censusSummary();
  assert.match(s, /In 278 advisory-package records/);
  assert.match(s, /confirms 59 stale/);
});

test("a scan over the request budget reports pending advisories, and a repeat call finishes from the batch cache", async () => {
  const { fetchFn, calls } = osvStub();
  const store = new Map();
  const cache = {
    get: async (k) => store.get(k),
    set: async (k, v) => store.set(k, v),
    getMany: async (keys) => new Map(keys.filter((k) => store.has(k)).map((k) => [k, store.get(k)])),
    // Like Forge KVS: a batch naming one key twice is rejected as a whole.
    setMany: async (entries) => {
      if (new Set(entries.map(([k]) => k)).size !== entries.length) throw new Error("Duplicate key found in request");
      entries.forEach(([k, v]) => store.set(k, v));
    },
  };
  const deps = [
    { ecosystem: "Packagist", package: "codeigniter4/framework", version: "v4.7.2" },
    { ecosystem: "Packagist", package: "codeigniter4/framework", version: "4.7.2" },
    { ecosystem: "PyPI", package: "some-pkg", version: "1.5.0" },
    { ecosystem: "npm", package: "lodash", version: "4.17.20" },
  ];
  const first = await scanDependencies(deps, { fetchFn, cache, requestBudget: 1 });
  assert.ok(first.pending > 0, "budget of one request leaves advisories pending");
  assert.ok(first.errors.some((e) => e.includes("not inspected")));
  let r = first;
  for (let i = 0; i < 5 && r.pending; i++) r = await scanDependencies(deps, { fetchFn, cache, requestBudget: 1 });
  assert.equal(r.pending, 0);
  assert.equal(r.counts.drift, 3, "both spellings of codeigniter4 4.7.2 and some-pkg");
  const before = calls.length;
  const again = await scanDependencies(deps, { fetchFn, cache, requestBudget: 1 });
  assert.equal(again.pending, 0);
  assert.equal(calls.length - before, 1, "a warm cache costs only the querybatch call");
});
