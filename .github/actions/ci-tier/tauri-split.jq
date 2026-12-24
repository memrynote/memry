# Splits tauri-builds.jq's matrix for Desktop Tauri CI's build jobs and per-OS sharded e2e chains.
# A leg without `shard` or `multi` runs in `build` (debug builds, unsharded e2e platforms). Each
# sharded platform (`linux-x64`, `windows-x64`, `windows-arm64`, `macos-arm64`) gets its own
# `e2e_build_<os>` and `e2e_<os>` pair so Linux e2e shards start immediately when Linux finishes
# building instead of waiting for Windows or macOS.
# scripts/ci-tier.test.mjs runs it.
{
  build: {include: [.include[] | select(.shard == null and .multi == null)]},
  e2e_build_linux: {include: [.include[] | select(.platform == "linux-x64" and .shard == 1) | del(.shard)]},
  e2e_linux: {include: [.include[] | select(.platform == "linux-x64" and (.shard != null or .multi != null))]},
  e2e_linux_any: any(.include[]; .platform == "linux-x64" and .shard != null),
  e2e_build_windows: {include: [.include[] | select(.platform == "windows-x64" and .shard == 1) | del(.shard)]},
  e2e_windows: {include: [.include[] | select(.platform == "windows-x64" and (.shard != null or .multi != null))]},
  e2e_windows_any: any(.include[]; .platform == "windows-x64" and .shard != null),
  e2e_build_windows_arm64: {include: [.include[] | select(.platform == "windows-arm64" and .shard == 1) | del(.shard)]},
  e2e_windows_arm64: {include: [.include[] | select(.platform == "windows-arm64" and (.shard != null or .multi != null))]},
  e2e_windows_arm64_any: any(.include[]; .platform == "windows-arm64" and .shard != null),
  e2e_build_macos: {include: [.include[] | select(.platform == "macos-arm64" and .shard == 1) | del(.shard)]},
  e2e_macos: {include: [.include[] | select(.platform == "macos-arm64" and (.shard != null or .multi != null))]},
  e2e_macos_any: any(.include[]; .platform == "macos-arm64" and .shard != null)
}
