"""Authenticated GETs only, outside the desktop namespace."""
import hashlib, json, os, re, stat, subprocess, zipfile
from pathlib import Path

repo = "memrynote/memry"
run = 50359909065
head = "48be211b689ae9f2f9fdeac9a94d37e86c0973b3"
base = f"actions/runs/{run}"
v = "2026.1218.1"
rc = f"MemryNote-{v}-amd64.deb"
old = "MemryNote-2026.1217.1-amd64.deb"

def need(ok, reason):
    if not ok:
        raise SystemExit("STOP " + reason)

def get(path, dest=None):
    cmd = ["gh", "api", "--hostname", "github.com", "--method", "GET", f"repos/{repo}/{path}"]
    if not dest:
        return json.loads(subprocess.check_output(cmd))
    with dest.open("xb") as out:
        if path.startswith("releases/assets/"):
            cmd += ["-H", "Accept: application/octet-stream"]
        subprocess.run(cmd, stdout=out, check=True)

def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1048576), b""):
            h.update(block)
    return h.hexdigest()

def one(rows, name):
    matches = [a for a in rows if a["name"] == name]
    need(len(matches) == 1, "ambiguous/missing " + name)
    a = matches[0]
    need(type(a["id"]) is int and a["id"] > 0 and
         re.fullmatch("sha256:[a-f0-9]{64}", a["digest"] or ""), "id/digest")
    return a

def check_run():
    r = get(base)
    need(r["id"] == run and r["head_sha"] == head and
         r["repository"]["full_name"] == r["head_repository"]["full_name"] == repo and
         r["path"] == ".github/workflows/publish-release.yml" and
         r["event"] == "workflow_dispatch" and r["run_attempt"] == 1 and
         r["status"] == "completed" and r["conclusion"] == "success", "run")

def member(rows, prefix, filename, limit):
    a = one(rows, prefix + "-" + v)
    need(a["expired"] is False and a["workflow_run"]["id"] == run and
         a["workflow_run"]["head_sha"] == head and 0 < a["size_in_bytes"] < 4*1024**3, "source")
    path = Path(prefix + ".zip")
    get(f"actions/artifacts/{a['id']}/zip", path)
    need(path.stat().st_size == a["size_in_bytes"] and "sha256:"+sha(path) == a["digest"], "ZIP digest")
    print(prefix, a["id"], a["digest"])
    with zipfile.ZipFile(path) as z:
        entries = z.infolist()
        need(0 < len(entries) <= 64 and len(set(z.namelist())) == len(entries) and
             all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.+-]*", i.orig_filename) and
                 stat.S_IFMT(i.external_attr >> 16) in (0, stat.S_IFREG) for i in entries), "ZIP entries")
        need(0 < z.getinfo(filename).file_size <= limit, "member size")
        return z.read(filename)

def main():
    need(re.fullmatch("[1-9][0-9]*", os.environ["DRAFT_ID"]) and
         all(re.fullmatch("[a-f0-9]{64}", os.environ[k]) for k in ("RC_HASH","OLD_HASH")), "pins")
    check_run()
    listing = get(base+"/artifacts?per_page=100")
    rows = listing["artifacts"]
    need(len(rows) == listing["total_count"], "truncated listing")
    m = json.loads(member(rows,"release-metadata","release-metadata.json",65536))
    need(m["commitSha"] == head and m["appVersion"] == v and m["tag"] == "v2026-12-18"
         and m["draftTag"] == "draft-step41-48be211b" and m["releaseId"] == os.environ["DRAFT_ID"], "metadata")
    plan = json.loads(member(rows,"release-inputs","delta.json",65536))
    need(plan["previousTag"] == "v2026-12-17" and plan["delta"]["linux-x64"] == "None", "baseline")
    rel = get("releases/tags/v2026-12-17")
    need(rel["tag_name"] == "v2026-12-17" and rel["draft"] is False and
         rel["prerelease"] is False and rel["published_at"], "previous release")
    a = one(rel["assets"], old)
    need(a["state"] == "uploaded" and a["digest"] == "sha256:"+os.environ["OLD_HASH"]
         and 0 < a["size"] <= 512*1024**2, "previous pin")
    with Path(rc).open("xb") as out:
        out.write(member(rows,"memry-release",rc,512*1024**2))
    need(sha(Path(rc)) == os.environ["RC_HASH"], "candidate pin")
    get(f"releases/assets/{a['id']}", Path(old))
    need(Path(old).stat().st_size == a["size"] and sha(Path(old)) == os.environ["OLD_HASH"], "previous bytes")
    check_run()
    print("source",run,head,"prior",int(rel["id"]),a["id"])
    with open("SHA256SUMS","x") as out:
        for name in (old,rc):
            print(sha(Path(name)),name,sep="  ",file=out)
            print(name,sha(Path(name)))

if __name__ == "__main__":
    need(os.getenv("HOST_KIND")=="github-hosted" and os.getenv("GITHUB_ACTIONS")=="true"
         and os.getenv("GITHUB_REPOSITORY")==repo and os.getenv("RUNNER_ARCH")=="X64", "host")
    main()
