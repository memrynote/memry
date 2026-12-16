# Desktop Tauri CI's build matrix, from the plan job's tier outputs ($full, $macos, $intel,
# $post_merge, $e2e_only, and $win and $mac, the tauri_windows and tauri_macos legs) and the optional
# --arg event, the run's event name. scripts/ci-tier.test.mjs runs it for each event. The scheduled run
# of feat/tauri-v2 is a full run (#7681); `covered` (a SHA a scheduled run already passed) builds
# nothing, except on a push to feat/tauri-v2: there Linux x64 refills after each merge
# and a warm push also refills the measured Windows and Apple Silicon caches (#7776).
#
# Fast tier: linux-x64, plus windows-x64 and macos-arm64 when the diff can break them (`checks` adds
# that platform's debug build and launch smoke, `tests` its e2e specs too). The fast tier builds
# linux-x64 and windows-x64 e2e legs only for an e2e-only diff ($e2e_only): the 6-hourly schedule
# runs them on the branch HEAD, not on each merged SHA on its own (#3517, #7681). macos-arm64 keeps its e2e legs under `tests`, so code
# that can break macOS runs its macOS e2e before the merge (#7001). A spec mixed with app code waits
# for the schedule unless the PR adds `full-ci`, which runs them all. Full: every platform, minus
# Intel unless intel is true (main, dispatch). macos-x64 has no e2e leg: nothing downloads it.
# windows-arm64 (debug took ~23-26 min and e2e ~29 min, mostly in pnpm disk I/O and cold Rust build
# on the runner's single drive) runs on the full tier only: the schedule and `full-ci`.
# Every platform splits its single-device e2e specs into 8 LPT-balanced shards (`MEMRY_E2E_SHARD`),
# all sharing one per-OS e2e build, so every platform runs the same spec groups. Beside them
# `multis` parallel `multi: <n>` legs run `test:e2e:multi`, its two-device specs split by recorded
# seconds. Runners are free and jobs start at once (0.1 min queue), so the legs are sized by time:
# in the full runs of 16 Dec, macos-arm64's 4 shards took 20-38 min each and its second multi leg
# 34, and they set the Desktop Tauri CI gate near 60 min; windows-arm64's 3 shards took 22-34, and
# the second multi leg 28 on linux-x64 and 32 on windows-x64. 8 shards and 4 multi legs bring each
# near half. No multi leg gets below the slowest two-device file (676 s, TWO_DEVICE_SECONDS).
# windows-arm64 keeps one multi leg: it skips nearly every two-device spec and took 4-6 min.
[
  {platform: "macos-arm64", os: "macos-15", triple: "aarch64-apple-darwin", on: ($macos == "true"), pr: $mac, shards: 8, multis: 4},
  {platform: "macos-x64", os: "macos-15-intel", triple: "x86_64-apple-darwin", on: ($intel == "true"), pr: "none"},
  {platform: "windows-x64", os: "windows-2022", triple: "x86_64-pc-windows-msvc", on: true, pr: $win, shards: 8, multis: 4},
  {platform: "windows-arm64", os: "windows-11-arm", triple: "aarch64-pc-windows-msvc", on: true, pr: "none", shards: 8, multis: 1},
  {platform: "linux-x64", os: "ubuntu-22.04", triple: "x86_64-unknown-linux-gnu", on: true, pr: "tests", shards: 8, multis: 4},
  {platform: "linux-arm64", os: "ubuntu-22.04-arm", triple: "aarch64-unknown-linux-gnu", on: true, pr: "none"}
]
| if $post_merge == "covered" then
    map(select($ARGS.named.event == "push" and
      (.platform == "linux-x64" or ($ARGS.named.warm == "true" and
        (.platform == "macos-arm64" or .platform == "windows-x64" or .platform == "windows-arm64")))))
  else
    map(select(.on and ($full == "true" or .pr != "none")))
  end
| map(del(.on))
| {include: [.[] | . as $p | ("debug", "e2e") as $variant
    | select($full == "true" or $variant == "debug"
        or ($p.pr == "tests" and ($e2e_only == "true" or $p.platform == "macos-arm64")))
    | select($p.platform != "macos-x64" or $variant != "e2e")
    | select($post_merge != "covered" or $variant == "debug")
    | $p + {variant: $variant} | del(.pr)
    | if .variant == "e2e" and .shards
      then ((range(1; .shards + 1) as $i | del(.multis) + {shard: $i}), (range(1; .multis + 1) as $m | . + {multi: $m}))
      else del(.shards, .multis) end]}
