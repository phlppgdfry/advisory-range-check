import { test } from "node:test";
import assert from "node:assert/strict";
import { compareVersions, satisfiesRange, satisfiesEvents } from "../src/version.js";
import { CENSUS_ENTRIES } from "../src/census.js";

test("semver, pre-releases and Go v-prefixes order correctly", () => {
  assert.equal(compareVersions("1.2.3", "1.2.10"), -1);
  assert.equal(compareVersions("v1.23.0", "1.23.0", "Go"), 0);
  assert.equal(compareVersions("5.0.0-RC1", "5.0.0", "Packagist"), -1);
  assert.equal(compareVersions("11.0.0-next.9", "11.0.0-next.10"), -1);
  assert.equal(compareVersions("1.32.0-alpha.0", "1.32.0-beta.1", "Go"), -1);
  assert.equal(compareVersions("0.0.0-20210101120000-abcdef123456", "0.0.1", "Go"), -1);
});

test("ecosystem-specific post releases: PEP 440 .postN, Composer -pN, RubyGems .rcN", () => {
  assert.equal(compareVersions("1.5.0.post1", "1.5.0", "PyPI"), 1);
  assert.equal(compareVersions("1.0rc1", "1.0", "PyPI"), -1);
  assert.equal(compareVersions("1.0.dev1", "1.0a1", "PyPI"), -1);
  assert.equal(compareVersions("2.4.0-p1", "2.4.0", "Packagist"), 1);
  assert.equal(compareVersions("0.31.0.rc1", "0.31.0", "RubyGems"), -1);
  assert.equal(compareVersions("4.0.5.1", "4.0.5", "Packagist"), 1);
});

test("GitHub range strings", () => {
  assert.equal(satisfiesRange("4.7.2", "< 4.7.2", "Packagist"), false);
  assert.equal(satisfiesRange("4.7.2", ">= 0, < 4.7.3", "Packagist"), true);
  assert.equal(satisfiesRange("1.2.3", "= 1.2.3"), true);
  assert.equal(satisfiesRange("1.2.3", ""), null);
  assert.equal(satisfiesRange("not-a-version", "< 1.0"), null);
});

test("OSV events: introduced/fixed/last_affected, several intervals", () => {
  const ev = [{ introduced: "0" }, { fixed: "1.2.0" }, { introduced: "2.0.0" }, { last_affected: "2.3.0" }];
  assert.equal(satisfiesEvents("1.1.9", ev), true);
  assert.equal(satisfiesEvents("1.5.0", ev), false);
  assert.equal(satisfiesEvents("2.3.0", ev), true);
  assert.equal(satisfiesEvents("2.3.1", ev), false);
});

test("every census gap release is outside the displayed range and inside the machine range (1,892 releases)", () => {
  let checked = 0;
  for (const e of CENSUS_ENTRIES) {
    const shown = e.displayed.split("||").map((s) => s.trim()).filter(Boolean);
    const machine = e.machine.split("||").map((s) => s.trim()).filter(Boolean);
    for (const g of e.gap) {
      assert.ok(shown.every((r) => satisfiesRange(g, r, e.ecosystem) === false), `${e.ghsa} ${g} should be outside "${e.displayed}"`);
      assert.ok(machine.some((r) => satisfiesRange(g, r, e.ecosystem) === true), `${e.ghsa} ${g} should be inside "${e.machine}"`);
      checked++;
    }
  }
  assert.ok(checked > 1800);
});
