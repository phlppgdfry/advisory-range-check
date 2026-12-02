// Read lockfiles straight from a public repository on Bitbucket Cloud, GitHub or GitLab.
//
// Only raw-file endpoints are used for GitHub and GitLab (no REST API), because unauthenticated REST calls
// share a small per-IP rate limit and Forge egress IPs are shared between apps. Bitbucket lists the folder
// once through its API and then reads each lockfile at the exact commit it listed.

import { LOCKFILE_NAMES } from "./lockfile.js";

const MAX_FILE_BYTES = 3_000_000;
const MAX_FILES = 6;
// Characters allowed in owner, repository, branch and path segments. Anything else is refused.
const SAFE = /^[A-Za-z0-9._\-~%+@/]+$/;

/**
 * Parse a repository URL. Accepted shapes (with or without https://, trailing slash or .git):
 *   bitbucket.org/<workspace>/<repo>[/src/<ref>/<path>]
 *   github.com/<owner>/<repo>[/tree/<ref>/<path>]
 *   gitlab.com/<group>[/<subgroup>…]/<project>[/-/tree/<ref>/<path>]
 * Returns { host, owner, repo, ref, path, label } or { error }.
 */
export function parseRepoUrl(input) {
  let s = String(input || "").trim();
  if (!s) return { error: "Enter a repository URL." };
  s = s.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  const [hostRaw, ...rest] = s.split("/");
  const host = hostRaw.toLowerCase();
  const fail = { error: "Use a public bitbucket.org, github.com or gitlab.com repository URL." };
  if (!rest.every((p) => p && SAFE.test(p))) return fail;

  if (host === "bitbucket.org" || host === "github.com") {
    if (rest.length < 2) return fail;
    const [owner, repo, kind, ref, ...path] = rest;
    const marker = host === "github.com" ? ["tree", "blob"] : ["src"];
    if (kind && !marker.includes(kind)) return fail;
    return { host, owner, repo, ref: ref || "HEAD", path: dirOf(path, kind === "blob"), label: `${host}/${owner}/${repo}` };
  }
  if (host === "gitlab.com") {
    const dash = rest.indexOf("-");
    const project = dash === -1 ? rest : rest.slice(0, dash);
    if (project.length < 2) return fail;
    const [, kind, ref, ...path] = dash === -1 ? [] : rest.slice(dash);
    if (kind && !["tree", "blob"].includes(kind)) return fail;
    return {
      host, owner: project.slice(0, -1).join("/"), repo: project[project.length - 1],
      ref: ref || "HEAD", path: dirOf(path, kind === "blob"), label: `gitlab.com/${project.join("/")}`,
    };
  }
  return fail;
}

// A /blob/ URL points at a file: scan the folder it is in.
function dirOf(parts, isFile) {
  const p = isFile ? parts.slice(0, -1) : parts;
  return p.join("/");
}

const join = (...p) => p.filter(Boolean).join("/");

async function readText(res) {
  const text = await res.text();
  return text.length > MAX_FILE_BYTES ? null : text;
}

/** Find and read lockfiles in the repository folder. Returns { files: [{ name, text }], requests, error }. */
export async function fetchLockfiles(repo, fetchFn) {
  const names = Object.keys(LOCKFILE_NAMES);
  let requests = 0;
  const files = [];

  if (repo.host === "bitbucket.org") {
    const listUrl = `https://api.bitbucket.org/2.0/repositories/${repo.owner}/${repo.repo}/src/${repo.ref}/${repo.path ? `${repo.path}/` : ""}?pagelen=100`;
    requests++;
    const res = await fetchFn(listUrl, { headers: { Accept: "application/json" } });
    if (res.status === 404 || res.status === 403 || res.status === 401) {
      return { files, requests, error: `${repo.label} was not found or is private. Only public repositories can be read.` };
    }
    if (!res.ok) return { files, requests, error: `Bitbucket answered HTTP ${res.status}.` };
    const listing = await res.json();
    const wanted = (listing.values || [])
      .filter((v) => v.type === "commit_file" && names.includes(String(v.path).split("/").pop()))
      .slice(0, MAX_FILES);
    for (const v of wanted) {
      requests++;
      const f = await fetchFn(v.links.self.href);
      if (f.ok) {
        const text = await readText(f);
        if (text !== null) files.push({ name: String(v.path).split("/").pop(), path: v.path, text });
      }
    }
    return { files, requests, error: null };
  }

  // GitHub and GitLab: try each known lockfile name at the raw URL; a missing file is a cheap 404.
  const rawUrl = (name) =>
    repo.host === "github.com"
      ? `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${repo.ref}/${join(repo.path, name)}`
      : `https://gitlab.com/${repo.owner}/${repo.repo}/-/raw/${repo.ref}/${join(repo.path, name)}`;
  const results = await Promise.all(
    names.map(async (name) => {
      requests++;
      try {
        const res = await fetchFn(rawUrl(name), { redirect: "manual" });
        if (!res.ok) return null;
        const text = await readText(res);
        // GitLab answers private or missing projects with a sign-in page; a lockfile never starts with "<!DOCTYPE".
        if (text === null || /^\s*<!doctype html/i.test(text)) return null;
        return { name, path: join(repo.path, name), text };
      } catch {
        return null;
      }
    }),
  );
  files.push(...results.filter(Boolean).slice(0, MAX_FILES));
  return {
    files, requests,
    error: files.length ? null : `No lockfile found in ${repo.label}${repo.path ? `/${repo.path}` : ""} (or the repository is private). Looked for: ${names.join(", ")}.`,
  };
}
