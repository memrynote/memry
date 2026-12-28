Outcome: undecided

# S09 — Android editor architecture spike

## Question

Which per-block rich text editor implementation should Step 18 (#4568) build on over `EditableBlockField` and `BlockFieldHandle`:

- **Candidate A**: Jetpack Compose `BasicTextField` over `TextFieldState` with `OutputTransformation` and `InputTransformation` (tested with variant **A1**, key-event Backspace@0, and variant **A2**, leading `U+200B` sentinel Backspace@0).
- **Candidate B**: Platform `android.widget.EditText` subclass (`BlockEditText`) with tagged spans (`MemrySpan` + `ChipReplacementSpan`) hosted in `AndroidView(onReset = ...)`.

A document-wide single editor and a WebView bridge were rejected before the spike because `memry-core`'s write surface (`BlockEdit`) is block-addressed.

## Harness

- Debug-only source under `apps/android/app/src/debug/kotlin/com/memrynote/app/spike/editor/` (`EditorSpikeActivity` declared in `apps/android/app/src/debug/AndroidManifest.xml` with `android:exported="false"` and `android:windowSoftInputMode="adjustResize"`). Zero classes under `com.memrynote.app.spike` enter `:app:assembleRelease`.
- Seeded 2,000-block generator (`SpikeDocumentGenerator`) using Step 08 design tokens (`MemryTheme`, `Tokens`) and generated `com.memrynote.core.Block` / `InlineRun` / `BlockProp` data types, opening no vault.
- Body layout: one `LazyColumn` with `key = { "b:${block.id}" }` and `contentType = { block.kind }`, matching Step 16 (#4566).
- Instrumented tests live under `apps/android/app/src/androidTest/kotlin/com/memrynote/app/spike/editor/` gated behind `-e memrySpike 1` (`pnpm android:spike:editor`) and excluded from `pnpm android:ui` (`notPackage=com.memrynote.app.spike`).
- On Google Play `user` builds (`memry-agent` API 37 and `memry-agent-min` API 31), `adb shell am start` cannot start a non-exported activity (uid 2000 permission denial); shell walkthroughs (Gboard, `dumpsys gfxinfo`, `dumpsys meminfo`, TalkBack) launch `EditorSpikeActivity` through `com.memrynote.app.spike.driver.EditorSpikeDriverTest#launchAndHold`, excluded from both `pnpm android:ui` and `pnpm android:spike:editor`.

## Conditions

| Field                 | `memry-agent` (API 37)                                                              | `memry-agent-min` (API 31)                                                                   |
| --------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Build fingerprint     | `google/sdk_gphone16k_arm64/emu64a16k:17/CE2A.260420.051.A2/16418371:user/dev-keys` | `google/sdk_gphone64_arm64/emulator64_arm64:12/SE1A.220203.002.A1/8151367:user/release-keys` |
| ABI / Screen          | `arm64-v8a`, `1080x2400` (16 KB pages)                                              | `arm64-v8a`, `1080x2400`                                                                     |
| Default IME           | `com.google.android.inputmethod.latin/...LatinIME`                                  | `com.google.android.inputmethod.latin/...LatinIME`                                           |
| Gboard `versionName`  | `17.2.2.895242737-preload-arm64-v8a`                                                | `10.8.03.382062350-preload-arm64-v8a`                                                        |
| TalkBack package      | `com.google.android.marvin.talkback` installed                                      | Not preinstalled on emulator image                                                           |
| Compose BOM / libs    | `2026.09.00` (`foundation-android:1.12.1`, `ui-android:1.12.1`)                     | `2026.09.00` (`foundation-android:1.12.1`, `ui-android:1.12.1`)                              |
| Kotlin / AGP          | `2.4.21` / `9.5.1`                                                                  | `2.4.21` / `9.5.1`                                                                           |
| Host machine          | Apple M5 Pro (15 cores, 48 GB RAM), macOS 27.0 (`26A428`)                           | Same host                                                                                    |
| Host load during runs | `18.2` to `52.4` (brief spike to `254.9` during concurrent worktree builds)         | `41.3` to `44.3`                                                                             |
| Base commit           | `813bc4ca6431dc984fa2da82d44611a9c1636a9d`                                          | `813bc4ca6431dc984fa2da82d44611a9c1636a9d`                                                   |

## Contract rules (1 to 7)

| Rule                            | A1 (API 37 / 31) | A2 (API 37 / 31) | B (API 37 / 31)   | Notes                                                                                                                                      |
| ------------------------------- | ---------------- | ---------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. `proposed` pre-change & drop | PASS / PASS      | PASS / PASS      | PASS / FAIL*      | *API 31 B failed before `View.requestFocus()` selection-order fix                                                                          |
| 2. `backspaceAtStart` soft + hw | FAIL / FAIL      | PASS / PASS      | PASS / PASS*      | A1 missed soft `deleteSurroundingText(1, 0)` (`soft=0, hw=1`); A2 passed both (`soft=1, hw=1`); *B API 31 passed M4 after requestFocus fix |
| 3. `render` clamp & dirty guard | PASS / PASS      | PASS / PASS      | PASS / PASS       | All passed                                                                                                                                 |
| 4. Handle mutations & IME sync  | PASS / PASS      | PASS / PASS      | PASS / PASS       | All passed                                                                                                                                 |
| 5. Chip U+FFFC, 1-BS, no bleed  | PASS / PASS      | PASS / PASS      | PASS / FAIL*      | *API 31 B selection clobber on focus                                                                                                       |
| 6. `detached` last text & sel   | PASS / PASS      | PASS / PASS      | PASS / PASS       | A2 preserves last focused selection during detach                                                                                          |
| 7. Block kind change handover   | PASS / PASS      | PASS / PASS      | **CRASH / CRASH** | B crashes on `Activity.onDestroy()` (`SlotWriter.moveSlotGapTo`, `index=-56`)                                                              |

## Measurements (M1 to M10)

Gate rows are marked **(gate)**. Candidate A uses variant **A2** (sentinel) because A1 failed Rule 2 / M4 on both APIs.

| Id             | Candidate A (A2) — API 37                                                                                                                                                                       | Candidate A (A2) — API 31                                                                                                                                                 | Candidate B — API 37                                                                                                                                                                              | Candidate B — API 31                                                                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1 (gate)**  | **PASS** — 5/5 scripts x idle+restyle; real Gboard en                                                                                                                                           | **PASS** — 5/5 scripts x idle+restyle; real Gboard 10.8 en (`Teh` -> `The `, `quick`, glide `an`)                                                                         | **PASS** — 5/5 scripts x idle+restyle; real Gboard en                                                                                                                                             | **PASS** — 5/5 scripts x idle+restyle; real Gboard 10.8 en                                                                                                                      |
| **M2 (gate)**  | **PASS** — dirty + clean peer edit (`latin`, `pinyin`)                                                                                                                                          | **PASS** — dirty + clean peer edit (`latin`, `pinyin`)                                                                                                                    | **PASS** — dirty + clean peer edit (`latin`, `pinyin`)                                                                                                                                            | **FAIL** — API 31 `EditText` + Gboard 10.8 composing/selection desync after `setText` (`clean` final `'!'`, `dirty/pinyin` overwrote `'Hello'`)                                 |
| **M3 (gate)**  | **FAIL** — 50 cycles: `restingImePx=883`, `minImePx=0`, `167/2369` zero frames (`112` drops); `immDropped=false`, `focusMismatches=0`, `splitTailLen=49`                                        | **FAIL** — 50 cycles: `restingImePx=877`, `minImePx=0`, `812/1970` zero frames (`102` drops); `immDropped=false`, `focusMismatches=0`, `splitTailLen=49`                  | **PASS** — 50 cycles: `restingImePx=883`, `minImePx=883`, `0/1277` drops, `immDropped=false`, `focusMismatches=0`, `splitTailLen=49`                                                              | **PASS** — 50 cycles: `restingImePx=877`, `minImePx=877`, `0/1307` drops, `immDropped=false`, `focusMismatches=0`, `splitTailLen=49`                                            |
| **M4 (gate)**  | **PASS (A2)** — 4/4 scripted+hw; real Gboard BS on empty (`5->4 blk`) and non-empty (`4->3 blk`). (A1: FAIL `soft=0`)                                                                           | **PASS (A2)** — 4/4 scripted+hw; real Gboard 10.8 BS on empty (`5->4 blk`) and non-empty (`4->3 blk`). (A1: FAIL `soft=0`)                                                | **PASS** — 4/4 scripted+hw; real Gboard BS on empty (`5->4 blk`) and non-empty (`4->3 blk`)                                                                                                       | **PASS** scripted+hw (after `requestFocus` fix); real Gboard 10.8 tap-focus missed empty `blk-4`                                                                                |
| **M5**         | **PASS** — Select-all stays in block; `Format: Bold`/`Italic` applied; API 37 `Read aloud` pushed `Format` into overflow                                                                        | **PASS** — Select-all stays in block; `Format: Bold` visible directly on top-level toolbar                                                                                | **PASS** — Select-all stays in block; `Format: Bold` and `Format: Italic` directly on top-level toolbar                                                                                           | **PASS** — Select-all stays in block; `Format: Bold` and `Format: Italic` directly on top-level toolbar                                                                         |
| **M6 (gate)**  | **PASS** — all block/mark/heading+10chars/composing-guard + real Gboard `# ` -> `Helloworld`                                                                                                    | **PASS** — all scripted cases + real Gboard 10.8 `# ` -> `helloworld`                                                                                                     | **FAIL (CRASH)** — assertions pass, then `Activity.onDestroy()` crashes in `SlotWriter.moveSlotGapTo(SlotTable.kt:4483)`                                                                          | **FAIL (CRASH)** — identical `SlotWriter.moveSlotGapTo(SlotTable.kt:4483)` crash on `Activity.onDestroy()`                                                                      |
| **M7**         | **PASS** — `undoSteps=2` (`['one two three four five', '']`), `canUndoAfterCommit=false`                                                                                                        | **PASS** — `undoSteps=2`, `canUndoAfterCommit=false`                                                                                                                      | **PASS** — `undoSteps=8`, `canUndoAfterCommit=false`                                                                                                                                              | **PASS** — `undoSteps=8`, `canUndoAfterCommit=false`                                                                                                                            |
| **M8**         | **PASS** — `Tab`, `ShiftTab`, `Bold`, `Italic`, `Underline`, `Escape`, `Enter` received; edge arrows safe                                                                                       | **PASS** — `Tab`, `ShiftTab`, `Bold`, `Italic`, `Underline`, `Undo`, `Redo`, `Enter` received; edge arrows safe                                                           | **PASS** — all 9 `EditorKey` values received; edge arrows safe                                                                                                                                    | **PASS** — `Tab`, `ShiftTab`, `Bold`, `Italic`, `Underline`, `Undo`, `Redo`, `Enter` received; edge arrows safe                                                                 |
| **M9 (gate)**  | (a) `416.7ms`; **(b) FAIL** `49.6%`–`91.4%` jank (`frames/37/A-fling.txt`); (c) **PASS** `p50=2.89ms, p95=17.22ms, max=30.87ms`; (d) **PASS** `live=8/22`; (e) PSS `96.2->97.0MB`; (f) **PASS** | (a) `1592.6ms`; (b) `0%` reported jank (59 frames, `p50=101ms`); (c) **PASS** `p50=7.14ms, p95=41.54ms`; (d) **PASS** `live=8/22`; (e) PSS `101.0->103.9MB`; (f) **PASS** | (a) `278.1ms`; **(b) FAIL** `49.3%`–`97.4%` jank (`frames/37/B-fling.txt`); (c) **PASS** `p50=15.34ms, p95=35.62ms, max=48.14ms`; (d) **PASS** `live=6/16`; (e) PSS `106.5->96.6MB`; (f) **PASS** | (a) `716.5ms`; (b) `0%` reported jank (44 frames, `p50=133ms`); **(c) FAIL** `p50=19.47ms, p95=60.14ms > 50ms`; (d) **PASS** `live=8/22`; (e) PSS `94.2->101.8MB`; (f) **PASS** |
| **M10 (gate)** | **PASS** — semantics + TalkBack XML + focus screens (`talkback/37/A-nodes.xml`)                                                                                                                 | **PASS** — semantics + `uiautomator dump` (`talkback/31/A-nodes.xml`; TalkBack APK absent on API 31 image)                                                                | **PASS** — `AccessibilityNodeInfo` + TalkBack XML + focus screens (`talkback/37/B-nodes.xml`)                                                                                                     | **PASS** — `AccessibilityNodeInfo` + `uiautomator dump` (`talkback/31/B-nodes.xml`)                                                                                             |

## Reading of the figures

### 1. Why Candidate A (A2) fails M3 on both APIs

Inspecting `AndroidPlatformTextInputSession` and `TextInputServiceAndroid.processInputCommands` bytecode in `androidx.compose.ui:ui-android:1.12.1` confirmed a Compose framework vsync race, independent of `InterceptPlatformTextInput`:

1. When focus leaves `BasicTextField` #1, `TextFieldDecoratorModifierNode.disposeInputSession()` cancels the active job, whose `finally` synchronously calls `textInputService.stopInput()`, queuing `StopInput` on the next Choreographer frame.
2. When focus enters `BasicTextField` #2, `startInputSession()` launches a coroutine that suspends on `SessionMutex.withSessionCancellingPrevious` (`cancelAndJoin()`) before calling `textInputService.startInput()`.
3. Whenever Choreographer runs `processInputCommands()` before the new coroutine resumes (~50% of transitions across 200 handoffs per run), `[StopInput]` executes alone and calls `setKeyboardVisibleImmediately(false)`, dropping `WindowInsets.ime.bottom` to `0px` (`ime_visible=false`) for 1–2 frames (`focus/37/A-ime-bottom.csv`, `focus/31/A-ime-bottom.csv`).
4. `InputMethodManager.isActive` never dropped and focus landed in the expected block on 50/50 cycles on both APIs, but the `imeBottom >= restingBottom` invariant failed deterministically. Candidate B's native `View.requestFocus()` handoff had **0 drops across 2,584 frames** on API 37 and API 31 combined.

### 2. Why Candidate B crashes Rule 7 and M6 on both APIs

Under the required `LazyColumn(key = { "b:${block.id}" }, contentType = { block.kind })` rule, converting a block in place (for example `paragraph` -> `bulletListItem` or `heading`) changes `contentType` while keeping the same `key` and switching `SpikeBlockRow` branches (`Box { ViewBlockField }` -> `Row { Text; ViewBlockField }`). Every test assertion passes, then `Activity.onDestroy()` crashes the process in `LayoutNodeSubcompositionsState.disposeCurrentNodes -> CompositionImpl.dispose -> SlotTable.clear -> SlotWriter.moveSlotGapTo(SlotTable.kt:4483)` with `ArrayIndexOutOfBoundsException: length=320; index=-56`.

Controlled ablation proved the exact trigger:

- Removing `onReset` (`onReset = null`), moving `requestFocus()` out of `update`, and clearing `view.listener` in `onDispose` all still reproduced the exact `index=-56` crash.
- Removing `contentType = { block.kind }` eliminated the crash completely (0 crashes across the full contract suite).
- Candidate A (`BasicTextField`) never crashed under the identical `LazyColumn` and `SpikeBlockRow` code.

### 3. M9 performance and host-load limiter

- **Typing latency M9(c)**: Candidate A (A2) was **3–5x faster at p50** and **~1.5–2x faster at p95** than Candidate B on both APIs (`2.89ms / 17.22ms` vs `15.34ms / 35.62ms` on API 37; `7.14ms / 41.54ms` vs `19.47ms / 60.14ms` on API 31). B exceeded the 50 ms p95 gate on API 31.
- **Fling jank M9(b)**: On API 37 (`memry-agent`), both A and B exceeded the 15% jank threshold (`49.6%`–`91.4%` for A; `49.3%`–`97.4%` for B; see `frames/37/A-fling.txt` and `frames/37/B-fling.txt`). The limiter was host/emulator GPU contention on a debug unminified APK (`Number Slow issue draw commands` matched janky frames, `GPU HISTOGRAM` had `4950ms` stalls, and Mac host load average was `18.2`–`52.4` from concurrent worktree builds). On API 31, SurfaceFlinger reported `0%` jank on both despite `101ms`–`133ms` p50 frame times. M9(b) on an unloaded host or profileable release build remains to be re-measured before final sign-off.
- **Memory M9(e)**: Both stayed near ~95–106 MB total PSS with stable memory after 10 flings (`A`: `96.2->97.0MB` API 37, `101.0->103.9MB` API 31; `B`: `106.5->96.6MB` API 37, `94.2->101.8MB` API 31).

### 4. Real Gboard CJK sessions

- **English (US)**: Ran on both API 37 (`17.2.2`) and API 31 (`10.8.03`) for both candidates (`ime/<api>/<cand>/gboard-english.log`, `gboard-backspace.log`, `gboard-markdown.log`, and `screens/<api>/*`).
- **Chinese (Pinyin), Japanese, Korean**: **Not run** via real Gboard UI on either AVD. `dumpsys input_method` showed only `English (US)` and `Google Voice Typing` installed, and Gboard language packs cannot be downloaded on unauthenticated headless emulators without Play Store sign-in. Per the decision rule, the scripted `pinyin`, `kana`, and `hangul` traces in M1 (all passing in idle and restyle conditions on both APIs and both candidates) decide those languages.

## Facts for Step 16 (#4566) and Step 18 (#4568)

1. **A1 vs A2 for Backspace@0**: **A2 (leading `U+200B` sentinel)** is required for Candidate A. A1 (`onPreviewKeyEvent` only) failed soft `deleteSurroundingText(1, 0)` on both API 37 and API 31 (`soft=0, hw=1`). One Compose 1.12.1 subtlety discovered: stripping `U+200B` inside `OutputTransformation` causes `ImeEditCommand_androidKt.deleteSurroundingText` to map visual selection 0 before subtracting `beforeLength`, turning `deleteSurroundingText(1, 0)` into a no-op. Leaving `U+200B` unstripped in `OutputTransformation` (it renders zero-width) makes A2 pass Rule 2, M4 (scripted, hardware, and real Gboard), and M10, at the cost of a leading `U+200B` character in accessibility node text.
2. **M6 `ProposedChange` shapes from Gboard**:
   - Candidate A (`InputTransformation`): emits minimal diffs (`Teh` -> `The ` arrives as `range=1..3 composing=false text="he "`; typing `helloworld` emits single-character inserts `range=0..0 text="h"`, `range=1..1 text="e"`, ...).
   - Candidate B (`TextWatcher`): emits whole composing-region replacements (`Teh` -> `The ` arrives as `range=0..3 composing=false text="The "`; typing `Helloworld` emits `0..0 "H"`, `0..1 "He"`, `0..2 "Hel"`, ...).
   - Both require guarding `if (change.composing) return false` and posting block/mark kind mutations to the main handler so queued buffer edits complete before recomposition.
3. **M7 typing undo**: Candidate A (`TextFieldState.undoState`) coalesced the 2-burst typing sequence + programmatic `replace` into **2 undo steps**; Candidate B (`EditText` `android.R.id.undo`) produced **8 undo steps**. Both cleared `canUndoTyping` to `false` after commit + `render`.
4. **M5 selection toolbar**: Both candidates kept Select-all inside the block and executed `Format: Bold` / `Format: Italic`. On Candidate B, both items appeared directly on the top-level floating toolbar on API 31 and API 37 (`screens/37/B-selection-toolbar.png`). On Candidate A, `Format: Bold` appeared on the top-level toolbar on API 31 (`screens/31/A-selection-toolbar.png`), while Android 17 (API 37) inserted `Read aloud` ahead of it and pushed `Format` into the overflow menu (`screens/37/A-selection-toolbar.png`).
5. **M8 hardware keys**: `Enter` and `Tab` arrived and worked on both candidates on both APIs, and edge `DPAD_UP`/`DPAD_DOWN` never crashed or dropped focus. `B` received all 9 `EditorKey` chords on API 37 (`Undo`/`Redo` included); `A2` received `Undo`/`Redo` on API 31 and `Tab`/`ShiftTab`/`Bold`/`Italic`/`Underline`/`Escape`/`Enter` on API 37.
6. **M9(f) list key and pinning rule (for Step 16 #4566)**: `LazyColumn` keyed by `"b:${block.id}"` plus `LocalPinnableContainer.current?.pin()` held while the block is focused kept text, selection, focus, and `InputMethodManager.isActive` intact while block 1,000 scrolled off-screen to index 0 and back, with live instances bounded at `6`–`8` (well below `3 * visible + 1`). Note: if Candidate B were ever chosen, `contentType = { block.kind }` cannot change in place on an active key in Compose `1.12.1` without triggering `SlotWriter.moveSlotGapTo`.

## What was not measured and open risks

Carried into Step 18 (#4568) and Step 48 (#4598):

- Real voice dictation (emulator lacks an automated microphone path; M1 tested dictation by script only).
- Handwriting and stylus input.
- Third-party IMEs (Samsung Keyboard, SwiftKey).
- Real CJK Gboard language packs (unavailable on unauthenticated emulators; covered by scripted traces).
- Live TalkBack gesture traversal on API 31 (`com.google.android.marvin.talkback` absent on `memry-agent-min`; covered by instrumented `M10` assertions and `uiautomator dump`).
- Frame times on physical devices, unloaded-host profileable release builds, and battery cost.

## Decision

By rule 4 of #4559, the outcome is **`undecided`** because neither candidate survived every gate on both API levels:

- **Candidate A (A2) failed gates**:
  - **M3** on API 37 (`focus/37/A-ime-bottom.csv`, 112 dips to `0px`) and API 31 (`focus/31/A-ime-bottom.csv`, 102 dips to `0px`).
  - **M9(b)** on API 37 (`frames/37/A-fling.txt`, 49.6%–91.4% janky frames on debug build under host load).
- **Candidate B failed gates**:
  - **M6** (and Contract Rule 7) on API 37 and API 31 (`SlotWriter.moveSlotGapTo` process crash on `Activity.onDestroy()`).
  - **M2** on API 31 (EditText/Gboard 10.8 composing/selection state after `setText`).
  - **M9(c)** on API 31 (`frames/31/B-typing.csv`, `p95=60.14ms > 50ms`) and **M9(b)** on API 37 (`frames/37/B-fling.txt`, 49.3%–97.4% janky frames).

Step 18 (#4568) stays blocked until Kaan chooses one path:

1. **Relax M3's zero-frame dip gate (and re-verify M9(b) on an unloaded profileable build) to pick Candidate A (A2)** — A2 passed every contract rule (1–7), M1, M2, M4, M5, M6, M7, M8, M9(c)/(d)/(f), and M10 on both API 31 and API 37, with 2.9–7.1 ms median typing latency and zero crashes; its only functional failure is Compose 1.12.1's 1–2 frame IME inset dip on focus handoff (`imm.isActive` stays true and focus lands cleanly on 50/50 cycles).
2. **Relax `LazyColumn`'s per-kind `contentType` rule (constant editable `contentType`) + fix API 31 `EditText` composing reset to pick Candidate B** — eliminates the `SlotWriter` crash and keeps 0 IME dips in M3, at the cost of slower API 31 typing latency (`p95=60.14ms`) and permanent `AndroidView` interop complexity.
3. **Test a third option — Compose `1.13.0` (currently `1.13.0-rc01`)** — verify whether newer `AndroidPlatformTextInputSession` or `SlotTable` fixes resolve A's M3 dip or B's `SlotWriter` crash before starting Step 18.
