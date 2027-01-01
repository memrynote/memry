"""Build and inspect the immutable pair. Only deliver.py can sign or recommend it."""

import hashlib
import json
import os
import re
import subprocess
import uuid
from contextlib import contextmanager
from pathlib import Path

SOURCE = "https://github.com/memrynote/memry"
SCANNER = "docker/buildkit-syft-scanner@sha256:a190379321cf51fba8c284a1834555b55e7bf58d577d574db23370461defc430"
PLATFORMS = ("linux/amd64", "linux/arm64")
SPDX = "https://spdx.dev/Document"
SLSA = "https://slsa.dev/provenance/v0.2"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def output(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def digest(value):
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", value), "Invalid artifact digest")
    return value


def checkout(work, revision):
    require(re.fullmatch("[0-9a-f]{40}", revision), "Expected full commit SHA")
    require(output("git", "rev-parse", revision + "^{commit}") == revision, "Wrong source")
    src = work / "src"
    src.mkdir()
    archive = work / "source.tar"
    run("git", "archive", "-o", archive, revision, "LICENSE", "self-hosted",
        "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "patches",
        "apps/sync-server", "packages/contracts", "packages/shared",
        "packages/domain-tasks", "packages/typescript-config")
    run("tar", "-xf", archive, "-C", src)
    return src


def inspect_platform(registry, image, attestation, labels, platform, src):
    manifest = registry.fetch(image)
    config = registry.fetch(manifest["config"]["digest"], blob=True)
    require(f"{config['os']}/{config['architecture']}" == platform, "Wrong image platform")
    require(labels.items() <= config["config"]["Labels"].items(), "Wrong image labels")
    evidence = registry.fetch(attestation)
    found = {}
    for layer in evidence["layers"]:
        statement = registry.fetch(layer["digest"], blob=True)
        kind = statement["predicateType"]
        require(kind not in found and len(statement["subject"]) == 1 and
                statement["subject"][0]["digest"]["sha256"] == image.split(":")[1],
                "Wrong attestation subject or duplicate predicate")
        found[kind] = layer["digest"]
        body = statement["predicate"]
        if kind == SPDX:
            packages = {p["name"] for p in body["packages"] if p.get("versionInfo")}
            require({"node", "qrencode"} <= packages, "Incomplete image inventory")
        elif kind == SLSA:
            invocation = body["invocation"]["parameters"]["args"]
            require(body["buildType"] == "https://mobyproject.org/buildkit@v1" and
                    all(invocation.get("label:" + k) == v for k, v in labels.items()),
                    "Wrong provenance source or version")
            dockerfile = (src / "self-hosted/Dockerfile").read_text()
            require(any("pkg:docker/node@" in m["uri"] and
                        "@sha256:" + m["digest"]["sha256"] in dockerfile
                        for m in body["materials"]), "Missing pinned base image")
    require(set(found) == {SPDX, SLSA}, "Expected SPDX and SLSA for " + platform)
    print(platform, image, "SPDX", found[SPDX], "SLSA", found[SLSA], flush=True)
    return {"image": image, "config": manifest["config"]["digest"], "evidence": found}


def inventory(src):
    tree = json.loads(output("pnpm", "--filter", "@memry/sync-server", "list", "--prod",
                             "--lockfile-only", "--depth", "Infinity", "--json", cwd=src))
    packages = set()

    def collect(node):
        for field in ("dependencies", "optionalDependencies"):
            for name, dep in node.get(field, {}).items():
                packages.add(name + "@" + dep["version"])
                collect(dep)

    collect(tree[0])
    require(packages, "Empty server inventory")
    return sorted(packages)


class Registry:
    def __init__(self, repo):
        self.repo = repo
        self.options = ["--plain-http"] if repo.startswith("127.0.0.1:") else []

    def oras(self, *args, **kwargs):
        return output("oras", *args, *self.options, **kwargs)

    def fetch(self, sha, blob=False):
        cmd = ["blob", "fetch", "--output", "-"] if blob else ["manifest", "fetch"]
        raw = subprocess.check_output(["oras", *cmd, *self.options, self.repo + "@" + digest(sha)])
        require("sha256:" + hashlib.sha256(raw).hexdigest() == sha, "Registry digest mismatch")
        return json.loads(raw)

    def resolve(self, tag):
        return digest(self.oras("resolve", self.repo + ":" + tag))

    def build(self, src, labels, tag):
        meta = src.parent / "build.json"
        run("docker", "buildx", "build", "-f", "self-hosted/Dockerfile",
            "--platform", ",".join(PLATFORMS), "--provenance=mode=max,version=v0.2",
            "--sbom=generator=" + SCANNER, "--metadata-file", meta, "--push",
            *(f"--label={k}={v}" for k, v in labels.items()), "-t", self.repo + ":" + tag,
            ".", cwd=src)
        index = digest(json.loads(meta.read_text())["containerimage.digest"])
        require(self.resolve(tag) == index, "Registry returned a different image")
        return index

    def inspect(self, src, labels, index):
        manifests = self.fetch(index)["manifests"]
        images = {}
        evidence = {}
        for entry in manifests:
            p = entry["platform"]
            if entry.get("annotations", {}).get("vnd.docker.reference.type") == "attestation-manifest":
                evidence[entry["annotations"]["vnd.docker.reference.digest"]] = entry["digest"]
            else:
                images[f"{p['os']}/{p['architecture']}"] = entry["digest"]
        require(len(manifests) == 4 and set(images) == set(PLATFORMS)
                and set(evidence) == set(images.values()), "Incomplete multi-platform index")
        return {p: inspect_platform(self, image, evidence[image], labels, p, src)
                for p, image in images.items()}


def image_labels(revision, version):
    return {"org.opencontainers.image.source": SOURCE,
            "org.opencontainers.image.revision": revision,
            "org.opencontainers.image.version": version,
            "org.opencontainers.image.licenses": "AGPL-3.0-only"}


def make_kit(src, image, platforms, revision, version):
    kit = src.parent / "kit"
    kit.mkdir()
    template = (src / "self-hosted/compose.yaml").read_text()
    pin = re.subn(r"^    image: .*?$", "    image: " + image, template, flags=re.M)
    require(pin[1] == 1, "Expected one Compose image")
    (kit / "compose.yaml").write_text(pin[0])
    for path in ("LICENSE", "self-hosted/.env.example", "self-hosted/nginx.conf",
                 "self-hosted/protocol.md", "self-hosted/release/INSTALL.md",
                 "self-hosted/backup/BACKUP.md"):
        (kit / Path(path).name).write_bytes((src / path).read_bytes())
    record = {"version": version, "revision": revision, "source": SOURCE + "/tree/" + revision,
              "image": image, "platforms": platforms, "dependencies": inventory(src)}
    (kit / "release.json").write_text(json.dumps(record, sort_keys=True, indent=2) + "\n")
    return kit


def check_kit(registry, sha, expected):
    pulled = expected.parent / "download"
    registry.oras("pull", registry.repo + "@" + digest(sha), "-o", pulled)
    require({p.name: p.read_bytes() for p in pulled.iterdir()} ==
            {p.name: p.read_bytes() for p in expected.iterdir()}, "Kit does not match image and source")
    return pulled


@contextmanager
def running(kit, platform):
    project = "sync-" + uuid.uuid4().hex
    env = dict(os.environ, DOCKER_DEFAULT_PLATFORM=platform, MEMRY_SYNC_PORT="0",
               MEMRY_SYNC_ORIGIN="https://sync.example.test")
    compose = ["docker", "compose", "-p", project, "-f", kit / "compose.yaml"]
    try:
        run(*compose, "up", "-d", "--wait", "--wait-timeout", "60", env=env)
        address = output(*compose, "port", "sync", "8080", env=env)
        require(address.startswith("127.0.0.1:"), "Unexpected published address")
        ready = output("curl", "-qfsS", "--max-time", "10", "http://" + address + "/ready")
        require(json.loads(ready)["status"] == "ready", "Expected sync readiness JSON")
        yield output(*compose, "ps", "-q", "sync", env=env)
    finally:
        run(*compose, "down", "--volumes", env=env)


def boot(kit, image, platforms):
    for platform, details in platforms.items():
        child = image.split("@")[0] + "@" + details["image"]
        for ref in (child, image):
            run("docker", "pull", "--platform", platform, ref)
        with running(kit, platform) as container:
            state = json.loads(output("docker", "inspect", container))[0]
            revision = state["Config"]["Labels"]["org.opencontainers.image.revision"]
            # containerd reports the selected child separately. Classic Docker reports its config.
            descriptor = state.get("ImageManifestDescriptor")
            if descriptor:
                require(descriptor["digest"] == details["image"], "Wrong running manifest")
            else:
                require(state["Image"] == details["config"], "Wrong running config")
            require(state["Config"]["Image"] == image
                    and revision == json.loads((kit / "release.json").read_text())["revision"],
                    "Wrong running image or revision")
            arch = output("docker", "exec", container, "node", "-p", "process.arch")
            require(arch == {"linux/amd64": "x64", "linux/arm64": "arm64"}[platform],
                    "Wrong running architecture")
            run("docker", "exec", container, "qrencode", "--version")
            print("Ready", platform, revision, details["image"], flush=True)
