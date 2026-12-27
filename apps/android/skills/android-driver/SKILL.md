---
name: android-driver
description: 'Use when a task needs the Android app on an emulator: build and install the debug app, launch it with debug flags, read the screen, tap, type, take PR screenshots, switch dark mode, font scale, right to left or rotation, read logcat, run the instrumented suites, or sign in to staging on Android. Drives memry-agent and memry-agent-min with the Android CLI and adb.'
---

# Android driver

Run `android init` once per machine when `android skills list --agent=<agent>` does not include `android-cli`. Do not commit its output to the repository.

## 1. Devices

Use `memry-agent` (API 37, Google Play, 16 KB pages) by default. Use `memry-agent-min` (API 31) when a task requires the minimum API level. `memry-kaan` belongs to Kaan. Never install on, start, stop, wipe, or address `memry-kaan`.

Resolve the running serial once and pin every `adb` and `android` call to it:

```bash
S=$(apps/android/scripts/avd-serial.sh memry-agent)
export ANDROID_SERIAL=$S
```

Pass `--device "$S"` to every `android` command.

When `avd-serial.sh` exits 1, start the emulator:

```bash
android emulator start memry-agent
```

Add `--headless` when no window is needed. Stop only an emulator that this session started, by name:

```bash
android emulator stop memry-agent
```

Create missing agent AVDs with:

```bash
apps/android/scripts/avd.sh
```

When `adb` is not on `PATH`, run it from `"$(android info sdk)/platform-tools/adb"`.

## 2. Build, install, launch

After a Rust core change, rebuild the Android native libraries first:

```bash
crates/memry-core/build-android.sh
```

Build and install the debug APK:

```bash
cd apps/android && ./gradlew :app:installDebug
```

Launch `MainActivity`:

```bash
adb shell am start -W -n com.memrynote.app.debug/com.memrynote.app.MainActivity
```

Pass debug flags from `DebugFlags` as `--ez memry.<flag> true` or `--es memry.<flag> <value>`. A running app receives new flags through `onNewIntent`. Only `com.memrynote.app.debug` talks to staging. Never install `release`.

`pnpm dev:android memry-agent` builds the core, starts the emulator if needed, installs the debug APK, launches `MainActivity`, and follows logcat.

## 3. Read the screen

Inspect the view hierarchy before acting:

```bash
android layout --device "$S" --flat -p
```

The output prints text, resource ids (the app's Compose `testTag` values), content descriptions, and bounds. Pass `--full` to include hidden nodes. Use the layout to pick targets and screenshots to inspect visuals.

## 4. Act

Tap, enter text, navigate, scroll, and swipe with the Android CLI:

```bash
android input tap --device "$S" --wait 5000 "id=<tag>"
android input text --device "$S" "<text>" "id=<tag>"
android input key --device "$S" back
android input scroll --device "$S" "id=<list tag>" --dir down --until "text=<row>"
android input swipe --device "$S" "id=<row tag>" --dir left
```

Selectors accept `id=`, `text=`, `desc=`, and `class=`. `android input text` replaces the field's existing text.

Use `adb` for gestures and raw typed key events:

```bash
adb shell input swipe <x> <y> <x> <y> 800
adb shell input draganddrop <x1> <y1> <x2> <y2> 1000
adb shell input text '<text with %s for spaces>'
```

Take coordinates from layout bounds, or annotate a screenshot and resolve a numbered label:

```bash
android screen capture --device "$S" --annotate -o /tmp/a.png
android screen resolve --screenshot /tmp/a.png --string "#<n>"
```

## 5. Screenshots for a PR

Capture PNGs under the gitignored `apps/android/build/screenshots/` directory in walkthrough order:

```bash
android screen capture --device "$S" -o apps/android/build/screenshots/<step>/<nn>-<name>.png
```

Publish PR screenshots on an orphan `pr-assets/<pr-number>-<slug>` branch that includes an empty `apps/landing/.gitkeep`, and link them in the PR body. A screen with `FLAG_SECURE` captures black unless the app launched with `--ez memry.allowSecureScreenshots true`. Never capture the recovery phrase.

## 6. Device states

Restore every device setting before the session ends.

- Dark mode on: `adb shell cmd uimode night yes` (restore: `adb shell cmd uimode night no`)
- Font scale 200%: `adb shell settings put system font_scale 2.0` (restore: `adb shell settings put system font_scale 1.0`)
- Right to left on API 33 and higher: `adb shell cmd locale set-app-locales com.memrynote.app.debug --locales ar-XB` (restore: `--locales en-US`)
- Right to left on `memry-agent-min` (API 31): `adb shell settings put global debug.force_rtl 1` followed by a relaunch (restore: `adb shell settings put global debug.force_rtl 0`)
- Rotation: `adb emu rotate` (four times returns to portrait)
- Window size: `adb shell wm size 1280x800` (restore: `adb shell wm size reset`)
- Animations off: `adb shell settings put global window_animation_scale 0`, `adb shell settings put global transition_animation_scale 0`, and `adb shell settings put global animator_duration_scale 0` (restore each to `1`)
- Offline: `adb shell svc wifi disable` and `adb shell svc data disable` (restore both with `enable`)
- Process death: press Home, run `adb shell am kill com.memrynote.app.debug`, then relaunch

## 7. Logs and files

Clear logcat before a check, then read app logs or crashes:

```bash
adb logcat -c
adb logcat -d --pid=$(adb shell pidof -s com.memrynote.app.debug)
adb logcat -d -s 'memry.app:*' 'memry.core:*'
adb logcat -d -b crash
```

Inspect persistent app files under `no_backup`:

```bash
adb shell run-as com.memrynote.app.debug ls -R no_backup
```

Logs attached to a PR must contain no note text, token, or recovery phrase.

## 8. Instrumented suites

Run the suites on `memry-agent`:

```bash
pnpm android:conformance
pnpm android:ui
```

Prefix `MEMRY_ANDROID_AVD=memry-agent-min` to target API 31. Check the printed skip count on every run: a skip is not a pass. Tests annotated with `@StagingAccount` require an emulator signed in to the staging test account.

## 9. Staging sign-in

Read `.agents/skills/staging-test-account/SKILL.md` (linked as `.pi/skills/staging-test-account/SKILL.md`) first. That skill owns the account, the OTP source, and the phrase handling rules.

1. Confirm `com.memrynote.app.debug` is installed: `adb shell pm list packages com.memrynote.app`.
2. Launch `MainActivity` and set `F=class=android.widget.EditText`.
3. Enter the staging email and request the code:

   ```bash
   android input text --device "$S" "kaan@memrynote.com" "$F"
   android input tap --device "$S" --wait 5000 "text=Send code"
   ```

4. Read the staging OTP per the staging-test-account skill, pipe it into `$F` without echoing it, and tap `text=Verify`.
5. On the recovery chooser, tap `text=Enter your recovery phrase`.
6. Pipe the recovery phrase directly from Keychain so it never appears in logs or transcripts, then tap `text=Unlock`:

   ```bash
   android input text --device "$S" "$(security find-generic-password -s memry-staging-test-phrase -w)" "$F"
   android input tap --device "$S" --wait 5000 "text=Unlock"
   ```

7. Confirm the vault opens and logcat shows the first sync with no error.

Sign-in survives `:app:installDebug` and both instrumented suites. `adb uninstall` or `pm clear` signs out and forces the next sign-in to register another staging device, so reuse a signed-in emulator.
