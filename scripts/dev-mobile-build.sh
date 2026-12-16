# Sourced by both dev launchers. Hold the generator's staging lock until
# the caller closes fd 9 after its last Xcode read, or exits on failure.
mkdir -p "$repo_root/crates/target"
exec 9>"$repo_root/crates/target/.xcframework.lock"
lockf 9
MEMRY_XCFRAMEWORK_LOCKED=1 "$repo_root/crates/memry-core/build-xcframework.sh" "$1"
