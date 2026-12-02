// Version comparison and range evaluation across the seven ecosystems the app supports.
//
// Why this exists: a GitHub advisory shows its affected versions as a string such as "< 4.7.2" or
// ">= 1.0.0, < 1.2.3". To decide live whether the advisory PAGE calls a version affected, the app must
// evaluate that string itself. The machine range (what Dependabot and OSV use) is evaluated by OSV.dev.
//
// The comparator is deliberately tolerant: it understands semver (npm, Go, crates.io, NuGet),
// PEP 440 (PyPI: a/b/rc/dev/post), RubyGems (1.2.0.rc1) and Composer (-p1 patch releases).
// When a version cannot be parsed, functions return `null` ("unknown") and the caller must not flag it.
// The test suite checks this file against every one of the 278 census records.

// Rank of a qualifier word relative to the plain release (rank 0).
// Negative ranks are pre-releases, positive ranks are post-releases.
const QUALIFIER_RANK = {
  dev: -5, snapshot: -5,
  alpha: -4, a: -4, preview: -4, pre: -4, next: -4, ea: -4, m: -4, milestone: -4,
  beta: -3, b: -3,
  rc: -2, c: -2, cr: -2,
  ga: 0, gm: 0, final: 0, release: 0,
  post: 1, p: 1, pl: 1, patch: 1, r: 1, rev: 1, sp: 1,
};

/**
 * Parse a version into { release: number[], qual: [rank, number][] } or null when unparseable.
 * `ecosystem` uses the app's census names: npm, PyPI, RubyGems, Packagist, NuGet, Go, crates.io.
 */
export function parseVersion(raw, ecosystem = "npm") {
  let v = String(raw ?? "").trim().replace(/^[vV](?=\d)/, "");
  if (!v) return null;
  v = v.replace(/\+incompatible$/, "");
  // Build metadata (semver "+build", PEP 440 local "+ubuntu1") never changes precedence.
  v = v.split("+")[0];
  if (ecosystem === "PyPI") v = v.toLowerCase();

  // Split the main dotted part from a dash suffix. In PyPI a dash is just a separator ("1.0-post1").
  let main = v;
  let suffix = "";
  const dash = v.indexOf("-");
  if (dash > 0 && ecosystem !== "PyPI") {
    main = v.slice(0, dash);
    suffix = v.slice(dash + 1);
  }

  // Tokens: runs of digits or runs of letters; separators (. _ -) are dropped.
  const tokens = (s) => (s.match(/[0-9]+|[A-Za-z]+/g) || []).map((t) => (/^\d+$/.test(t) ? Number(t) : t.toLowerCase()));
  const mainTokens = tokens(main);
  if (!mainTokens.length || typeof mainTokens[0] !== "number") return null;

  const release = [];
  const qual = [];
  let i = 0;
  while (i < mainTokens.length && typeof mainTokens[i] === "number") release.push(mainTokens[i++]);
  // Letters inside the main part: PEP 440 "1.0rc1", RubyGems "0.31.0.rc1", "1.5.0.post1".
  const rest = [...mainTokens.slice(i), ...tokens(suffix)];
  const suffixIsNumericOnly = suffix && /^[0-9.]+$/.test(suffix);
  if (suffixIsNumericOnly && i === mainTokens.length) {
    // Semver pre-release made only of numbers (Go pseudo-versions "v0.0.0-2021...-abc" start like this).
    qual.push([-6, ...rest]);
  } else {
    let j = 0;
    while (j < rest.length) {
      const t = rest[j];
      if (typeof t === "number") {
        // A number with no word before it: attach to the previous qualifier, or treat as pre-release.
        if (qual.length) qual[qual.length - 1].push(t);
        else qual.push([-6, t]);
        j++;
        continue;
      }
      let rank = QUALIFIER_RANK[t];
      if (rank === undefined) {
        // Unknown word: semver treats any suffix as a pre-release. A Go pseudo-version hash lands here too.
        rank = -6;
      }
      // Composer "-p1" and "-patch1" are patch releases after the release (Magento 2.4.0-p1 > 2.4.0).
      // In semver ecosystems "-p1" would be a pre-release, so only Composer and PyPI get post-release words.
      if (rank > 0 && !(ecosystem === "Packagist" || ecosystem === "PyPI" || ecosystem === "RubyGems")) rank = -6;
      qual.push([rank]);
      j++;
    }
  }
  return { release, qual };
}

function cmpArrays(a, b) {
  const n = Math.max(a.length, b.length);
  for (let k = 0; k < n; k++) {
    const x = a[k] ?? 0;
    const y = b[k] ?? 0;
    if (typeof x === "number" && typeof y === "number") {
      if (x !== y) return x < y ? -1 : 1;
    } else {
      const xs = String(x);
      const ys = String(y);
      if (xs !== ys) return xs < ys ? -1 : 1;
    }
  }
  return 0;
}

/** Compare two versions: -1, 0, 1, or null when either cannot be parsed. */
export function compareVersions(a, b, ecosystem = "npm") {
  const x = typeof a === "object" && a ? a : parseVersion(a, ecosystem);
  const y = typeof b === "object" && b ? b : parseVersion(b, ecosystem);
  if (!x || !y) return null;
  const r = cmpArrays(x.release, y.release);
  if (r) return r;
  const n = Math.max(x.qual.length, y.qual.length);
  for (let k = 0; k < n; k++) {
    // A missing qualifier is the plain release: rank 0.
    const c = cmpArrays(x.qual[k] || [0], y.qual[k] || [0]);
    if (c) return c;
  }
  return 0;
}

/**
 * Does `version` satisfy a GitHub-style range string such as "< 4.7.2", ">= 1.0, < 2.0" or "= 1.2.3"?
 * Returns true/false, or null when the range or the version cannot be evaluated.
 * An empty range string returns null (nothing is displayed, so nothing can be said).
 */
export function satisfiesRange(version, range, ecosystem = "npm") {
  const r = String(range ?? "").trim();
  if (!r) return null;
  const v = parseVersion(version, ecosystem);
  if (!v) return null;
  for (const part of r.split(",")) {
    const m = part.trim().match(/^(<=|>=|<|>|=|==)?\s*(\S+)$/);
    if (!m) return null;
    const op = m[1] || "=";
    const c = compareVersions(v, m[2], ecosystem);
    if (c === null) return null;
    const ok = op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : op === ">=" ? c >= 0 : c === 0;
    if (!ok) return false;
  }
  return true;
}

/**
 * Evaluate OSV range events ({introduced}, {fixed}, {last_affected}) for one version.
 * Used when an advisory has no separate displayed string: then the page shows the machine range.
 */
export function satisfiesEvents(version, events, ecosystem = "npm") {
  if (!Array.isArray(events) || !events.length) return null;
  let affected = false;
  let unknown = false;
  // OSV events are evaluated in version order; sort a copy by version to be safe.
  const ver = (e) => e.introduced ?? e.fixed ?? e.last_affected ?? e.limit;
  const sorted = [...events].sort((a, b) => {
    const av = ver(a) === "0" ? "0" : ver(a);
    const bv = ver(b) === "0" ? "0" : ver(b);
    return compareVersions(av, bv, ecosystem) ?? 0;
  });
  for (const e of sorted) {
    if (e.introduced !== undefined) {
      const c = e.introduced === "0" ? 1 : compareVersions(version, e.introduced, ecosystem);
      if (c === null) unknown = true;
      else if (c >= 0) affected = true;
    } else if (e.fixed !== undefined) {
      const c = compareVersions(version, e.fixed, ecosystem);
      if (c === null) unknown = true;
      else if (c >= 0) affected = false;
    } else if (e.last_affected !== undefined) {
      const c = compareVersions(version, e.last_affected, ecosystem);
      if (c === null) unknown = true;
      else if (c > 0) affected = false;
    }
  }
  return unknown ? null : affected;
}
