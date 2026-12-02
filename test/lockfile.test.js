import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parsePackageLock, parseYarnLock, parsePnpmLock, parseRequirements, parsePipfileLock, parsePoetryLock, parseComposerLock,
  parseCargoLock, parseGemfileLock, parseGoMod, parseNugetLock, parsePlainList, detectKind, parseDependencies,
} from "../src/lockfile.js";

test("package-lock v3 and v1, workspace links skipped", () => {
  const v3 = JSON.stringify({ lockfileVersion: 3, packages: { "": { version: "1.0.0" }, "node_modules/@a/b": { version: "1.2.3" }, "node_modules/x/node_modules/y": { version: "2.0.0" }, "node_modules/ws": { link: true, version: "0.0.1" } } });
  assert.deepEqual(parsePackageLock(v3).map((d) => `${d.package}@${d.version}`), ["@a/b@1.2.3", "y@2.0.0"]);
  const v1 = JSON.stringify({ dependencies: { a: { version: "1.0.0", dependencies: { b: { version: "2.0.0" } } } } });
  assert.equal(parsePackageLock(v1).length, 2);
});

test("yarn.lock classic and berry", () => {
  const classic = `# yarn lockfile v1\n\n"@babel/core@^7.0.0", "@babel/core@^7.1.0":\n  version "7.24.0"\n  resolved "x"\n\nlodash@^4.17.0:\n  version "4.17.20"\n`;
  assert.deepEqual(parseYarnLock(classic).map((d) => `${d.package}@${d.version}`), ["@babel/core@7.24.0", "lodash@4.17.20"]);
  const berry = `__metadata:\n  version: 8\n\n"lodash@npm:^4.17.0":\n  version: 4.17.21\n  resolution: "lodash@npm:4.17.21"\n\n"app@workspace:.":\n  version: 0.0.0-use.local\n`;
  assert.deepEqual(parseYarnLock(berry).map((d) => `${d.package}@${d.version}`), ["lodash@4.17.21"]);
});

test("pnpm-lock v6 and v9 with peer suffixes", () => {
  const v6 = `lockfileVersion: '6.0'\npackages:\n  /lodash@4.17.20:\n    resolution: {}\n  /@scope/pkg@1.0.0(react@18.0.0):\n    resolution: {}\n`;
  assert.deepEqual(parsePnpmLock(v6).map((d) => `${d.package}@${d.version}`), ["lodash@4.17.20", "@scope/pkg@1.0.0"]);
  const v9 = `lockfileVersion: '9.0'\npackages:\n  lodash@4.17.21:\n    resolution: {}\nsnapshots:\n  lodash@4.17.21: {}\n`;
  assert.equal(parsePnpmLock(v9)[0].version, "4.17.21");
});

test("Python: requirements with hashes and markers, Pipfile.lock, poetry/uv", () => {
  const req = "Django==4.2.1 \\\n    --hash=sha256:abc\nrequests[socks]==2.31.0 ; python_version > '3.8'\nflask>=2\n";
  assert.deepEqual(parseRequirements(req).map((d) => `${d.package}@${d.version}`), ["Django@4.2.1", "requests@2.31.0"]);
  assert.equal(parsePipfileLock(JSON.stringify({ _meta: {}, default: { jinja2: { version: "==3.1.4" } }, develop: {} }))[0].version, "3.1.4");
  const uv = `version = 1\n[[package]]\nname = "me"\nversion = "0.1.0"\nsource = { editable = "." }\n\n[[package]]\nname = "langflow"\nversion = "1.8.3"\nsource = { registry = "https://pypi.org/simple" }\n`;
  assert.deepEqual(parsePoetryLock(uv).map((d) => d.package), ["langflow"]);
});

test("composer.lock (v-prefix, dev branches skipped), Cargo.lock, Gemfile.lock, go.mod, NuGet", () => {
  const composer = JSON.stringify({ "content-hash": "x", packages: [{ name: "codeigniter4/framework", version: "v4.7.2" }, { name: "a/b", version: "dev-main" }] });
  assert.deepEqual(parseComposerLock(composer), [{ ecosystem: "Packagist", package: "codeigniter4/framework", version: "4.7.2" }]);
  assert.equal(parseCargoLock(`version = 3\n\n[[package]]\nname = "ammonia"\nversion = "4.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`)[0].package, "ammonia");
  const gem = "GEM\n  remote: https://rubygems.org/\n  specs:\n    actionpack (3.0.7)\n      rack (~> 1.2)\n    nokogiri (1.15.4-arm64-darwin)\n\nPLATFORMS\n  ruby\n";
  assert.deepEqual(parseGemfileLock(gem).map((d) => `${d.package}@${d.version}`), ["actionpack@3.0.7", "nokogiri@1.15.4"]);
  const gomod = "module x\n\ngo 1.22\n\nrequire github.com/a/b v1.2.3\n\nrequire (\n\tgithub.com/c/d v0.4.0 // indirect\n)\n";
  assert.deepEqual(parseGoMod(gomod).map((d) => `${d.package}@${d.version}`), ["github.com/a/b@v1.2.3", "github.com/c/d@v0.4.0"]);
  const nuget = JSON.stringify({ version: 1, dependencies: { "net8.0": { Csla: { type: "Direct", resolved: "7.0.6" }, Mine: { type: "Project" } } } });
  assert.deepEqual(parseNugetLock(nuget).map((d) => d.package), ["Csla"]);
});

test("plain list accepts ecosystem lines and npm name@version", () => {
  assert.deepEqual(parsePlainList("# comment\nPackagist codeigniter4/framework 4.7.2\n@scope/x@1.0.0"), [
    { ecosystem: "Packagist", package: "codeigniter4/framework", version: "4.7.2" },
    { ecosystem: "npm", package: "@scope/x", version: "1.0.0" },
  ]);
});

test("file type is detected from the name or the contents", () => {
  assert.equal(detectKind("", "uv.lock"), "poetry.lock");
  assert.equal(detectKind("", "requirements-dev.txt"), "requirements.txt");
  assert.equal(detectKind('{"lockfileVersion": 3, "packages": {}}'), "package-lock.json");
  assert.equal(detectKind('{"content-hash": "x", "packages": []}'), "composer.lock");
  assert.equal(detectKind("# yarn lockfile v1\n"), "yarn.lock");
  assert.equal(detectKind("[[package]]\nname = \"a\"\nchecksum = \"x\""), "Cargo.lock");
  assert.equal(detectKind("GEM\n  specs:\n"), "Gemfile.lock");
  assert.equal(detectKind("module a\nrequire b v1.0.0\n"), "go.mod");
  assert.equal(detectKind("django==4.2\n"), "requirements.txt");
  assert.equal(detectKind("lodash@4.17.20"), "list");
});

test("parseDependencies removes duplicates and reports bad JSON plainly", () => {
  assert.equal(parseDependencies("auto", "a@1.0.0\na@1.0.0").deps.length, 1);
  assert.match(parseDependencies("composer.lock", "{not json").error, /Could not read the file as composer.lock/);
});
