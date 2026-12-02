// Parse common lockfiles into [{ ecosystem, package, version }] so a whole project can be checked at once.
// Only exact, resolved versions are returned; ranges in manifests (package.json, pyproject) are skipped on purpose.

/** npm package-lock.json (lockfileVersion 2/3 "packages", or v1 "dependencies"). */
export function parsePackageLock(text) {
  const lock = JSON.parse(text);
  const out = [];
  if (lock.packages) {
    for (const [path, info] of Object.entries(lock.packages)) {
      if (!path || !info || !info.version) continue; // "" is the root project
      const name = info.name || path.split("node_modules/").pop();
      out.push({ ecosystem: "npm", package: name, version: info.version });
    }
  } else if (lock.dependencies) {
    const walk = (deps) => {
      for (const [name, info] of Object.entries(deps || {})) {
        if (info && info.version) out.push({ ecosystem: "npm", package: name, version: info.version });
        walk(info && info.dependencies);
      }
    };
    walk(lock.dependencies);
  }
  return out;
}

/** pip requirements.txt: only pinned lines `name==version` (extras and markers are stripped). */
export function parseRequirements(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split("#")[0].split(";")[0].trim();
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*==\s*([A-Za-z0-9.+!_-]+)$/);
    if (m) out.push({ ecosystem: "PyPI", package: m[1], version: m[3] });
  }
  return out;
}

/** composer.lock: packages and packages-dev. */
export function parseComposerLock(text) {
  const lock = JSON.parse(text);
  return [...(lock.packages || []), ...(lock["packages-dev"] || [])]
    .filter((p) => p.name && p.version)
    .map((p) => ({ ecosystem: "Packagist", package: p.name, version: String(p.version).replace(/^v/, "") }));
}

/** Cargo.lock: [[package]] blocks with name and version. */
export function parseCargoLock(text) {
  const out = [];
  for (const block of text.split("[[package]]").slice(1)) {
    const name = block.match(/^\s*name\s*=\s*"([^"]+)"/m);
    const version = block.match(/^\s*version\s*=\s*"([^"]+)"/m);
    if (name && version) out.push({ ecosystem: "crates.io", package: name[1], version: version[1] });
  }
  return out;
}

/** Plain list, one `ecosystem package version` or `package@version` (npm) per line. */
export function parsePlainList(text, defaultEcosystem = "npm") {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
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
  "requirements.txt": parseRequirements,
  "composer.lock": parseComposerLock,
  "Cargo.lock": parseCargoLock,
  list: parsePlainList,
};

/** Parse with the chosen parser; returns { deps, error }. Duplicates are removed. */
export function parseDependencies(kind, text) {
  const parser = PARSERS[kind];
  if (!parser) return { deps: [], error: `Unknown file type "${kind}".` };
  try {
    const seen = new Set();
    const deps = parser(text).filter((d) => {
      const k = `${d.ecosystem}|${d.package}|${d.version}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return { deps, error: null };
  } catch (e) {
    return { deps: [], error: `Could not read the file as ${kind}: ${e.message}` };
  }
}
