import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRepoUrl, fetchLockfiles } from "../src/repo.js";

test("repository URLs on Bitbucket, GitHub and GitLab", () => {
  assert.deepEqual(parseRepoUrl("https://bitbucket.org/acme/shop/src/main/backend/"), { host: "bitbucket.org", owner: "acme", repo: "shop", ref: "main", path: "backend", label: "bitbucket.org/acme/shop" });
  assert.equal(parseRepoUrl("github.com/phlppgdfry/advisory-range-check/tree/master/demo").path, "demo");
  assert.equal(parseRepoUrl("https://github.com/o/r.git").ref, "HEAD");
  assert.equal(parseRepoUrl("https://github.com/o/r/blob/main/app/package-lock.json").path, "app");
  const gl = parseRepoUrl("https://gitlab.com/group/sub/project/-/tree/dev/api");
  assert.deepEqual([gl.owner, gl.repo, gl.ref, gl.path], ["group/sub", "project", "dev", "api"]);
});

test("unsupported hosts and odd characters are refused", () => {
  assert.ok(parseRepoUrl("https://evil.example.com/a/b").error);
  assert.ok(parseRepoUrl("https://github.com/a/b/tree/main/..%00$(x)").error);
  assert.ok(parseRepoUrl("").error);
});

test("Bitbucket: one listing call, then the listed lockfiles at their commit", async () => {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    if (url.includes("?pagelen")) {
      return { ok: true, status: 200, json: async () => ({ values: [
        { type: "commit_file", path: "composer.lock", links: { self: { href: "https://api.bitbucket.org/2.0/repositories/acme/shop/src/abc/composer.lock" } } },
        { type: "commit_file", path: "README.md", links: { self: { href: "x" } } },
      ] }) };
    }
    return { ok: true, status: 200, text: async () => '{"packages":[]}' };
  };
  const r = await fetchLockfiles(parseRepoUrl("bitbucket.org/acme/shop"), fetchFn);
  assert.deepEqual(r.files.map((f) => f.name), ["composer.lock"]);
  assert.equal(urls.length, 2);
});

test("GitHub: raw files only; a private or empty repo gives a clear message", async () => {
  const fetchFn = async (url) => (url.endsWith("/go.mod") ? { ok: true, status: 200, text: async () => "module x\nrequire a v1.0.0\n" } : { ok: false, status: 404, text: async () => "" });
  const r = await fetchLockfiles(parseRepoUrl("github.com/o/r"), fetchFn);
  assert.deepEqual(r.files.map((f) => f.name), ["go.mod"]);
  const none = await fetchLockfiles(parseRepoUrl("github.com/o/empty"), async () => ({ ok: false, status: 404, text: async () => "" }));
  assert.match(none.error, /No lockfile found/);
});
