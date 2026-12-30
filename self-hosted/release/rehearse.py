"""Unsigned verification on a disposable local Docker registry. No release commands."""

import os
import re
import tempfile
import uuid
from contextlib import contextmanager
from pathlib import Path

from artifacts import Registry, checkout, image_labels, output, require, run, running
from deliver import WORKFLOW, require_build, require_review, stage

REGISTRY = "registry@sha256:b16f50434f3fc0f545c4b340b166b0d80f229c027859729bff1407396d006586"


@contextmanager
def isolated_registry(work):
    host = output("docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    require(host.startswith("unix:///"), "Use a local Docker engine")
    plugins = work / "docker/cli-plugins"
    plugins.mkdir(parents=True)
    for tool in ("docker-buildx", "docker-compose"):
        path = Path.home() / ".docker/cli-plugins" / tool
        if path.exists():
            (plugins / tool).symlink_to(path)
    os.environ.pop("DOCKER_CONTEXT", None)
    os.environ.pop("BUILDX_BUILDER", None)
    os.environ.update(DOCKER_CONFIG=str(plugins.parent), DOCKER_HOST=host)
    container = output("docker", "run", "--rm", "-d", "-p", "127.0.0.1::5000", REGISTRY)
    try:
        address = output("docker", "port", container, "5000/tcp")
        require(re.fullmatch(r"127\.0\.0\.1:[0-9]+", address), "Expected a loopback registry")
        run("curl", "-qfsS", "--max-time", "5", "--retry", "4", "--retry-connrefused",
            "--retry-max-time", "30", "http://" + address + "/v2/")
        repo = address + "/unsigned-" + uuid.uuid4().hex
        try:
            yield Registry(repo)
        finally:
            refs = output("docker", "image", "ls", "--digests", "--no-trunc", repo,
                          "--format", "{{.Tag}} {{.Digest}}")
            for line in refs.splitlines():
                tag, sha = line.split()
                ref = repo + ("@" + sha if tag == "<none>" else ":" + tag)
                run("docker", "image", "rm", "--no-prune", ref)
    finally:
        run("docker", "stop", container)


def app_feed(work, version):
    assets = work / version
    assets.mkdir()
    for suffix in ("arm64.zip", "x64.zip", "arm64.dmg", "x64.dmg", "x86_64.AppImage",
                   "amd64.deb", "setup.exe"):
        (assets / f"MemryNote-{version}-{suffix}").write_text("fixture " + version)
    run("node", "scripts/release/bridge-feeds.mjs", assets, "--version", version)
    feeds = sorted(assets.glob("latest*.yml"))
    require(len(feeds) == 3 and all(version in p.read_text() for p in feeds), "Missing app feed")
    return {p: p.read_bytes() for p in feeds}


def refused(check, *args):
    try:
        check(*args)
    except SystemExit as error:
        print("Refused:", error)
        return
    raise AssertionError(f"{check.__name__} accepted invalid evidence")


def check_refusals(registry, src, index, revision):
    rejected = {"user": {"id": 2}, "state": "rejected",
                "environments": [{"name": "self-hosted-promote"}]}
    for reviews in ([], [rejected]):
        refused(require_review, reviews, "2", "1", "promote")
    failed = {"path": WORKFLOW, "event": "workflow_dispatch", "head_branch": "main",
              "head_sha": revision, "run_attempt": 1, "conclusion": "failure"}
    refused(require_build, failed, revision)
    refused(registry.inspect, src, image_labels("0" * 40, "0.0.0-local"), index)
    tags = registry.oras("repo", "tags", registry.repo).splitlines()
    require(sorted(tags) == ["kit-unsigned", "unsigned"], "Unexpected recommendation or version tag")


def main():
    revision = output("git", "rev-parse", "HEAD")
    require(not output("git", "status", "--porcelain", "--", "self-hosted",
                       ".github/workflows/self-hosted-release.yml"), "Commit the release inputs first")
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        feeds = app_feed(work, "2026.1217.1")
        src = checkout(work, revision)
        with isolated_registry(work) as registry:
            labels = image_labels(revision, "0.0.0-local")
            index, _ = stage(registry, src, labels, revision, "0.0.0-local", "unsigned")
            check_refusals(registry, src, index, revision)
            require(all(p.read_bytes() == data for p, data in feeds.items()), "App feeds changed")
            with running(work / "download", "linux/arm64") as container:
                inspect = ("docker", "inspect", "--format",
                           "{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Health.Status}}", container)
                before = output(*inspect)
                app_feed(work, "2026.1218.1")
                require(before.endswith(" healthy") and output(*inspect) == before,
                        "App feed update changed the running server")
    print("App feeds unchanged by build; app-only feed change preserved the healthy container.")
    print("Unsigned local checks passed. No signatures or recommendation.")


if __name__ == "__main__":
    main()
