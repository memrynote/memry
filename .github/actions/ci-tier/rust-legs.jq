# Rust CI's OS matrix, from the plan job's tier outputs ($full, $macos, $intel, $post_merge, and $win
# and $mac, the rust_windows and rust_macos legs), $event, the run's event name, and the optional
# --arg base, the pull request's base branch, --arg ref, the run's ref, and --arg budget, the
# rust_budget output.
# scripts/ci-tier.test.mjs runs it for each event. The optional --arg warm (the daily cache-warm run)
# adds the legs that save a cargo entry: the `seams` leg of each OS the merge queue runs, the Linux
# `budget` leg, the windows-2022 `lint` leg, and the ubuntu-22.04 and windows-2022 partitions of the
# queue and the macos-15 partitions of a PR, whose test-archive jobs save each OS's suite build (no
# other run of feat/tauri-v2 builds those archives).
#
# Post-merge (the scheduled run of feat/tauri-v2): the legs the merge queue skips. Apple Silicon, every
# windows-11-arm leg and the Linux `perf` leg (the release perf budgets). `covered` (a push the queue
# passed, or a SHA a scheduled run already finished): none.
#
# Fast tier: Linux, plus Windows x64 and Apple Silicon when the diff can break them (`checks` adds
# that OS's lint and seams, `tests` its whole leg); the rest of Windows x64 runs in the merge
# queue, where a Windows-only failure ejects the PR. Full adds Windows x64, plus Apple Silicon unless
# the run is a merge-queue run (macos=false) and Intel only where intel is true (main, dispatch),
# except a dispatch of feat/tauri-v2: Nightly proptest runs the Intel suite there every night, and the
# Intel `all` leg (75 minutes, run 47541696952) set the length of that run with Apple Silicon.
# windows-11-arm and `perf` run on every full tier but the merge queue's: a windows-11-arm leg builds
# cold for about 70 minutes, the longest job of a queue round. A PR reaches the full tier only into
# main (no schedule covers main), with `full-ci`, or with an unreadable file list, and keeps them.
#
# Linux and Windows legs split in jobs that run in parallel: `lint` (fmt, clippy, doctests, the
# iOS feature check, line ceilings), `seams` (the live OS seams, the read pool release test, the sync
# harness, the agent MCP client, memry-ml, the worker and memry-cli) and the nextest suite in six
# partitions, ten on windows-2022: there a partition of six ran 8.7 minutes of tests after an 18-minute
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
# while every other leg ended by 37. Every other macOS leg (main pushes, PRs into main, the schedule,
# Intel) stays one `all` job.
# rust-ci.yml's plan job moves the partitions (the legs with a `partition`) to the test-partitions
# job, which runs them from the nextest archive that test-archive builds once per OS.
#
# Each leg carries the step groups it runs, which rust-ci.yml's steps test (`matrix.lint`, `matrix.seams`,
# `matrix.tests`, `matrix.perf`, `matrix.models`): a macOS `all` leg runs lint, seams and tests, a macOS
# `checks` leg lint and seams.
#
# The ML model steps (golden vectors, real embeds, the release smoke) run on the full tier only, in
# the one job per OS marked `models: true`. On Linux, Windows x64 and Windows ARM64 they run in a
# separate `part: "models"` job in parallel with `seams` (in `seams` they added ~12.5 min on
# windows-2022 and ~4.5 min on ubuntu-22.04). In the merge queue, `ubuntu-22.04` and `windows-2022`
# models run only when `$models == "true"` (ML/worker/media/vectors/Cargo/rust-ci changed); the
# 6-hourly post-merge schedule runs them for every SHA so queue + schedule covers a full push.
def lint($os): {os: $os, part: "lint", lint: true};
def seams($os): {os: $os, part: "seams", seams: true};
def models($os): {os: $os, part: "models", models: true};
def budget($os): if $os == "ubuntu-22.04" then {os: $os, part: "budget", budget: true} else empty end;
def split_mac: ($event == "pull_request" and (($ARGS.named.base // "") | . != "" and . != "main")) or $event == "workflow_dispatch";
def partitions($os; $n): range(1; $n + 1) | {os: $os, part: "tests", partition: "\(.)/\($n)", tests: true};
def mac_partitions: partitions("macos-15"; 4);
def leg($os): if $os == "macos-15" and split_mac then (lint($os), seams($os), mac_partitions)
  elif ($os | startswith("macos")) then {os: $os, part: "all", lint: true, seams: true, tests: true}
  else (lint($os), seams($os), budget($os), partitions($os; if $os == "windows-2022" then 10 else 6 end)) end;
def with_models: ($ARGS.named.models // "true") == "true";
def with_budget: ($ARGS.named.budget // "true") == "true";
def with_intel: $intel == "true" and ($event != "workflow_dispatch" or ($ARGS.named.ref // "") != "refs/heads/feat/tauri-v2");
def full_leg($os): if ($os | startswith("macos")) then
    leg($os) | if .part == "seams" or .part == "all" then . + {models: true} else . end
  elif $os == "windows-11-arm" or with_models then (leg($os), models($os))
  else leg($os) end;
def perf_leg: {os: "ubuntu-22.04", part: "perf", perf: true};
def off_queue: $event != "merge_group";
def warm_legs: [(["ubuntu-22.04", "windows-2022"])[] | full_leg(.)]
  | map(select(.part == "seams" or .part == "budget" or (.part == "lint" and .os == "windows-2022") or .partition))
  + [mac_partitions];
(if $post_merge == "covered" then
  []
elif $post_merge == "true" then
  [((if $macos == "true" then ["macos-15"] else [] end) + ["windows-11-arm"])[] | full_leg(.)]
  + [models("ubuntu-22.04"), models("windows-2022"), perf_leg]
elif $full == "true" then
  [(["ubuntu-22.04"]
    + (if $macos == "true" then ["macos-15"] else [] end)
    + (if with_intel then ["macos-15-intel"] else [] end)
    + ["windows-2022"]
    + (if off_queue then ["windows-11-arm"] else [] end))[] | full_leg(.)]
  + (if off_queue then [perf_leg] else [] end)
else
  [leg("ubuntu-22.04") | select(.part != "budget" or with_budget)]
  + (if $win == "checks" then [lint("windows-2022"), seams("windows-2022")] elif $win == "tests" then [leg("windows-2022")] else [] end)
  + (if $mac == "checks" then [{os: "macos-15", part: "checks", lint: true, seams: true}] elif $mac == "tests" then [leg("macos-15")] else [] end)
end
) + (if ($ARGS.named.warm // "false") == "true" then warm_legs else [] end)
