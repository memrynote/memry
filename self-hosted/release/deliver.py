"""The approved workflow is the only writer of version tags and stable."""

import json
import os
import re
import tempfile
from pathlib import Path

from artifacts import (
    SOURCE, Registry, boot, check_kit, checkout, digest, image_labels, make_kit, output, require, run
)

WORKFLOW = ".github/workflows/self-hosted-release.yml"
REPO = "ghcr.io/memrynote/memry-sync"


def require_review(reviews, reviewer, actor, operation):
    require(len(reviews) == 1, "Expected exactly one deployment review")
    review = reviews[0]
    require(review["state"] == "approved" and reviewer.isdecimal()
            and str(review["user"]["id"]) == reviewer and reviewer != actor
            and [e["name"] for e in review["environments"]] == ["self-hosted-" + operation],
            "Missing independent release approval")


def require_build(record, revision):
    require(record["path"] == WORKFLOW and record["event"] == "workflow_dispatch"
            and record["head_branch"] == "main" and record["head_sha"] == revision
            and record["run_attempt"] == 1 and record["conclusion"] == "success",
            "Expected a successful pinned server build")


def verify_signature(ref, revision):
    run("cosign", "verify", "--certificate-identity", SOURCE + "/" + WORKFLOW + "@refs/heads/main",
        "--certificate-oidc-issuer", "https://token.actions.githubusercontent.com",
        "--certificate-github-workflow-sha", revision, ref)


def tag(registry, sha, name):
    registry.oras("tag", registry.repo + "@" + sha, name)
    require(registry.resolve(name) == sha, "Tag read-back failed: " + name)


def stage(registry, src, labels, revision, version, candidate):
    index = registry.build(src, labels, candidate)
    platforms = registry.inspect(src, labels, index)
    image = registry.repo + "@" + index
    kit = make_kit(src, image, platforms, revision, version)
    ref = registry.repo + ":kit-" + candidate
    result = json.loads(registry.oras("push", "--format", "json", "--artifact-type",
                        "application/vnd.memrynote.sync.kit.v1", ref,
                        *sorted(p.name for p in kit.iterdir()), cwd=kit))
    bundle = digest(result["digest"])
    require(registry.resolve("kit-" + candidate) == bundle, "Kit read-back failed")
    pulled = check_kit(registry, bundle, kit)
    boot(pulled, image, platforms)
    print("Image:", index, "Kit:", bundle, flush=True)
    return index, bundle


def publish(registry, src, labels, revision, version, run_id):
    index, bundle = stage(registry, src, labels, revision, version, "candidate-" + run_id)
    tags = registry.oras("repo", "tags", registry.repo).splitlines()
    require("candidate-" + run_id in tags and "kit-candidate-" + run_id in tags,
            "Incomplete registry tag listing")
    require(version not in tags and "kit-" + version not in tags, "Server version already used")
    for sha in (index, bundle):
        ref = registry.repo + "@" + sha
        run("cosign", "sign", "--yes", ref)
        verify_signature(ref, revision)
    tag(registry, bundle, "kit-" + version)
    tag(registry, index, version)


def promote(registry, src, labels, revision, version, index, bundle):
    require(registry.resolve(version) == index and registry.resolve("kit-" + version) == bundle,
            "Version tags do not match approved digests")
    for sha in (index, bundle):
        verify_signature(registry.repo + "@" + sha, revision)
    platforms = registry.inspect(src, labels, index)
    image = registry.repo + "@" + index
    kit = make_kit(src, image, platforms, revision, version)
    boot(check_kit(registry, bundle, kit), image, platforms)
    tag(registry, index, "stable")


def main():
    env = os.environ
    operation, version, revision = env["OPERATION"], env["VERSION"], env["REVISION"]
    require(env["GITHUB_WORKFLOW_REF"] == "memrynote/memry/" + WORKFLOW + "@refs/heads/main"
            and env["GITHUB_EVENT_NAME"] == "workflow_dispatch" and env["GITHUB_RUN_ATTEMPT"] == "1"
            and operation in ("build", "promote"), "Only a fresh main dispatch is eligible")
    require(re.fullmatch(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", version),
            "Expected a new server version, e.g. 1.2.3")

    def api(path):
        return json.loads(output("gh", "api", "repos/memrynote/memry/actions/runs/" + path))

    run_id = env["GITHUB_RUN_ID"]
    require_review(api(run_id + "/approvals"), env["REVIEWER_ID"], env["GITHUB_ACTOR_ID"], operation)
    if operation == "build":
        require(revision == env["GITHUB_SHA"] and not any((env["BUILD_ID"], env["INDEX"], env["KIT"])),
                "Build the exact dispatch commit without promotion inputs")
    else:
        run_id = env["BUILD_ID"]
        require(re.fullmatch("[1-9][0-9]+", run_id), "Expected build run ID")
        require_build(api(run_id), revision)
        digest(env["INDEX"])
        digest(env["KIT"])

    del env["GH_TOKEN"]
    labels = image_labels(revision, version)
    labels["org.opencontainers.image.url"] = SOURCE + "/actions/runs/" + run_id
    registry = Registry(REPO)
    with tempfile.TemporaryDirectory() as work:
        src = checkout(Path(work), revision)
        if operation == "build":
            publish(registry, src, labels, revision, version, run_id)
        else:
            promote(registry, src, labels, revision, version, env["INDEX"], env["KIT"])


if __name__ == "__main__":
    main()
