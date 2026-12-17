# Rust CI's OS matrix, from the plan job's tier outputs ($full, $macos, $intel, $post_merge, and $win
# and $mac, the rust_windows and rust_macos legs), $event, the run's event name, and the optional
# --arg base, the pull request's base branch, --arg ref, the run's ref, and --arg budget, the
# rust_budget output.
# scripts/ci-tier.test.mjs runs it for each event. The optional --arg warm (the daily cache-warm run,
# a warm dispatch, and a push to feat/tauri-v2 that changes a cache-key input or finds an entry
# missing) adds the legs that save a cargo entry PRs restore (#7682), each marked `writer`:
# - ubuntu-22.04 `seams` (the Linux checks entry), marked `harness` too so the entry also holds the
#   `harness` leg's build;
# - ubuntu-22.04 `budget` (the budget entry: its release build shares nothing with the checks entry's
#   debug one, #7745);
# - the ubuntu-22.04 `app` test leg, which also builds the core and desktop groups so its entry
#   serves all ten Linux test legs (#7683);
# - windows-2022 and macos-15 `seams` (their checks entries) and partition 1 of their suites, which
#   brings in test-archive, the writer of their archive entries (#7734).
# windows-11-arm and macos-15-intel have no writer: they run only on the full tier, cold.
# No other leg saves one.
#
# `covered` (a push to feat/tauri-v2, or a SHA a scheduled run already passed): no leg but the warm
# ones. The scheduled run of feat/tauri-v2 that tests its SHA is a full run (#7681).
#
# Fast tier: Linux, plus Windows x64 and Apple Silicon when the diff can break them (`checks` adds
# that OS's lint and seams, `tests` its whole leg); the rest of Windows x64 runs on the 6-hourly
# schedule after the merge. Full adds Windows x64, Apple Silicon (macos is false only on a covered
# run), windows-11-arm, the Linux `perf` leg (the release perf budgets), and Intel only where intel
# is true (main, dispatch), except a dispatch of feat/tauri-v2: Nightly proptest runs the Intel suite
# there every night, and the Intel `all` leg (75 minutes, run 47541696952) set the length of that
# run with Apple Silicon. A PR reaches the full tier only into main (no schedule covers main), with
# `full-ci`, or with an unreadable file list.
#
# Linux and Windows legs split in jobs that run in parallel: `lint` (fmt, clippy, doctests, the
# iOS feature check, line ceilings), `seams` (the live OS seams, the read pool release test, the
# agent MCP client, memry-ml, the worker and memry-cli), on Linux `harness` (the sync harness: 8 of
# seams' 17 minutes, #7745) and the nextest suite: on Linux
# in the ten legs of linux_tests below, ten partitions on windows-2022, six on windows-11-arm: there a partition of six ran 8.7 minutes of tests after an 18-minute
# archive build and set the length of the merge queue's Rust CI (28 minutes at p50, 28 to 29 Nov).
# `checks` was lint and seams in one job, 59 to 62 minutes cold. Linux adds `budget`,
# the calendar range budget's release build and run: inside `seams` it took 18 to 22 of the leg's 32
# to 48 minutes and set the length of every Rust CI run after #5904 (runs 46058633973, 46066546747,
# 46070972308). A fast-tier PR runs `budget` only when its diff touches what it times (tier.sh
# rust_budget); every full run keeps it. The Apple Silicon leg of a PR into any base but main splits the same way, with the
# suite in four partitions: as one `all` job it took about 100 minutes (run 45986308547: clippy 17,
# the suite 57, the seams 20), and every round let other PRs land first. Four, because the suite
# runs 31 minutes on one runner, so a partition runs about 8, and the macOS pool ran up to 20 jobs
# with no queue wait over a minute (27 Nov, 02:14 to 13:40 UTC). A dispatch splits it the same way:
# as one `all` job it ran 77 minutes (run 47541696952: clippy 14, clippy e2e 7.7, the suite 54.6)
# while every other leg ended by 37. Scheduled and promoted runs also split Apple Silicon: the
# serial job exceeded two hours (#7791). Main pushes, PRs into main and Intel keep one `all` job.
# rust-ci.yml's plan job moves the partitions (the legs with a `partition`) out of lint-and-test: the
# Linux ones to rust-tests-linux, the others to the test-partitions job of their OS, which runs them
# from the nextest archive that test-archive builds once per OS.
#
# Linux (#7683): each leg builds and runs one package group, with no archive. One archive job then
# its shards took 29.5 minutes at the median, a build of the whole suite (15.5 on a cache hit) before
# any test ran. The groups follow the dependency graph (desktop needs core; the app crates need
# desktop) and the tests' run time, so desktop gets eight slices. `-p` resolves features over the
# group only, so each group names the features the unified build gave its crates: memry-core's
# `vec` in core (memry-desktop turns it on), and memry-core's `test-support` and memry-desktop's
# `test-hooks` and `import-crash-points` in app (memry-desktop's dev-dependencies turn them on).
# memry-web depends on no memry crate, so it takes no feature of its own.
#
# Each leg carries the step groups it runs, which rust-ci.yml's steps test (`matrix.lint`, `matrix.seams`,
# `matrix.harness`, `matrix.budget`, `matrix.tests`, `matrix.perf`, `matrix.models`): a macOS `all` leg runs lint, seams and tests, a macOS
# `checks` leg lint and seams.
#
# The ML model steps (golden vectors, real embeds, the release smoke) run on the full tier only, in
# the one job per OS marked `models: true`. On Linux, Windows x64 and Windows ARM64 they run in a
# separate `part: "models"` job in parallel with `seams` (in `seams` they added ~12.5 min on
# windows-2022 and ~4.5 min on ubuntu-22.04). `ubuntu-22.04` and `windows-2022` models run when
# `$models == "true"`, which every full run sets; the 6-hourly schedule runs them on the branch HEAD.
def lint($os): {os: $os, part: "lint", lint: true};
def seams($os): {os: $os, part: "seams", seams: true};
def harness($os): {os: $os, part: "harness", harness: true};
def models($os): {os: $os, part: "models", models: true};
def budget($os): if $os == "ubuntu-22.04" then {os: $os, part: "budget", budget: true} else empty end;
def split_mac: $post_merge == "true" or ($event == "pull_request" and (($ARGS.named.base // "") | . != "" and . != "main")) or $event == "workflow_dispatch";
def partitions($os; $n): range(1; $n + 1) | {os: $os, part: "tests", partition: "\(.)/\($n)", tests: true};
def mac_partitions: partitions("macos-15"; 4);
def linux_groups: [
  {group: "core", packages: "-p memry-core -p memry-media -p memry-test-kit -p memry-web", features: "memry-core/markdown,memry-core/vec", slices: 1, doc: "-p memry-core -p memry-media -p memry-web"},
  {group: "desktop", packages: "-p memry-desktop -p memry-desktop-kernel", features: "memry-core/markdown", slices: 8, doc: "-p memry-desktop -p memry-desktop-kernel"},
  {group: "app", packages: "-p memry-tauri -p memrynote-cli -p xtask", features: "memry-core/markdown,memry-core/test-support,memry-desktop/test-hooks,memry-desktop/import-crash-points", slices: 1, doc: "-p memry-tauri"}
];
# Slice 1 runs the former Linux lint doctests. Include memry-media so Cargo keeps the nextest
# build's flate2, crc32fast and num-traits features instead of rebuilding six crates (#7755).
def linux_tests: linux_groups[] | . as $g | range(1; $g.slices + 1)
  | {os: "ubuntu-22.04", part: "tests", group: $g.group, packages: $g.packages, features: $g.features, partition: "\(.)/\($g.slices)", tests: true}
    + (if . == 1 then {doc: $g.doc} else {} end);
def leg($os): if $os == "macos-15" and split_mac then (lint($os), seams($os), mac_partitions)
  elif ($os | startswith("macos")) then {os: $os, part: "all", lint: true, seams: true, tests: true}
  elif $os == "ubuntu-22.04" then (lint($os), seams($os), harness($os), budget($os), linux_tests)
  else (lint($os), seams($os), budget($os), partitions($os; if $os == "windows-2022" then 10 else 6 end)) end;
def with_models: ($ARGS.named.models // "true") == "true";
def with_budget: ($ARGS.named.budget // "true") == "true";
def with_intel: $intel == "true" and ($event != "workflow_dispatch" or ($ARGS.named.ref // "") != "refs/heads/feat/tauri-v2");
def full_leg($os): if ($os | startswith("macos")) then
    leg($os) | if .part == "seams" or .part == "all" then . + {models: true} else . end
  elif $os == "windows-11-arm" or with_models then (leg($os), models($os))
  else leg($os) end;
def perf_leg: {os: "ubuntu-22.04", part: "perf", perf: true};
# The cargo entry of the Linux test legs has one writer, the warm `app` leg: its job also builds the
# core and desktop groups (`fill`, the other groups' packages and features), so the entry holds the
# dependencies of all ten legs at their feature sets. The warm `seams` leg runs the harness steps too,
# so the checks entry it saves holds the build of both legs that restore it.
def warm_legs: [leg("ubuntu-22.04") | select(.part == "seams" or .part == "budget" or .group == "app")
  | if .group == "app" then . + {writer: true, fill: [linux_groups[] | select(.group != "app") | "\(.packages) --features \(.features)"]}
    elif .part == "seams" then . + {writer: true, harness: true}
    else . + {writer: true} end]
  + [seams("windows-2022"), seams("macos-15"), (partitions("windows-2022"; 10), mac_partitions | select(.partition | startswith("1/")))
    | . + {writer: true}];
(if $post_merge == "covered" then
  []
elif $full == "true" then
  [(["ubuntu-22.04"]
    + (if $macos == "true" then ["macos-15"] else [] end)
    + (if with_intel then ["macos-15-intel"] else [] end)
    + ["windows-2022", "windows-11-arm"])[] | full_leg(.)]
  + [perf_leg]
else
  [leg("ubuntu-22.04") | select(.part != "budget" or with_budget)]
  + (if $win == "checks" then [lint("windows-2022"), seams("windows-2022")] elif $win == "tests" then [leg("windows-2022")] else [] end)
  + (if $mac == "checks" then [{os: "macos-15", part: "checks", lint: true, seams: true}] elif $mac == "tests" then [leg("macos-15")] else [] end)
end
) | if $ARGS.named.warm != "true" then .
elif $post_merge == "true" then
  # Reuse the full run's seams (including models) and first partition instead of running them twice.
  map(if .os == "macos-15" and (.seams or .partition == "1/4") then . + {writer: true} else . end)
  + (warm_legs | map(select(.os != "macos-15")))
else . + warm_legs end
