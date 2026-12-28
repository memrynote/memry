# MemryCore (Android / Kotlin module)

Wraps the Rust core as a local Gradle library module (`:memry-core`) for `apps/android`.

- `src/main/jniLibs/{arm64-v8a,x86_64}/libmemry_core.so` — built by
  `crates/memry-core/build-android.sh`, gitignored.
- `src/main/kotlin/com/memrynote/core/memry_core.kt` — UniFFI-generated Kotlin,
  committed. `rust-ci.yml` regenerates and diffs it; edit the Rust, not the
  Kotlin. This directory holds no hand-written source files.

Rebuild after any change to the UniFFI surface:

```sh
crates/memry-core/build-android.sh
```

Or regenerate the Kotlin bindings alone (no NDK required):

```sh
crates/memry-core/build-android.sh --bindings-only
```
