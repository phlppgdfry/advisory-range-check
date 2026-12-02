"""Bundle the census gaps (Kaggle dataset phlppgdfry/ghsa-displayed-vs-machine-version-ranges) into src/data/gaps.json."""
import csv, json, pathlib
SRC = pathlib.Path.home() / "platform-reputation/kaggle-dataset/data/gaps.csv"
out = []
for r in csv.DictReader(open(SRC)):
    out.append({
        "ghsa": r["ghsa_id"], "ecosystem": r["ecosystem"], "package": r["package"], "severity": r["severity"],
        "displayed": r["displayed_range"], "machine": r["machine_range"], "patched": r["first_patched"],
        "gap": r["gap_releases"].split(), "verdict": r["step3_verdict"], "code": r["step4_content"],
        "confirmed": r["confirmed_stale_display"] == "True", "url": r["advisory_url"],
    })
dst = pathlib.Path(__file__).parent.parent / "src/data/gaps.json"
dst.write_text(json.dumps({"source": "github/advisory-database @ 3c4bb3824198 (2026-12-01)", "entries": out}, separators=(",", ":")))
print(len(out), "entries ->", dst, dst.stat().st_size, "bytes")
