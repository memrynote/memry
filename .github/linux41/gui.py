"""Black-box X11. No inspector, app hooks, signals or profile rewrites on upgrade."""
import csv, hashlib, io, json, os, secrets, subprocess, sys, time
from pathlib import Path

home = Path("/home/proof41")
vault = home/"Documents"/"Orchard"
notes = vault/"notes"
note = notes/"Meadow.md"
control = notes/"Harbor.md"
data = home/".local/share/com.memrynote.memry"
legacy = home/".config/memrynote"
proof = home/"expected"
stage = "PREFLIGHT"

def require(ok):
    if not ok:
        raise RuntimeError(stage)

def run(*args, payload=None):
    return subprocess.check_output(args, input=payload, timeout=12)

def key(combo):
    run("xdotool","key","--clearmodifiers",combo)
    time.sleep(.3)

ALLOW_WORDS = {"notes","meadow","harbor","orchard","welcome","vault","journal","inbox","settings","tasks","spring","winter","summer","open","create","folder"}

def find(word, area, seconds=20):
    end = time.monotonic()+seconds
    last_seen = []
    total = 0
    while time.monotonic() < end:
        png = run("import","-window","root","png:-")
        enlarged = run("convert","-","-resize","200%","png:-",payload=png)
        rows = run("tesseract","stdin","stdout","--psm","11","tsv",payload=enlarged)
        hits = []
        seen = []
        total = 0
        for row in csv.DictReader(io.StringIO(rows.decode()),delimiter="\t",quoting=csv.QUOTE_NONE):
            tok = (row["text"] or "").strip("|.,:")
            if tok:
                total += 1
            x = (int(row["left"])+int(row["width"])//2)//2
            y = (int(row["top"])+int(row["height"])//2)//2
            if tok.lower() in ALLOW_WORDS:
                seen.append(f"{tok.lower()}@{x},{y}")
            if tok.lower() != word.lower():
                continue
            if area(x,y):
                hits.append((x,y))
        last_seen = seen[:12]
        if len(hits)==1:
            run("xdotool","mousemove",*map(str,hits[0]),"click","1")
            time.sleep(.5)
            return
        time.sleep(.5)
    print(f"OCR_MISS target={word} total={total} seen={','.join(last_seen) or 'none'}")
    raise RuntimeError(stage)

def select_line():
    key("ctrl+a")

def verify(text):
    select_line()
    subprocess.run(["xclip","-selection","clipboard","-in"],input=b"not the note",
                   stdout=subprocess.DEVNULL,check=True,timeout=4)
    key("ctrl+c")
    copied = run("xclip","-selection","clipboard","-out")
    stripped = copied.strip()
    if stripped != text.encode():
        print(f"CLIP_MISMATCH len={len(copied)} stripped_len={len(stripped)} eq_not={copied==b'not the note'}")
        raise RuntimeError(stage)
    print("EDITOR",hashlib.sha256(stripped).hexdigest())
    key("Right")

def active(p):
    require(p.poll() is None and int(run("xdotool","getactivewindow","getwindowpid")) == p.pid)

def disk(text):
    return note.read_text().strip() == text and control.read_bytes() == b"cedar garden\n"

def absent():
    for f in Path("/proc").glob("[0-9]*/comm"):
        try:
            require(f.read_text().strip().lower() not in ("memrynote","memry-tauri"))
        except FileNotFoundError:
            continue

def exercise(exe, before, after, migrate=False):
    global stage
    stage = "LAUNCH"
    absent()
    p = subprocess.Popen([exe],cwd=home,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    time.sleep(2)
    require(p.poll() is None and Path(f"/proc/{p.pid}/exe").samefile(exe))
    stage = "IMPORT" if migrate else "WINDOW"
    if migrate:
        report = data/"electron-import-report.json"
        for _ in range(90):
            if (data/"electron-import.json").is_file() and report.is_file():
                r = json.loads(report.read_text())
                if any(t["path"]==str(vault) and t["status"]=="imported" for t in r.get("vaults",[])):
                    marker = json.loads((data/"electron-import.json").read_text())
                    require(not r.get("failure") and marker["electronProfile"]==str(legacy))
                    require(any(t["path"]==str(vault) and t["status"]=="imported" for t in marker["vaults"]))
                    print("IMPORTED")
                    break
            time.sleep(1)
        else:
            raise RuntimeError(stage)
    time.sleep(7)
    key("Escape")
    key("Escape")
    active(p)
    stage = "SIDEBAR"
    first_word = before.split()[0]
    try:
        find(first_word,lambda x,y: x>380 and y>135,seconds=4)
    except RuntimeError:
        try:
            find("Meadow",lambda x,y: x<550 and y>135,seconds=6)
        except RuntimeError:
            run("xdotool","mousemove","800","500","click","1")
            time.sleep(.3)
            key("ctrl+k")
            time.sleep(.8)
            run("xdotool","type","--delay","45","Meadow")
            time.sleep(.8)
            key("Return")
            time.sleep(1.5)
        stage = "BODY"
        find(first_word,lambda x,y: x>380 and y>135)
    stage = "BODY"
    active(p)
    stage = "READ_EDITOR"
    verify(before)
    if after != before:
        stage = "EDIT"
        select_line()
        run("xdotool","type","--delay","65",after)
        time.sleep(.6)
        verify(after)
        stage = "SAVE"
        for _ in range(60):
            if disk(after):
                break
            time.sleep(.5)
        require(disk(after))
        print("SAVED")
    stage = "QUIT"
    active(p)
    key("ctrl+q")
    require(p.wait(timeout=35)==0 and not Path(f"/proc/{p.pid}").exists())
    for _ in range(20):
        time.sleep(.25)
        try:
            absent()
            break
        except RuntimeError:
            continue
    absent()
    print(f"QUIT pid={p.pid} exit=0 absent")
    stage = "PERSISTENCE"
    require(disk(after))
    return p.pid

def main(route):
    global stage
    require(route in ("previous","clean","upgrade") and Path.home()==home and os.getuid()!=0)
    require(os.environ["DISPLAY"].startswith(":") and run("ip","-o","link","show").count(b"\n")==1 and b" lo:" in run("ip","-o","link","show"))
    require(Path("/run/linux41-net").read_text().strip()==os.readlink("/proc/self/ns/net"))
    require("NoNewPrivs:\t1" in Path("/proc/self/status").read_text())
    exe = Path("/usr/bin/memrynote").resolve(strict=True)
    require(str(exe) in run("dpkg-query","-L","memrynote").decode().splitlines())
    with exe.open("rb") as binary:
        require(binary.read(4) == b"\x7fELF")
    profile = legacy if route=="previous" else data
    if route=="upgrade":
        require(not data.exists())
        before = proof.read_text()
        require(disk(before))
    else:
        (vault/".memry").mkdir(parents=True)
        notes.mkdir()
        before = "spring orchard"
        note.write_text(before+"\n")
        control.write_bytes(b"cedar garden\n")
        profile.mkdir(parents=True)
        (profile/"memry-config.json").write_text(json.dumps({"currentVault":str(vault),"vaults":[{
            "path":str(vault),"name":"Orchard","noteCount":2,"taskCount":0,
            "lastOpened":"2026-12-17T20:00:00.000Z","isDefault":True}]}))
    after = before if route=="upgrade" else ("winter " if route=="previous" else "summer ")+secrets.token_hex(6)
    first = exercise(exe,before,after,route=="upgrade")
    if route=="previous":
        proof.write_text(after)
    require(json.loads((profile/"memry-config.json").read_text())["currentVault"]==str(vault))
    second = exercise(exe,after,after)
    require(first != second and disk(after))
    print("REOPENED")
    if route=="upgrade":
        print("PRESERVED")

if __name__=="__main__":
    try:
        main(sys.argv[1])
    except Exception:
        print("BLOCK",stage)
        sys.exit(1)
