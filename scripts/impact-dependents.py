# Impact: how many published packages depend on a release that an advisory page shows as safe?
# Queries deps.dev (v3alpha :dependents) for every census gap release in the ecosystems deps.dev covers
# (npm, PyPI, Go, crates.io, NuGet, RubyGems; not Packagist). Run from the repo root: python3 scripts/impact-dependents.py

import json, urllib.request, urllib.parse, concurrent.futures as cf, sys
d = json.load(open("src/data/gaps.json"))["entries"]
SYS = {"npm": "npm", "PyPI": "pypi", "Go": "go", "crates.io": "cargo", "NuGet": "nuget", "RubyGems": "rubygems"}
jobs = []
for e in d:
    s = SYS.get(e["ecosystem"])
    if not s: continue
    for v in e["gap"]:
        jobs.append((e, s, v))
def get(job):
    e, s, v = job
    name = urllib.parse.quote(e["package"], safe="")
    url = f"https://api.deps.dev/v3alpha/systems/{s}/packages/{name}/versions/{urllib.parse.quote(v, safe='')}:dependents"
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            return job, json.load(r)
    except Exception as ex:
        return job, None
seen = {}
with cf.ThreadPoolExecutor(12) as ex:
    for (e, s, v), res in ex.map(get, jobs):
        key = (s, e["package"], v)
        if res: seen.setdefault(key, (res, set()))[1].add((e["ghsa"], e["confirmed"], e["verdict"], e["severity"]))
tot = lambda f: sum(r["directDependentCount"] for k, (r, a) in seen.items() if f(a))
totall = lambda f: sum(r["dependentCount"] for k, (r, a) in seen.items() if f(a))
print("versions queried", len(jobs), "found", len(seen))
print("all gap releases: direct", tot(lambda a: True), "total", totall(lambda a: True))
print("confirmed:", "direct", tot(lambda a: any(c for _, c, _, _ in a)), "total", totall(lambda a: any(c for _, c, _, _ in a)))
print("stale_display:", "direct", tot(lambda a: any(v == "stale_display" for _, _, v, _ in a)), "total", totall(lambda a: any(v == "stale_display" for _, _, v, _ in a)))
top = sorted(((r["dependentCount"], k, sorted(a)) for k, (r, a) in seen.items() if any(c for _, c, _, _ in a)), reverse=True)[:10]
for t in top: print(t)
json.dump([{"key": list(k), "deps": r, "adv": sorted(a)} for k, (r, a) in seen.items()], open("impact-dependents.json", "w"))
