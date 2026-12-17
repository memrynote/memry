# MemryCore for Android

The `:memry-core` Android library is registered by `apps/android/settings.gradle.kts`.
It uses the pinned UniFFI output `src/main/kotlin/com/memrynote/core/memry_core.kt`
directly. Regenerate it from the repository root with
`crates/memry-core/build-android.sh --bindings-only`; do not hand-edit it.

Build both JNI libraries with `crates/memry-core/build-android.sh`. That script
checks the ARM64 and x86_64 slices before publishing them under the ignored
`src/main/jniLibs` directory. Gradle never substitutes a host library or invokes
Cargo. It requires the generated Kotlin for compilation, and both nonempty JNI
slices for packaging. `--link-only=x86_64` does not supply packaging inputs.

The debug AAR contains the two MemryCore libraries; an app consuming the Gradle
project also receives the pinned JNA Android AAR. The AAR alone is not an
installed or runnable APK. Use an installed JDK 21 and the SDK/NDK in the
catalog. A real device/emulator is required to prove JNA loading and UniFFI
checksums; packaging does not replace those checks.
