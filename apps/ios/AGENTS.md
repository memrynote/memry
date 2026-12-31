# iOS guide

This directory owns the native iOS app, a SwiftUI shell over the Rust core in [crates](../../crates/AGENTS.md). The app ships to internal testers through TestFlight and is not on the App Store yet. Its current code and Figma files do not override `DESIGN.md` or desktop. When iOS and desktop disagree on product behavior, desktop is right until Kaan says otherwise.

## Ownership

- The shell holds screens, navigation, platform integrations, and thin adapters. Sync, crypto, CRDT, storage, auth, and domain rules live in the core and arrive through `import MemryCore` (`packages/swift/MemryCore`). When a screen needs a decision the core does not expose, add a core API instead of Swift logic.
- `Memry/Seams` implements the core's platform traits, including `Transport`, `TransportHTTP`, `TransportSocket`, and `Keychain`. Network calls go through these transports. `check:architecture` flags `URLSession` anywhere else in `Memry/`.
- `Memry/App` holds the app lifecycle and composition root, `Memry/Core` holds events, the executor, logging, and error mapping, `Memry/Features` holds the feature modules, `Memry/Editor` holds note editing, and `Memry/Design` holds tokens and shared UI. `MemryShare` is the share extension.
- `MemryWidgets` is the widget extension (`com.memrynote.app.widgets`). It holds only what WidgetKit must find there: the `WidgetBundle`, each widget's configuration and its provider. A provider returns what a function in `MemryWidgetsShared` computes. The extension links neither `MemryCore` nor any networking, and never opens the vault.
- `MemryWidgetsShared` compiles into both `Memry` and `MemryWidgets`, so `MemryTests` reaches it. It holds entry views, timeline functions, intents and widget copy. `Memry/App/AppLink.swift` and `Memry/Design/Tokens.swift` also compile into `MemryWidgets`, through an exception set in the project. A widget parameter is a `String?` with no default value, and a `DynamicOptionsProvider` lists its options as raw values. `nil` and any unknown value map to the slot's default. Custom `AppEnum` and `AppEntity` parameters do not resolve on iOS 26.5 with the Xcode 27.2 SDK, so the `String` type is permanent, and pickers store stable id strings. iOS stores the widget kind, the intent type name, each parameter's name and `String` type, and its raw values for every placed widget, so none of them ever change.
- Generated code is regenerated, never hand-edited. The Swift bindings come from `crates/memry-core/build-xcframework.sh`. `Memry/Resources/BlockRender.bundle` (KaTeX, mermaid) and `Whiteboard.bundle` (Excalidraw) come from `scripts/generate-block-render.mjs` and `scripts/generate-whiteboard.mjs`, which copy the versions desktop resolves. The block generator also copies the complete bundle, including the hand-written `render.html`, to `apps/android/app/src/main/assets/blockrender/`.
- The root `scripts/check-line-ceilings.mjs` caps each file in `Memry/Features`, `MemryWidgets` and `MemryWidgetsShared` at 400 lines. Split a file at the ceiling before adding to it.

## Build and simulators

- After a core change, run `crates/memry-core/build-xcframework.sh` before building, or Swift links against a stale core. With no argument (and with `--release`, as CI and TestFlight run it) it builds all three slices. `build-xcframework.sh aarch64-apple-ios-sim` builds only the simulator slice of an Apple Silicon Mac, `x86_64-apple-ios` that of an Intel Mac, and `aarch64-apple-ios` only the device slice. `pnpm dev:mobile` builds its simulator slice first, and `pnpm dev:mobile:device` the device slice. A build for a destination whose slice is missing fails at `import memry_coreFFI` with an error naming the command that builds it.

### Agent verification

Use one worktree per agent. Run these commands from its root. Before the first build, seed the simulator and host Rust caches if the Worktrunk helper is installed:

```bash
if test -f ~/.config/worktrunk/memry-cow.py; then
  python3 ~/.config/worktrunk/memry-cow.py rust aarch64-apple-ios-sim/debug
  python3 ~/.config/worktrunk/memry-cow.py rust
fi
node apps/ios/scripts/verify.mjs test MemryTests/VaultContentRemovalTests
```

For a signed-out UI check, run this on a Mac with AXe. After a Swift edit, repeat it with the expected label:

```bash
node apps/ios/scripts/verify.mjs ui -- bash -c '
  for i in {1..30}; do
    if axe describe-ui --udid "$UDID" > "$OUT/ui.json" && grep -Fq "Get started" "$OUT/ui.json"; then
      exit 0
    fi
    sleep 1
  done
  exit 1
'
```

- Open `screen.png` in the printed results directory. Each pass gets its own log and result bundles under `apps/ios/build/verify-*`. Keep `apps/ios/build/dd` between runs. Cargo and Xcode check freshness on every pass.
- Each invocation reserves a fresh stock iPhone 17. For iPad, add `--model 'iPad Air 13-inch (M4)'` or `--model 'iPad mini (A17 Pro)'`. Use `--runtime` with an available iOS runtime identifier to pin the OS.
- `test` takes one suite or method in `MemryTests`, `MemryUITests` or `MemryConformanceTests`. A skip or zero passes fails the command. Use the matrix below for signed-in layouts and widget fixtures.
- `ui` installs and launches Debug, runs your foreground command, then captures the screen. Use `$UDID` for every interaction and `$OUT` for evidence. For a tool that needs the tagged name, use `$SIMULATOR_NAME`. Finish inspection before the command exits. Keep signed-in checks separate from Unit and widget runs.
- To verify twice on the same simulator, add `--edit /absolute/path/to/executable` before `ui` or `test`. The executable edits the worktree after the first pass. The second pass rebuilds and runs the same check with a new `$OUT`.
- Keep the machine gate on PATH. If set, `MEMRY_IOS_BUILD_RUNNER` wraps only packaging and Xcode. Never run another build, matrix or launcher in this tree during verification.
- To stop, send Ctrl-C once. Wait for any gated build to finish. The command deletes its own simulator on success, failure or interruption. After a crash, let the next invocation reclaim the abandoned receipt. If ownership is ambiguous, compare the named receipt with `xcrun simctl list devices`. Never erase a device or remove a lock to free a slot.

For manual runs, use only simulators you created or reserved exclusively through the last UI check. Pass the exact UDID or unique tagged name. A model name or build slot does not reserve a simulator. Delete only simulators you created.

## TestFlight

- Debug builds talk to staging and Release builds talk to production, set by `MEMRY_SYNC_ENVIRONMENT` in the project's build settings. A Release build on a device or simulator signs in to real accounts and reads production data, so agents build Debug.
- `.github/workflows/ios-testflight.yml` archives, signs, and uploads a build. It runs only when someone dispatches it by hand from the Actions tab. An upload counts as a release: ask Kaan before each one.
- The workflow runs on the `xcode-27` runner and archives with its newest Xcode 27. The app needs the iOS 27 SDK: `ToggleTaskIntent` declares the `.main` execution target, which the macOS 26 image's Xcode 26 cannot compile. No pull-request check compiles the app.
- Signing is Xcode automatic signing, authorised by the App Store Connect API key in the repo secrets `ASC_KEY_ID`, `ASC_ISSUER_ID`, and `ASC_KEY_P8`. Nothing in the repo holds a certificate or a profile.
- Each run's cloud signing mints an `Apple Development: Created via API` certificate, and the run's last step (`scripts/revoke-ci-dev-certs.mjs`) revokes them. At Apple's certificate limit the Archive fails with `Choose a certificate to revoke`: run that script by hand with the key's env vars.
- The build number is `1000 + run number`. A build uploaded by hand from Xcode needs a number below 1000.
- Each run keeps the archive's dSYMs as the `Memry-<build>-dSYMs` artifact for 90 days. App Store Connect offers no download of them. To symbolicate a MetricKit frame (`metrickit frame 0 Memry <uuid> 0x2b3c4d` in the diagnostic log, `at Memry+0x2b3c4d` in `app_crashed`), check that `dwarfdump --uuid Memry.app.dSYM` prints the frame's UUID, then run `atos -arch arm64 -o Memry.app.dSYM/Contents/Resources/DWARF/Memry -l 0x100000000 0x1002b3c4d` (the load address plus the offset). Rust core frames sit in `Memry` and resolve to function names without lines, since the release profile strips their debug info.
- A change the iOS app depends on in the sync server reaches TestFlight users only after a production sync-server deploy.

## Tests

Run the narrowest of the three plans that covers the change:

- `TestPlans/Unit.xctestplan` runs `MemryTests`. The `iOS unit tests` job in `.github/workflows/rust-ci.yml` runs it on PRs into `feat/tauri-v2` whose diff touches `apps/ios`, `crates/memry-core`, `packages/swift` or `rust-ci.yml`. It does not gate the merge: the plan still has intermittent tests, so a red run is a signal to read, not a block. The job builds once and runs the suites in four parallel shards listed in `TestPlans/UnitShards.json`: shard 1 runs the Vision OCR suites (`heavy`) one test at a time, and the last shard runs every suite the others do not list. When the shards drift out of balance, download a run's `ios-unit-durations-*` artifacts and run `node apps/ios/scripts/unit-shards.mjs plan 4 <files>`.
- `TestPlans/Conformance.xctestplan` runs `MemryConformanceTests`, which hold iOS to the same protocol and domain behavior as desktop through the shared vectors. A failure here means iOS diverged, not that the test is wrong.
- `TestPlans/UI.xctestplan` runs `MemryUITests`.

The plans run on iPad as well: set `UDID` to your iPad simulator's ID. On iPad the tab bar sits at the top and XCUITest finds no `tabBars` element, so a UI test finds a tab as `app.buttons["<title>"]`.

The layout verification matrix comes from one script. It runs `TabletLayoutUITests`, which opens each main screen (Notes, a note, Inbox, an Inbox item, Tasks, a task, the Journal day, Calendar, Settings) and attaches a screenshot in portrait and in landscape:

```bash
node apps/ios/scripts/screenshot-matrix.mjs 'iPad Air 13-inch (M4) <tag>' 'iPad mini (A17 Pro) <tag>' 'iPhone 17 <tag>'
node apps/ios/scripts/screenshot-matrix.mjs --boot --test testNote 'iPad Air 13-inch (M4) <tag>' 'iPhone 17 <tag>'
```

- It writes `<out>/<simulator slug>/<variant>/<screen>-<orientation>.png`, where the slug is the simulator's name in lower case with each run of other characters as a dash (`ipad-air-13-inch-m4`). The default `<out>` is `apps/ios/build/screenshots/<timestamp>`. `--out` picks the folder, and each `--test` limits the run to one test method.
- Every simulator must be booted already: the script fails on a shut-down one, because another agent may be using it, and on one that is Booting or Shutting Down. `--boot` lets it boot a shut-down simulator and shut it down again, so pass it only for your own tagged simulators. A simulator that was booted before the run stays booted.
- Every simulator gets a light pass at the default text size. The first one also gets a dark pass and a pass at the largest Dynamic Type size. Each simulator gets its own appearance and text size back when its runs end, also after a failed run and after SIGINT, SIGTERM or SIGHUP, which stop the run with exit code 128 plus the signal number (130 for Ctrl-C) and start no further variant.
- For `TabletLayoutUITests`, each simulator must be signed in to the staging test account first. The widget classes need the opposite, below. The script fails when a test skips or fails, when the attachments cannot be exported, or when the result bundle holds fewer tests than the class declares. The run's `xcodebuild.log` and `result.xcresult` sit next to its screenshots.
- XCUITest cannot resize the app's window, so Split View and Stage Manager widths stay a manual check.

### Widgets

Prove a widget or control with the same script, on your own tagged simulators only (`iPhone 17 <tag>`, `iPad Air 13-inch (M4) <tag>`). A placed widget stays on the simulator, so the script refuses the widget classes on a simulator named after its device type, and they get the light pass only. The widget classes need a fresh, signed-out install: the fixture vault below is a local vault, and signing that simulator in to the staging test account attaches it, with every `Fixture ...` item, to the shared account. Never sign a fixture simulator in; erase it or use a new tagged one.

```bash
node apps/ios/scripts/screenshot-matrix.mjs --plan Unit --class WidgetRenderTests --boot 'iPhone 17 <tag>'
node apps/ios/scripts/screenshot-matrix.mjs --plan UI --class WidgetPlacementUITests --boot 'iPhone 17 <tag>'
```

- `WidgetRenderTests` renders each kind, family and state at the family's size in eight variants (`light`, `dark`, `accented`, `vibrant`, `largest-type`, `redacted` for the placeholder, `privacy` for a locked device where only `privacySensitive()` views redact, `luminance-reduced`) and attaches `<kind>-<family>-<state>-<variant>`. Open every PNG with `read`. A new widget adds one test per kind there through `renderWidget`, and a new screen adds its row to `WidgetCanvas` in `MemryTests/WidgetRender.swift`.
- `WidgetPlacementUITests` places the widget on the Home Screen and the Lock Screen, checks the tile's size against `WidgetSizes`, edits its configuration and taps through to the app from a terminated process. It runs only from `TestPlans/Widgets.xctestplan` with `MEMRY_WIDGET_SIMULATOR=1`, which the script sets; the `UI` plan skips it. Each test clears the app's widgets from page 1 and adds its tile there, so page 1 must have room for it. Its setUp opens Tasks and fails without the seeded `Fixture urgent call`. One Home Screen test takes about five minutes, because SpringBoard waits to go idle before a tap. Its steps live in `MemryUITests/WidgetBoard.swift`, which also adds and taps Control Center controls.
- `EventActivityRenderTests` renders the Live Activity's Lock Screen banner and Dynamic Island regions (`event-activity-<region>-<state>-<variant>`); the simulator never captures the Dynamic Island, so these renders are its only picture. `ImageRenderer` draws a timer `ProgressView` as a yellow placeholder bar: the Lock Screen capture of a running activity proves the bar.
- Widget parameters are `String?` ids with a `DynamicOptionsProvider` and no default, mapped back to the app's type with a defined fallback (`TaskListSelection`): on the iOS 26.5 simulator with the Xcode 27.2 SDK a custom `AppEntity` or `AppEnum` parameter reaches the provider as its default. `WidgetBoard.edit` picks such an option, a sectioned one included (`testTasksProject` picks a project under "Projects"), on an ad hoc signed build with no re-sign step. `openOptions` and `showsOption` read the option list. The option list is a menu with no search field on iOS 26.5, even with 60+ options, a `promptLabel` and indexed collation (#4929), and an `AppEntity` parameter's `EntityStringQuery` search fails the same way. Typed search works on 26.5 through a second `String?` parameter that the user types into, read by the options provider with `@IntentParameterDependency` to filter `results()`: the Note widget's `find` (#6212), which `testNoteFind` types into with `WidgetBoard.type`. A widget placed before that parameter existed reads it as nil, so a nil or blank value lists every option, and its name is persisted like the others. A `find` that matches nothing leaves no options, so the Note row opens no menu, and the typed text stays in the configuration and narrows the list again at the next edit until the user clears it. Assert on tile text that changes with the edit: a screenshot cannot tell an unconfigured tile from one that lost its configuration.
- An attachment name outside the class's pattern fails the run and names the file.
- A widget checkbox runs `ToggleTaskIntent.perform()` in the app, on iOS 26.5 as on iOS 27, because Xcode 27 writes the `.main` target into the intent's static metadata (#4933). Prove a change to that path on two tagged simulators, one on the iOS 27.2 runtime and one on iOS 26.5 (`xcrun simctl create 'iPhone 17 <tag>' com.apple.CoreSimulator.SimDeviceType.iPhone-17 com.apple.CoreSimulator.SimRuntime.iOS-27-2`). `testTasksCheckboxInApp` taps a circle with the app terminated and reads the app group container from the host: an empty outbox and a `tasks.json` the app rewrote.
- `-MEMRY_WIDGET_FIXTURE YES`, Debug builds only, starts a fresh install on a local vault seeded once by `Memry/Features/Widgets/Debug/WidgetFixture.swift`: tasks, events, journal days, notes and inbox items, each titled `Fixture ...` and dated relative to the first launch. It never writes into a local vault it did not create. Extend that file when a widget needs more data.
- A simulator cannot prove a tinted or clear Home Screen, StandBy, CarPlay, the Action button, a locked device, or the widget's refresh budget. Those stay device checks (#4946). Its date is the host's and cannot be pinned.

Test gotchas:

- The Unit plan runs inside the app and its sign-out tests wipe the app's keychain. Use separate simulators for Unit tests, signed-in checks and local widget fixtures.
- Before signing in to the staging test account, whether for iOS sign-in, an OTP, a recovery phrase, or a desktop launched on staging to pair or sync, read `.pi/skills/staging-test-account/SKILL.md`.
- `RecoveryPhraseUITests` needs a simulator that is signed in but not unlocked. On an unlocked simulator, which the rest of the UI plan needs, it skips, so a green UI plan has not covered the recovery-phrase screen. Run it on its own, on a simulator that stopped at that screen.
- `TasksUITests` needs the simulator signed in to the staging test account. It and the other UI tests skip, rather than fail, when they land on sign-in, so a UI run with skips has not exercised the flows.
- `JournalUITests` needs the same sign-in plus the synced journal settings its header names, a Wednesday template. It pins today with `-MEMRY_JOURNAL_TODAY <date>`, always a day in 2099.
- An editable block is a text view, so its text is the accessibility value, not the label. Match `label CONTAINS x OR value CONTAINS x`.
- `XCUIApplication.typeKey(.escape)` does not reach the app on the simulator. Drive `.cancelAction` shortcuts with `⌘.` instead.

## Swift

- Force unwraps (`!`) and `try!` stay in tests. An optional that is "always there" is next month's crash report.
- Errors map through `Memry/Core/ErrorMapping.swift`. Show the user the mapped message, never a raw Swift error string.
- Log through `Memry/Core/Log.swift`, not `print`.
- `UNUserNotificationCenterDelegate` uses the completion-handler methods and finishes on the main actor. With the `async` forms, the system can complete a tapped notification off the main thread, and UIKit terminates the app.
- A `List` that reorders with `onMove` cannot own a multi-selection (`List(selection:)` with a `Set`). The list then turns every drag into a drag session and never calls `onMove`. Keep the selection in the view.
- Observe `scenePhase` at the vault scope, not inside a tab. A hidden tab's views miss scene changes.
- iOS stores notification text in plaintext outside the vault. A task title may go in a notification title. Note and reminder text never goes in a notification body (R12 in `specs/002-native-foundation-ios/research.md`).
- The app group container is plaintext outside the vault. It holds only the widget snapshot (`<group>/widgets`, written through `WidgetSnapshotStore`) and the share queue. With the widget content switch (`settings.widgets.showContent`) off, the snapshot carries no titles or excerpts. The widget extension reads that snapshot and nothing else: no vault database, no keychain, no Rust core. Sign-out and a vault switch clear the snapshot first.

## Design

- Read `DESIGN.md` before any UI change. iOS adapts the desktop reference through system navigation and controls, and keeps desktop's vocabulary and semantics for every shared concept.
- Dynamic Type, VoiceOver labels, reduced motion, and WCAG AA contrast are baseline requirements.
- The app ships every language the Settings picker offers (desktop's list, #6316). Text a user sees or hears reaches the UI through a SwiftUI literal or `String(localized:)`, never a plain `String` literal, and a new key gets a translation in every language of its String Catalog (`Memry/Resources/Localizable.xcstrings`, `MemryWidgets/`, `MemryShare/`), reusing desktop's wording from `packages/i18n/src/locales`. `LocalizationTests` fails on a missing one. Values written to the vault or parsed (default status names, file names, date phrases) stay English. The catalog key is the English text, so one English word used in two senses (a "File" button and a "File" row) shares one translation; give the second sense its own key with `defaultValue:`. Interpolate a year as `year.formatted(.number.grouping(.never))`: an `Int` is grouped by region ("2.099").

## iPad

The app is one Universal build. iPad layouts adapt the iPhone app, not replace it.

- Branch layout on the horizontal size class, or on the width the view actually gets. Never branch on the device: an iPad in Split View or a narrow Stage Manager window is compact.
- Compact width keeps the iPhone layout and behavior exactly. Every layout change shows an iPhone screenshot proving it.
- `userInterfaceIdiom` picks only copy and symbols, such as "iPhone" versus "iPad" in a sentence.
- The app has a single scene (`UIApplicationSupportsMultipleScenes = false`). The `static let shared` singletons assume one window.
- `safeAreaRegions` on every hosting controller belongs to `KeyboardDock` (`Memry/App/KeyboardDock.swift`), which drops the keyboard from it while the keyboard floats or is split (#7371). A view that must ignore the keyboard uses `.ignoresSafeArea(.keyboard)`.
- A layout change attaches screenshots of: iPhone portrait (plus landscape where relevant), iPad 13" portrait and landscape, iPad 13" at about half width (Split View or Stage Manager, set by hand), iPad mini portrait, one at the largest Dynamic Type size, and one in dark mode. Inspect each one.

## Data

- Vault files and sync payloads may come from a desktop build newer or older than this one. Accept both, and never rewrite a vault as a side effect of reading it.
- Anything the server checks against a device, such as a pushed record's signer or an attachment manifest's signer, uses the server-registered id from the access token's `device_id` claim (`AuthSession::registered_device_id`). The local id derived from the signing key only names this device inside field clocks, and the server rejects it with `AUTH_DEVICE_NOT_FOUND`.
- A write that should reach other devices schedules a sync pass. Task writes do it through `TasksStore`, and other screens call the `requestVaultSync` environment action.
- A sync pass pulls bodies only for the records it applied, and desktop pushes a body edit as CRDT updates with no record. A screen showing a document another device edits pulls that body itself with `VaultFilling.fetchNoteBody` when it appears and after each sync pass, as the journal day page does.
- Search, backlinks, link targets and unlinked mentions read the search index. `VaultSearchIndex` (`\.vaultSearchIndex`) owns reindexing: it runs after each sync pass and local write, one at a time. A screen that reads the index re-reads when its `completed` changes and never reindexes itself. After content arrives outside a sync pass, such as a body pull, call its `schedule()`.
- Address a journal day by its date, never by `j<date>`. Days written by older desktops carry other ids, and every write goes to the existing record's id.
- `BlockEdit.setText` edits a single plain run in place, so a peer's concurrent typing in the same block survives. Keep plain-text edits on that path instead of replacing the whole run.
