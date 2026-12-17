"""Fail-closed checks for the manual Android launch proof. No SDK or network imports."""
import re
import struct
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def native(apk):
    machines = {"arm64-v8a": 183, "x86_64": 62}
    mandatory = {f"lib/{abi}/lib{name}.so" for abi in machines for name in ("memry_core", "jnidispatch")}
    with zipfile.ZipFile(apk) as archive, tempfile.TemporaryDirectory() as tmp:
        libs = [f for f in archive.infolist() if f.filename.startswith("lib/") and f.filename.endswith(".so")]
        names = {f.filename for f in libs}
        require(len(names) == len(libs), "duplicate library path")
        require(not (mandatory - names), f"missing libraries: {sorted(mandatory - names)}")
        for entry in libs:
            name = entry.filename
            abi = name.split("/")[1]
            require(abi in machines and entry.compress_type == zipfile.ZIP_STORED, f"ABI/compression: {name}")
            data = archive.read(entry)
            require(data[:6] == b"\x7fELF\x02\x01" and struct.unpack_from("<H", data, 18)[0] == machines[abi],
                    f"wrong ELF architecture: {name}")
            path = Path(tmp) / "library.so"
            path.write_bytes(data)
            headers = subprocess.check_output(["readelf", "-lW", path], text=True)
            alignments = [int(line.split()[-1], 0) for line in headers.splitlines()
                          if line.lstrip().startswith("LOAD ")]
            require(alignments and min(alignments) >= 16384, f"bad ELF LOAD: {name} {alignments}")
            if name.endswith("/libmemry_core.so"):
                dynamic = subprocess.check_output(["readelf", "-dW", path], text=True)
                require(not re.search(r"NEEDED.*\[(?:libz|libc\+\+_shared|libsodium)\.so(?:\.\d+)*\]", dynamic),
                        f"unexpected dynamic dependency: {name}")
            print(name, "ELF LOAD", alignments)


def window(xml):
    png = xml.with_name("launch.png").read_bytes()
    require(png.startswith(b"\x89PNG\r\n\x1a\n") and png[-8:-4] == b"IEND"
            and b"IDAT" in png and min(struct.unpack_from(">II", png, 16)) > 0, "missing screenshot")
    labels = []
    for node in ET.parse(xml).iter("node"):
        if node.get("package") != "com.memrynote.app.debug":
            continue
        bounds = list(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))
        if len(bounds) == 4 and bounds[2] > bounds[0] and bounds[3] > bounds[1]:
            labels.extend([node.get("text", ""), node.get("content-desc", "")])
    visible = " ".join(labels)
    for expected in (r"\bMemryNote\b", r"\bCore [0-9]+\.[0-9]+\.[0-9]+\b", r"\bstaging\b"):
        require(re.search(expected, visible), f"missing scaffold label: {expected}")


def instrumentation(report):
    text = report.read_text()
    codes = re.findall(r"^INSTRUMENTATION_STATUS_CODE: (-?\d+)$", text, re.M)
    require(codes == ["1", "0"], f"expected exactly one started and passed method: {codes}")
    require("INSTRUMENTATION_STATUS: class=com.memrynote.app.ui.AppLaunchTest\n" in text
            and "INSTRUMENTATION_STATUS: test=resumesAndComposes\n" in text, "wrong test")
    require("INSTRUMENTATION_CODE: -1" in text.splitlines() and "INSTRUMENTATION_FAILED" not in text,
            "instrumentation did not finish")


if __name__ == "__main__":
    {"native": native, "window": window, "instrumentation": instrumentation}[sys.argv[1]](Path(sys.argv[2]))
