import { test } from "node:test";
import assert from "node:assert/strict";
import { censusHits, checkPackage, resolveEcosystem, liveAdvisories, censusSummary } from "../src/check.js";

test("resolves ecosystem aliases", () => {
  assert.equal(resolveEcosystem("pip").census, "PyPI");
  assert.equal(resolveEcosystem("Composer").api, "composer");
  assert.equal(resolveEcosystem("cobol"), undefined);
});

test("finds a confirmed census gap (codeigniter4 4.7.2), with and without the Go-style v prefix", () => {
  const hits = censusHits("Packagist", "codeigniter4/framework", "4.7.2");
  assert.ok(hits.some((h) => h.ghsa === "GHSA-2gr4-ppc7-7mhx" && h.confirmed));
  assert.ok(censusHits("Packagist", "codeigniter4/framework", "v4.7.2").length > 0);
  assert.equal(censusHits("Packagist", "codeigniter4/framework", "4.7.3").length, 0);
});

test("PyPI names are normalised (PEP 503)", () => {
  const entries = [{ ecosystem: "PyPI", package: "Praison_AI", gap: ["1.0"] }];
  assert.equal(censusHits("PyPI", "praison-ai", "1.0", entries).length, 1);
});

test("live check builds the right URL and keeps only this package", async () => {
  let seen;
  const fake = async (url) => {
    seen = url;
    return { ok: true, status: 200, json: async () => [
      { ghsa_id: "GHSA-x", severity: "high", summary: "s", html_url: "u",
        vulnerabilities: [{ package: { name: "other" } }, { package: { name: "qs" }, vulnerable_version_range: "< 6.15.5", first_patched_version: "6.15.5" }] },
    ] };
  };
  const r = await liveAdvisories("npm", "qs", "6.15.4", fake);
  assert.match(seen, /ecosystem=npm/);
  assert.match(seen, /affects=qs%406\.15\.4/);
  assert.equal(r.advisories[0].patched, "6.15.5");
});

test("report warns on a census hit and reports API failures plainly", async () => {
  const down = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const text = await checkPackage({ ecosystem: "composer", package: "codeigniter4/framework", version: "4.7.2" }, { fetchFn: down });
  assert.match(text, /WARNING/);
  assert.match(text, /GHSA-2gr4-ppc7-7mhx/);
  assert.match(text, /HTTP 503/);
});

test("unknown ecosystem and missing input give guidance, not an error", async () => {
  assert.match(await checkPackage({ ecosystem: "cobol", package: "x", version: "1" }), /Unknown ecosystem/);
  assert.match(await checkPackage({ ecosystem: "npm", package: "", version: "" }), /package name and a version/);
});

test("summary matches the published census numbers", () => {
  const s = censusSummary();
  assert.match(s, /278 advisory-package records/);
  assert.match(s, /confirms 59 stale/);
});
