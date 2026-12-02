// Parse common lockfiles into [{ ecosystem, package, version }] so a whole project can be checked at once.
// Only exact, resolved versions are returned; ranges in manifests (package.json, pyproject) are skipped on purpose.
// Ecosystem names are the OSV / census names: npm, PyPI, RubyGems, Packagist, NuGet, Go, crates.io.

/** npm package-lock.json / npm-shrinkwrap.json (lockfileVersion 2/3 "packages", or v1 "dependencies"). */
export function parsePackageLock(text) {
  const lock = JSON.parse(text);
  const out = [];
  if (lock.packages) {
    for (const [path, info] of Object.entries(lock.packages)) {
      if (!path || !info || !info.version || info.link) continue; // "" is the root project; links are workspaces
      const name = info.name || path.split("node_modules/").pop();
      out.push({ ecosystem: "npm", package: name, version: info.version });
    }
  } else if (lock.dependencies) {
    const walk = (deps) => {
      for (const [name, info] of Object.entries(deps || {})) {
        if (info && info.version && !String(info.version).startsWith("file:")) out.push({ ecosystem: "npm", package: name, version: info.version });
        walk(info && info.dependencies);
      }
    };
    walk(lock.dependencies);
  }
  return out;
}

/** yarn.lock, classic (v1) and Berry (v2+). */
export function parseYarnLock(text) {
  const out = [];
  let names = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line) && line.trimEnd().endsWith(":")) {
      // Header: one or more specs, e.g. `"@babel/core@^7.0.0", "@babel/core@^7.1.0":` or `lodash@npm:^4.17.0:`
      names = line
        .slice(0, -1)
        .split(",")
        .map((s) => s.trim().replace(/^"|"$/g, ""))
        .filter((s) => !s.includes("@workspace:") && !s.includes("@patch:") && s !== "__metadata")
        .map((spec) => spec.slice(0, spec.lastIndexOf("@") > 0 ? spec.lastIndexOf("@") : spec.length));
      continue;
    }
    const m = line.match(/^\s+version:?\s+"?([^"\s]+)"?\s*$/);
    if (m && names.length) {
      out.push({ ecosystem: "npm", package: names[0], version: m[1] });
      names = [];
    }
  }
  return out;
}

/** pnpm-lock.yaml (v5 "/name/1.2.3", v6 "/name@1.2.3", v9 "name@1.2.3"; peer suffixes in parentheses are ignored). */
export function parsePnpmLock(text) {
  const out = [];
  let inPackages = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) inPackages = /^(packages|snapshots):\s*$/.test(line);
    if (!inPackages) continue;
    const m = line.match(/^ {2}['"]?\/?((?:@[^/@\s'"]+\/)?[^/@\s'"(]+)[@/](\d[^:('"\s_]*)/);
    if (m) out.push({ ecosystem: "npm", package: m[1], version: m[2] });
  }
  return out;
}

/** pip requirements.txt: only pinned lines `name==version` (extras, markers, hashes and line continuations are stripped). */
export function parseRequirements(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split("#")[0].split(";")[0].replace(/\\\s*$/, "").replace(/\s--hash=\S+/g, "").trim();
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*===?\s*([A-Za-z0-9.+!_-]+)$/);
    if (m) out.push({ ecosystem: "PyPI", package: m[1], version: m[3] });
  }
  return out;
}

/** Pipfile.lock: "default" and "develop" sections with "version": "==1.2.3". */
export function parsePipfileLock(text) {
  const lock = JSON.parse(text);
  const out = [];
  for (const section of ["default", "develop"]) {
    for (const [name, info] of Object.entries(lock[section] || {})) {
      const v = String(info?.version || "").replace(/^==/, "");
      if (v) out.push({ ecosystem: "PyPI", package: name, version: v });
    }
  }
  return out;
}

/** TOML lockfiles with [[package]] blocks: Cargo.lock, poetry.lock, uv.lock, pdm.lock. */
function parseTomlPackages(text, ecosystem) {
  const out = [];
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const body = block.split(/^\[(?!\[package\.)/m)[0];
    const name = body.match(/^\s*name\s*=\s*"([^"]+)"/m);
    const version = body.match(/^\s*version\s*=\s*"([^"]+)"/m);
    // uv.lock lists the project itself as editable/virtual: not a published package.
    if (/source\s*=\s*\{\s*(editable|virtual|path|directory)\s*=/.test(body)) continue;
    if (name && version) out.push({ ecosystem, package: name[1], version: version[1] });
  }
  return out;
}
export const parseCargoLock = (text) => parseTomlPackages(text, "crates.io");
export const parsePoetryLock = (text) => parseTomlPackages(text, "PyPI");

/** composer.lock: packages and packages-dev. */
export function parseComposerLock(text) {
  const lock = JSON.parse(text);
  return [...(lock.packages || []), ...(lock["packages-dev"] || [])]
    .filter((p) => p.name && p.version && !String(p.version).startsWith("dev-"))
    .map((p) => ({ ecosystem: "Packagist", package: p.name, version: String(p.version).replace(/^v/, "") }));
}

/** Gemfile.lock: the "specs:" lists under GEM sections, `    name (1.2.3)` or with a platform `(1.2.3-x86_64-linux)`. */
export function parseGemfileLock(text) {
  const out = [];
  let inGem = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) inGem = line.trim() === "GEM";
    if (!inGem) continue;
    const m = line.match(/^ {4}([A-Za-z0-9._-]+) \(([^)\s]+)\)\s*$/);
    if (m) out.push({ ecosystem: "RubyGems", package: m[1], version: m[2].replace(/-(x86|x64|arm|aarch|universal|java|mingw|mswin|darwin|linux).*$/, "") });
  }
  return out;
}

/** go.mod: `require` lines and blocks. Versions keep their "v" prefix (OSV accepts both forms). */
export function parseGoMod(text) {
  const out = [];
  let inRequire = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split("//")[0].trim();
    if (/^require\s*\($/.test(line)) { inRequire = true; continue; }
    if (inRequire && line === ")") { inRequire = false; continue; }
    const m = inRequire ? line.match(/^(\S+)\s+(v\S+)$/) : line.match(/^require\s+(\S+)\s+(v\S+)$/);
    if (m) out.push({ ecosystem: "Go", package: m[1], version: m[2] });
  }
  return out;
}

/** NuGet packages.lock.json: dependencies per target framework, with "resolved" versions. */
export function parseNugetLock(text) {
  const lock = JSON.parse(text);
  const out = [];
  for (const deps of Object.values(lock.dependencies || {})) {
    for (const [name, info] of Object.entries(deps || {})) {
      if (info?.resolved && info.type !== "Project") out.push({ ecosystem: "NuGet", package: name, version: info.resolved });
    }
  }
  return out;
}

/** Plain list, one `ecosystem package version` or `package@version` (npm) per line. */
export function parsePlainList(text, defaultEcosystem = "npm") {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 3) out.push({ ecosystem: parts[0], package: parts[1], version: parts[2] });
    else {
      const at = line.lastIndexOf("@");
      if (at > 0) out.push({ ecosystem: defaultEcosystem, package: line.slice(0, at), version: line.slice(at + 1) });
    }
  }
  return out;
}

export const PARSERS = {
  "package-lock.json": parsePackageLock,
  "yarn.lock": parseYarnLock,
  "pnpm-lock.yaml": parsePnpmLock,
  "requirements.txt": parseRequirements,
  "Pipfile.lock": parsePipfileLock,
  "poetry.lock": parsePoetryLock,
  "composer.lock": parseComposerLock,
  "Cargo.lock": parseCargoLock,
  "Gemfile.lock": parseGemfileLock,
  "go.mod": parseGoMod,
  "packages.lock.json": parseNugetLock,
  list: parsePlainList,
};

// File names a repository scan looks for, mapped to their parser.
export const LOCKFILE_NAMES = {
  "package-lock.json": "package-lock.json",
  "npm-shrinkwrap.json": "package-lock.json",
  "yarn.lock": "yarn.lock",
  "pnpm-lock.yaml": "pnpm-lock.yaml",
  "requirements.txt": "requirements.txt",
  "Pipfile.lock": "Pipfile.lock",
  "poetry.lock": "poetry.lock",
  "uv.lock": "poetry.lock",
  "pdm.lock": "poetry.lock",
  "composer.lock": "composer.lock",
  "Cargo.lock": "Cargo.lock",
  "Gemfile.lock": "Gemfile.lock",
  "go.mod": "go.mod",
  "packages.lock.json": "packages.lock.json",
};

/**
 * Work out the file type from its name (when known) or its contents.
 * Returns a key of PARSERS; "list" is the fallback.
 */
export function detectKind(text, filename = "") {
  const base = String(filename).split("/").pop();
  if (LOCKFILE_NAMES[base]) return LOCKFILE_NAMES[base];
  if (/^requirements.*\.txt$/i.test(base)) return "requirements.txt";
  const t = String(text || "").trimStart();
  if (t.startsWith("{")) {
    if (/"lockfileVersion"\s*:/.test(t)) return "package-lock.json";
    if (/"content-hash"\s*:/.test(t) && /"packages"\s*:\s*\[/.test(t)) return "composer.lock";
    if (/"_meta"\s*:/.test(t) && /"default"\s*:/.test(t)) return "Pipfile.lock";
    if (/"resolved"\s*:/.test(t) && /"dependencies"\s*:/.test(t)) return "packages.lock.json";
  }
  if (/^# yarn lockfile v1/m.test(t) || /^__metadata:/m.test(t)) return "yarn.lock";
  if (/^lockfileVersion:/m.test(t)) return "pnpm-lock.yaml";
  if (/^\[\[package\]\]/m.test(t)) return /crates\.io-index|^checksum = /m.test(t) ? "Cargo.lock" : "poetry.lock";
  if (/^GEM\s*$/m.test(t) && /^\s+specs:/m.test(t)) return "Gemfile.lock";
  if (/^module\s+\S+/m.test(t) && /^require\b/m.test(t)) return "go.mod";
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*(\[[^\]]*\])?\s*==/m.test(t)) return "requirements.txt";
  return "list";
}

/** Human label for a detected kind, used in the UI. */
export const KIND_LABELS = {
  "package-lock.json": "npm (package-lock.json)", "yarn.lock": "npm (yarn.lock)", "pnpm-lock.yaml": "npm (pnpm-lock.yaml)",
  "requirements.txt": "PyPI (requirements.txt)", "Pipfile.lock": "PyPI (Pipfile.lock)", "poetry.lock": "PyPI (poetry/uv lock)",
  "composer.lock": "Packagist (composer.lock)", "Cargo.lock": "crates.io (Cargo.lock)", "Gemfile.lock": "RubyGems (Gemfile.lock)",
  "go.mod": "Go (go.mod)", "packages.lock.json": "NuGet (packages.lock.json)", list: "plain list",
};

/** Parse with the chosen parser ("auto" detects it); returns { deps, kind, error }. Duplicates are removed. */
export function parseDependencies(kind, text, filename = "") {
  const k = !kind || kind === "auto" ? detectKind(text, filename) : kind;
  const parser = PARSERS[k];
  if (!parser) return { deps: [], kind: k, error: `Unknown file type "${k}".` };
  try {
    const seen = new Set();
    const deps = parser(text).filter((d) => {
      const key = `${d.ecosystem}|${d.package}|${d.version}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { deps, kind: k, error: null };
  } catch (e) {
    return { deps: [], kind: k, error: `Could not read the file as ${k}: ${e.message}` };
  }
}
