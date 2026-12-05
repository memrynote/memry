# Desktop Tauri CI's build matrix, from the plan job's tier outputs ($full, $macos, $intel, $queue,
# $post_merge, $e2e_only, and $win and $mac, the tauri_windows and tauri_macos legs). scripts/ci-tier.test.mjs
# runs it for each event. Post-merge (the scheduled run of feat/tauri-v2) keeps only the legs the merge
# queue skips: macos-arm64 and windows-arm64 (debug and e2e). `covered` (a push the queue passed, or a
# SHA a scheduled run already finished) builds nothing.
#
# Fast tier: linux-x64, plus windows-x64 and macos-arm64 when the diff can break them (`checks` adds
# that platform's debug build and launch smoke, `tests` its e2e specs too). The fast tier builds
# linux-x64 and windows-x64 e2e legs only for an e2e-only diff ($e2e_only): the merge queue runs them
# on every group, so a PR run repeated them (#3517). macos-arm64 keeps its e2e legs under `tests`:
# the queue runs no macOS job, so the PR is its only macOS e2e before merge (#7001). A spec mixed
# with app code waits for the queue unless the PR adds `full-ci`, which runs them all. Full: every platform,
# minus Apple Silicon in the merge queue (macos=false) and minus Intel unless intel is true (main,
# dispatch). macos-x64 has no e2e leg: nothing downloads it. The merge queue also skips windows-arm64
# (debug took ~23-26 min and e2e ~29 min, mostly in pnpm disk I/O and cold Rust build on the runner's
# single drive); both run on the 6-hourly post-merge schedule and under `full-ci`.
# linux-x64 and windows-x64 split their single-device e2e specs into 8 LPT-balanced shards
# (`MEMRY_E2E_SHARD`), macos-arm64 into 4, each plus a dedicated parallel `multi: true` leg for
# `test:e2e:multi`, all sharing one per-OS e2e build. macOS runs 2 apps on its 3-vCPU runner: its 171
# specs took 75-77 min in one job (run 46405473795), past the 90-min limit with the build; 4 shards
# keep each near 20 min of specs. windows-arm64 splits into 2: its build plus every spec and multi in
# one job took 61-79 min, and a red repeated all of it.
[
  {platform: "macos-arm64", os: "macos-15", triple: "aarch64-apple-darwin", on: ($macos == "true"), pr: $mac, shards: 4},
  {platform: "macos-x64", os: "macos-15-intel", triple: "x86_64-apple-darwin", on: ($intel == "true"), pr: "none"},
  {platform: "windows-x64", os: "windows-2022", triple: "x86_64-pc-windows-msvc", on: true, pr: $win, shards: 8},
  {platform: "windows-arm64", os: "windows-11-arm", triple: "aarch64-pc-windows-msvc", on: true, pr: "none", shards: 2},
  {platform: "linux-x64", os: "ubuntu-22.04", triple: "x86_64-unknown-linux-gnu", on: true, pr: "tests", shards: 8},
  {platform: "linux-arm64", os: "ubuntu-22.04-arm", triple: "aarch64-unknown-linux-gnu", on: true, pr: "none"}
]
| map(select(.on and ($full == "true" or .pr != "none")) | del(.on))
| {include: [.[] | . as $p | ("debug", "e2e") as $variant
    | select($full == "true" or $variant == "debug"
        or ($p.pr == "tests" and ($e2e_only == "true" or $p.platform == "macos-arm64")))
    | select($p.platform != "macos-x64" or $variant != "e2e")
    | select($queue != "true" or $p.platform != "windows-arm64")
    | select($post_merge != "covered")
    | select($post_merge != "true" or $p.platform == "macos-arm64" or $p.platform == "windows-arm64")
    | $p + {variant: $variant} | del(.pr)
    | if .variant == "e2e" and .shards then ((range(1; .shards + 1) as $i | . + {shard: $i}), (. + {multi: true})) else del(.shards) end]}
