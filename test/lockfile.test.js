import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDependencies } from "../src/lockfile.js";
import { scanLockfile } from "../src/check.js";

test("package-lock v3 uses nested node_modules paths", () => {
  const text = JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "app" },
    "node_modules/qs": { version: "6.15.4" }, "node_modules/a/node_modules/@scope/b": { version: "1.0.0" } } });
  const { deps } = parseDependencies("package-lock.json", text);
  assert.deepEqual(deps.map((d) => `${d.package}@${d.version}`), ["qs@6.15.4", "@scope/b@1.0.0"]);
});

test("requirements.txt keeps only pinned lines, strips extras and markers", () => {
  const { deps } = parseDependencies("requirements.txt", "flask>=2\nrequests[socks]==2.31.0 ; python_version>'3'\n# c\nDjango==4.2.1  # pin\n");
  assert.deepEqual(deps.map((d) => `${d.package}==${d.version}`), ["requests==2.31.0", "Django==4.2.1"]);
});

test("composer.lock strips a leading v; Cargo.lock blocks are read", () => {
  assert.equal(parseDependencies("composer.lock", JSON.stringify({ packages: [{ name: "codeigniter4/framework", version: "v4.7.2" }] })).deps[0].version, "4.7.2");
  const cargo = '[[package]]\nname = "ammonia"\nversion = "4.1.1"\n\n[[package]]\nname = "serde"\nversion = "1.0.0"\n';
  assert.equal(parseDependencies("Cargo.lock", cargo).deps.length, 2);
});

test("broken JSON gives a readable error, not a crash", () => {
  assert.match(parseDependencies("package-lock.json", "{nope").error, /Could not read/);
});

test("scan finds the codeigniter census gap in a composer.lock", () => {
  const r = scanLockfile("composer.lock", JSON.stringify({ packages: [{ name: "codeigniter4/framework", version: "v4.7.2" }, { name: "x/y", version: "1.0" }] }));
  assert.equal(r.checked, 2);
  assert.equal(r.findings[0].ghsa, "GHSA-2gr4-ppc7-7mhx");
  assert.equal(r.findings[0].status, "confirmed");
});
