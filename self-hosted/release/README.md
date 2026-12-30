# Deliver a self-hosted sync server

The server uses an OCI package, not a Git tag or GitHub Release.
The desktop updater, Homebrew and the stores receive no release event or assets.
Only a separate, approved promotion writes `stable`. Compose never reads it.

## Check an unsigned build locally

Use a local Docker Engine 28+ with both Linux platforms enabled, Buildx 0.39.1,
Compose 2.20.2+, ORAS 1.5.0, Git, tar, curl, Python 3.11+, Node 24.16.0 and
the repository's pnpm. From a clean checkout at the commit under test, run:

```sh
python3 -B self-hosted/release/rehearse.py
```

This builds a Git archive of HEAD with the existing Dockerfile and its context
allowlist. It uses an empty Docker configuration, a random loopback port,
a private registry container and new volumes. Only `unsigned` and `kit-unsigned`
exist there. It reads the OCI index back, checks both image configs, verifies
the subjects of the SLSA and SPDX statements and pulls each image by digest.
It compares the downloaded kit with the source, starts both platforms and checks
the running manifest, revision, architecture, readiness JSON and QR tool.

The app checks generate the real desktop bridge feeds with synthetic asset
bytes before the build and again for a new app version while the kit runs.
They do not publish an app or query production. The local check exercises
missing and rejected reviews, a failed build and a wrong source. It never
signs, creates a version tag, moves an alias or establishes signer identity.

## Configure release authority

Before a release, restrict the GHCR package `ghcr.io/memrynote/memry-sync`
to this workflow as its only writer. Configure the `self-hosted-build` and
`self-hosted-promote` GitHub environments for protected main only. Require
the designated release owner's review, disable self-review and administrator
bypass, and set `SELF_HOSTED_REVIEWER_ID` to that reviewer's numeric GitHub ID.
Do not enable delivery where these controls are unavailable. A dispatch alone
or an empty approval history is insufficient. Use a fresh dispatch, not a rerun.

## Build and promote

1. Get approval for the publication. From main, dispatch **Self-hosted sync
   delivery** with `build`, a new server version such as `1.2.3` and the full
   main commit SHA. Leave the other inputs blank. The release owner must
   review the exact request before any package write.
2. Capture the successful run ID, revision, image index digest and kit digest.
   BuildKit embeds per-platform provenance and SPDX inventories in the index.
   The kit contains the locked production JavaScript dependencies, source URL,
   license and a Compose file with a literal image digest. Cosign signs and
   verifies both OCI digests before assigning `kit-1.2.3` and `1.2.3`.
   Candidate tags are not releases. If a write stops halfway, leave any assigned
   version tag untouched and use a new version. Never reuse a version.
3. Verify the pair below. For a separate approval to recommend it, dispatch
   `promote` with all five identifiers. Check the inputs with the owner against
   the successful build log. The job verifies the approval, build, both tags,
   signatures, provenance and inventories again. It re-creates the expected kit
   from the pinned commit and boots the downloaded kit before tagging the exact
   index as `stable`. Check the resulting digest.

The workflow serializes writers. GHCR tags are mutable, so the workflow refuses
existing version tags and consumers must verify pinned digests. A failed run is
not proof of the final registry state. After an interrupted tag write, read it
back before making another decision.

To withdraw a recommendation, announce the affected version and digests.
Use a fresh approved promotion of a verified known-good pair. If none exists,
publish a corrected version and verify it before recommending it. Do not delete
a manifest by digest. That can break immutable pins. This is a change for new
installs only. Do not downgrade migrated data.

## Verify before installing

Use Cosign 3.1.5 and ORAS 1.5.0. Obtain `VERSION`, `REVISION`, `INDEX`
and `KIT` from the approved record, not by resolving `stable`. Both digest
values include `sha256:`. Use an empty destination directory.

```sh
set -eu
repo=ghcr.io/memrynote/memry-sync
identity=https://github.com/memrynote/memry/.github/workflows/self-hosted-release.yml@refs/heads/main
test "$(oras resolve "$repo:$VERSION")" = "$INDEX"
test "$(oras resolve "$repo:kit-$VERSION")" = "$KIT"
for digest in "$INDEX" "$KIT"; do
  cosign verify --certificate-identity "$identity" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-github-workflow-sha "$REVISION" "$repo@$digest"
done
oras pull "$repo@$KIT" -o kit
cd kit
jq -e --arg image "$repo@$INDEX" --arg sha "$REVISION" --arg version "$VERSION" \
  '.image == $image and .revision == $sha and .version == $version' release.json
```

Follow [INSTALL.md](INSTALL.md) in the verified kit. The server is
AGPL-3.0-only. The corresponding source, build instructions and dependency
lockfile are at `https://github.com/memrynote/memry/tree/<REVISION>`.
The Dockerfile installs `qrencode`. Direct Node runs must supply it on PATH
for the connection page. See the [source build](../README.md) and
[license](../../LICENSE).
