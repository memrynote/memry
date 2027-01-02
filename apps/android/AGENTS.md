# Android guide

This directory owns the native Android app, a Jetpack Compose shell over the Rust core in [crates](../../crates/AGENTS.md). [ADR 0002](./0002-android-app.md) and its dated amendment [ADR 0003](./0003-android-phone-parity.md) record the architecture and phone parity baseline. The app targets compact phone parity with the iOS app at baseline commit `1e78c36f61de14c1502a6d155df30e3d4d88edd3` (`c7b590c2f6` is the historical reference for older step notes). That baseline is a target, not a claim of verified parity. When Android and iOS disagree on product behavior, compact iOS is right. When iOS and desktop disagree, desktop is right until Kaan says otherwise. `DESIGN.md` outranks the current code of any app.

## Ownership

- The shell holds screens, navigation, platform integrations, and thin adapters. Sync, crypto, CRDT, storage, auth, and domain rules live in the core and arrive through `com.memrynote.core` (`packages/kotlin/MemryCore`). When a screen needs a decision the core does not expose, add a core API instead of Kotlin logic, and regenerate the Swift and Kotlin bindings in the same change.
- Packages under `app/src/main/kotlin/com/memrynote/app/`:
  - `app/` holds the app lifecycle, the composition root (`AppGraph`, `VaultGraph`) and the navigation host.
  - `core/` holds events, the executor, `Log`, `ErrorMapping` and telemetry.
  - `design/` holds tokens, the theme and shared components.
  - `editor/` holds note editing.
  - `features/<name>/` holds one feature, named as on iOS, in lower case.
  - `seams/` implements the core's platform traits and holds every direct use of a platform or Google service.
- Network calls go through the transport seams, and OkHttp lives only in `seams/`. Each Google Play Services API is called from exactly one file in `seams/`, behind an interface the rest of the app uses, so a build without Google services stays possible.
- `AppGraph` and `VaultGraph` build every object by hand, with no dependency-injection framework. `AppGraph`, held by the `Application`, owns process-scoped state, the open vault included, and holds the process's single `AuthSession` and `DeviceLink` through `AuthStartup` so the refresh lock stays unique. Feature state lives in plain Kotlin store classes that expose `StateFlow`s, and no AndroidX `ViewModel` holds state, so rotation recreates only composables.
- Generated code is regenerated, never hand-edited. That covers the Kotlin bindings in `packages/kotlin/MemryCore` and the bundled web assets, which come from the generator scripts iOS uses (`scripts/generate-block-render.mjs`, `scripts/generate-whiteboard.mjs`).
- The share target is an activity in `:app`.

## Build and emulators

- After a core change, run `crates/memry-core/build-android.sh` before building, or Kotlin links against a stale core. `pnpm dev:android` builds the native libraries first.
- The JDK is 21 through the Gradle daemon and Kotlin toolchains (`apps/android/gradle/gradle-daemon-jvm.properties`), whatever `java` is installed on the host.
- `pnpm dev:android` targets `memry-kaan` by default. Agents pass `memry-agent` (`pnpm dev:android memry-agent`) or `memry-agent-min`.
- Agents use the AVDs `memry-agent` (API 37, Google Play image, 16 KB pages) and `memry-agent-min` (API 31).
- `apps/android/scripts/avd.sh` creates `memry-agent` and `memry-agent-min` and leaves existing AVDs untouched.
- Read [apps/android/skills/android-driver/SKILL.md](./skills/android-driver/SKILL.md) before driving the app on an emulator. Run `android init` once per machine for the bundled `android-cli` skill and keep its output out of the repository.
- `memry-kaan` is Kaan's emulator. Agents never start, stop, wipe, or install on it.
- Instrumented test suites run only through `pnpm android:conformance` and `pnpm android:ui` (`apps/android/scripts/connected.sh`), which refuse `memry-kaan` and export `ANDROID_SERIAL` so Gradle installs on that emulator only.
- Build types: `debug` (`com.memrynote.app.debug`, talks to staging, unminified, pseudolocales enabled, signed with the debug keystore), `staging` (`com.memrynote.app.staging`, talks to staging, minified with R8 and resource shrinking, signed with the debug keystore), and `release` (`com.memrynote.app`, talks to production, minified, unsigned here). Debug builds accept `--es memry.syncEnvironment <staging|local|production>` to override the sync server (`production` is refused in non-release builds).
- `MEMRY_GOOGLE_SERVER_CLIENT_ID` in `app/build.gradle.kts` holds the public Google OAuth Web client ID for Credential Manager (`seams/GoogleIdTokens.kt`). Builds without it keep the Google sign-in button and show an unavailability message when tapped.
- `apps/android/debug.keystore` is committed and public (AGP's default `android` passwords and `androiddebugkey` alias) so every machine and CI signs `debug` and `staging` with one certificate:
  - SHA-1: `F2:B1:31:68:3F:74:DD:F3:BA:DB:20:94:27:8F:1B:09:73:C9:A2:FD`
  - SHA-256: `66:FB:6F:94:CE:63:20:4A:9F:87:B6:BE:84:7C:F8:5A:7B:7A:8F:CD:AE:7A:4F:2A:78:ED:0F:77:2F:19:BB:2A`
- Install SDK packages with `android sdk install` at the versions pinned in `apps/android/gradle/libs.versions.toml` and AGP: `platforms/android-37.0`, `build-tools/36.0.0`, and `ndk/30.0.16248370`.
- Add every new dependency to `apps/android/gradle/libs.versions.toml` using the coordinate-derived alias convention, with a version verified on Google Maven or Maven Central.

## Editor architecture

The S09 editor architecture spike outcome is `undecided`: Candidate A (`BasicTextField` over `TextFieldState` with leading `U+200B` sentinel) passed contract rules 1–7 and M1/M2/M4/M5/M6/M7/M8/M9(c,d,f)/M10 on API 31 and API 37 but failed M3 due to Compose `1.12.1`'s `AndroidPlatformTextInputSession` `StopInput`/`SessionMutex` vsync race, while Candidate B (`EditText` in `AndroidView`) passed M3 with zero IME drops but crashed Rule 7 and M6 in Compose `1.12.1`'s `SlotWriter.moveSlotGapTo` when `LazyColumn`'s `contentType = { block.kind }` changed in place (and failed M2 and M9(c) on API 31), and both hit debug emulator fling jank in M9(b) under host load. Step 18 (#4568) remains blocked pending Kaan's choice between relaxing a gate or testing Compose `1.13.0`; see [apps/android/SpikeEvidence/S09-editor/S09-editor-architecture.md](./SpikeEvidence/S09-editor/S09-editor-architecture.md).

## Parity tracking

- [apps/android/parity/phone-inventory.md](./parity/phone-inventory.md) is the single reviewable inventory of compact phone entry points and reconciled drift from `c7b590c2f6` through `1e78c36f61`. Do not turn it into a second progress board; GitHub sub-issues of #4550 hold task state.
- Before landing any Android feature PR, run `pnpm android:ios-drift -- --base 1e78c36f61 --target <pr-base-sha> --out /tmp/ios-drift.md` (requiring full git history), recheck the paths your feature touches, update the matching rows in `apps/android/parity/phone-inventory.md` with the Android entry point and state, and link the matching parity tests or walkthrough evidence in the PR.
- Split mixed commits by behavior. Exclude a tablet-only branch only with source evidence of a width or size-class guard, and never skip an epic by label.
- Keep sync protocol references on `apps/docs/src/architecture/sync-protocol.md` and `packages/contracts`; never create or reference a root `docs/` directory.

## Play internal testing

- Android uses two backend environments across three build types. `debug` (`com.memrynote.app.debug`) and minified `staging` (`com.memrynote.app.staging`) talk to staging, while the Play-signed `release` build (`com.memrynote.app`) talks to production.
- A release build signs in to real accounts and reads production data, so agents build and run staging builds (`debug` and `staging`) only and keep staging billing tests separate from Play installs. The one exception is Step 52 (#4602)'s end-to-end proof on the Play build, which Kaan approves each time.
- An upload to any Play track counts as a release: ask Kaan before each one.
- A change the Android app depends on in the sync server reaches Play testers only after a production sync-server deploy.

## Tests

- A conformance failure means Android diverged from the protocol, not that the vector is wrong.

| Suite       | Location                                                                                                     | Command                    | Covers                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------- |
| Unit        | `app/src/test/kotlin/`                                                                                       | `pnpm android:test`        | Pure Kotlin shell logic on the JVM (10-minute task timeout)         |
| Conformance | `app/src/androidTest/kotlin/com/memrynote/app/conformance/` and `packages/kotlin/MemryCore/src/androidTest/` | `pnpm android:conformance` | Shared JSON test vectors through the Kotlin bindings on an emulator |
| UI          | `app/src/androidTest/kotlin/com/memrynote/app/ui/` and `.../features/`                                       | `pnpm android:ui`          | Compose UI tests and real-core store tests on an emulator           |

- Shared instrumented fixtures live under `app/src/androidTest/kotlin/com/memrynote/app/testing/` (`VectorFiles`, `assertEveryCase`, `ScratchDir`, `MemorySecureStore`, `ScratchVault`, `StagingAccount`) and contain no tests.
- Isolation rule: conformance, device, and store tests write only under `ScratchDir` or `ScratchVault`, use only Keystore aliases prefixed with `test.`, and never build a seam over production `StoragePaths` or production Keystore aliases. Only `@StagingAccount` UI tests use the app's signed-in state, and they restore what they change.
- AndroidX Test Orchestrator runs each instrumented test method in its own process with `clearPackageData` disabled, and `connected.sh` passes `leaveApksInstalledAfterRun=true`, so the emulator's signed-in state survives both suites.
- `@StagingAccount` marks UI tests that require the staging test account. CI excludes them with `notAnnotation`; locally they skip through `org.junit.Assume` when the app lands on sign-in. A skip is not a pass. Test data created by staging UI tests uses titles starting with `[agent] ui-<run>` and is deleted after the test.
- Each conformance test writes one `@Test` method per vector section through `assertEveryCase`, plus a `caseCount` test that pins `meta.caseCount`. `app/build.gradle.kts` reads `packages/contracts/test-vectors` in place as `androidTest` assets; never copy vector files into `apps/android`.
- `MainActivity` sets `testTagsAsResourceId = true` on its root semantics modifier. Every `testTag` matches the iOS `accessibilityIdentifier` of the same element, or uses `<feature>.<element>` in lowercase dotted form when iOS has no identifier.
- Rust CI calls `.github/workflows/android-app.yml` for Android changes. PRs run conformance, non-staging UI tests and the staging launch smoke on API 37 (x86_64, 16 KB pages). Nightly and manual runs of `android-ci.yml` also cover API 31.

## Kotlin

- Non-null assertions (`!!`), and `lateinit` on a value that can be absent, stay in tests. A nullable that is "always there" is next month's crash report.
- Errors map through `core/ErrorMapping.kt`. Show the user the mapped message, never a raw exception string.
- Log through `core/Log.kt`, not `println` or `android.util.Log`.
- Core calls run off the main thread, and the main thread never calls `runBlocking`.
- A `when` over a sealed type names every case and has no `else` branch, so a new variant fails the build.
- Composables are stateless: they take state and lambdas, and a leaf composable looks up no store.
- Key material and linking codes never enter `rememberSaveable`, `SavedStateHandle`, or `DevicePrefs`.
- Screens that iOS marks `privacySensitive` call `SecureWindow()`.
- Notification text leaves the vault: the system stores it, and notification listeners read it. A task title may go in a notification title. Note and reminder text never goes in a notification body.
- Each file under `features/` and `editor/` stays at or under 400 lines. Split a file at the ceiling before adding to it.

## Core host

- Every call into `com.memrynote.core` goes through `AppGraph.executor` (`CoreExecutor.run` for blocking calls, `CoreExecutor.await` for UniFFI `suspend` methods). Seam methods called by Rust never re-enter the core.
- Never show or log an exception message, `.localizedMessage`, or stack trace. Core exceptions carry payload fields (such as recovery words, paths, or server messages) in `message`.
- Log only through `core/Log.kt` with plain string literals and `LogDetail`. `check:architecture` enforces literal arguments on `Log.<subsystem>.<level>`, `ErrorCode`, and telemetry `track()`.
- Render every user-visible error through `core/ErrorMapping.kt`, whose copy lives in `res/values/strings_errors.xml`.
- Device-local values outside the vault live in `core/DevicePrefs.kt` under `noBackupFilesDir/datastore/device-prefs.preferences_pb`. Do not create a second store or use `SharedPreferences`.
- Read process foreground and background transitions from `app/AppLifecycle.kt` (`ProcessLifecycleOwner`), never inside a tab or feature composable.

## Seams

- OkHttp lives only in `seams/`. Every HTTP request and realtime WebSocket goes through `OkHttpTransport`, which adds no retry, no cache, no cookies, and no redirect following.
- A seam method called by Rust runs synchronously on the calling Rust thread and never re-enters the core, takes `CoreExecutor`, or blocks on a coroutine. Publish shell hints only through `CoreEventEmitter`.
- Every persistent file goes through `seams/StoragePaths.kt` under `Context.noBackupFilesDir`. Never call `createDeviceProtectedStorageContext()` (`check:architecture` flags it).
- An unreadable secret is never reported as absent. Only a missing file under `StoragePaths.secureStore` returns `null`; a locked store throws `SecureStoreException.Locked` and emits `CoreEventTopic.SECURE_STORE_LOCKED`, and a missing wrapping key or corrupt ciphertext throws `SecureStoreException.Failed`.
- Mobile uses no certificate pinning. TLS trusts system anchors only, and release and staging builds refuse cleartext traffic in `res/xml/network_security_config.xml`.

## Design

- Read `DESIGN.md` and `PRODUCT.md` before any UI change. Android adapts the desktop reference through Material 3 components and Android idioms with Memry tokens, and keeps desktop's vocabulary and semantics for every shared concept.
- Use `Tokens` and the shared components under `design/` instead of raw `Color(0x...)` literals, hardcoded `fontSize = <number>.sp`, or screen-local button and control styling (`check:architecture` enforces this outside `design/`).
- Use Material 3 controls with `MemryDefaults` color sets before building custom controls. Never use Material dynamic color (`dynamicLightColorScheme` / `dynamicDarkColorScheme`) and never draw blur or imitate Liquid Glass.
- Open every bottom sheet through `MemrySheet`, resolve every icon through `MemryIcons` (Material Symbols Outlined vector drawables), and surface every undoable toast through `UndoSnackbarHost` / `showUndo`.
- User-visible copy lives in `res/values/strings_<feature>.xml` (default English) and every localized resource directory for the 32 shipped languages in `core/AppLocales.kt` (`GeneralScreen.swift` `Languages.all` / `packages/contracts/src/locale-api.ts`), with keys `<feature>_<name>`. Reuse `apps/ios/Memry/Resources/Localizable.xcstrings` and `packages/i18n/src/locales/` where wording matches, translate Android-specific copy in context, keep `localeFilters` (plus debug pseudolocales `en-rXA`, `ar-rXB`), `generateLocaleConfig = true`, and `res/resources.properties` (`unqualifiedResLocale=en`) in sync, and keep persisted/synced values, dates, and IDs locale-independent. `node apps/android/scripts/check-strings.mjs` (part of `pnpm android:check`) fails on missing translations, placeholder or plural mismatches, or unsupported locale entries.
- Layouts use start and end, and direction-bearing icons use `android:autoMirrored="true"`.
- Font scaling to 200 percent, 48 dp minimum touch targets, TalkBack labels, reduced motion, and WCAG AA contrast are baseline requirements.
- Attach gallery or screen screenshots in light mode, dark mode, and at font scale 2.0 to every UI PR.

## Shell

- Every navigation destination implements `ShellRoute`, is `@Serializable`, and adds one `subclass(...)` line to `ShellRoutes.module` in `app/shell/ShellRoute.kt`. Keep closed polymorphism so R8 strips nothing and unknown routes from newer builds fall back cleanly to the page root.
- Feature pages register their root content, initial stack, destinations, and close hooks on `VaultGraph.shell` (`ShellContributions`). Never register `VaultTab.HOME`; Home is hidden.
- Screens receive state and action lambdas, never `ShellNavigator`. Notes toolbar actions (`SwitchVaultToolbarButton`, `QuickCaptureToolbarButton`) read `LocalShellToolbarActions` owned by `VaultShell`.
- Scroll restoration uses `rememberRestoredLazyListState(name)` or `rememberRestoredScrollState(name)` with `name = "<tab id>.<screen>"` (plus `".<id>"` for a per-item screen); a note page uses `"note.<id>"` so `LaunchSnapshot` prunes note scroll offsets first.
- Observe process lifecycle at the app or vault scope (`AppGraph` / `VaultGraph`), never inside a page composable, because hidden pages miss lifecycle transitions.
- Every `memry://` deep link and vault-scoped continuation enters through `AppGraph.appLinks` (`AppLink` parser and guarded `VaultAppLinkRouting`). Do not add a second parser or advertise unwired routes.

## Sync

- Only `features/sync/` imports `VaultSync`; feature code talks to `VaultGraph` (`requestSync()`, `sync`, `filler`, `fill`, `redriver`, `signals`) instead.
- Every UniFFI `suspend` sync call runs inside `CoreExecutor.await` so cancelling a coroutine never drops an in-flight Rust future mid-pass.
- Feature stores call `VaultGraph.requestSync()` after local writes (debounced 400 ms); only pull-to-refresh and foreground wake call `VaultSyncScheduler.syncNow()`.
- Every on-demand note body pull goes through `VaultFilling.fetchNoteBody`, which emits `bodyLanded` and `indexRequested` when content arrives; never add a second body fetch path.
- First sync keeps the vault browsable behind `VaultFillContainer` and `FirstSyncStrip` (no full-screen setup gate), resumes incomplete body drains in bounded foreground rounds, and logs unopened rows (`first sync partial`) to diagnostics without showing a false retry banner.
- Background work registers on `VaultGraph.backgroundTasks` (`BackgroundTasks`) rather than scheduling a second periodic WorkManager job; `WorkManagerVaultWorkScheduler` owns `vault-background` and `vault-sync-finish`.

## Search index

Search, backlinks, link targets and unlinked mentions read the search index. `VaultSearchIndex` (`VaultGraph.searchIndex`) owns reindexing: it runs after each sync pass and local write, one at a time. A screen that reads the index re-reads when its `completed` changes and never reindexes itself. After content arrives outside a sync pass, such as a body pull, call its `schedule()`.

## Notes

- `NotesBrowseStore` owns the vault outline, bookmarks, tags, detailed preview cache (`NoteRowDetailCache`), and note/folder mutations. Run mutations on the vault/store `CoroutineScope` (never `rememberCoroutineScope()` in composables), call `requestSync()` on every write, and refresh after Back, `firstSyncLanded`, `bodyLanded`, and `syncPasses`.
- `NoteRowLabel` (`features/notes/NoteRowView.kt`) and `StoredIcon` (`design/StoredIcon.kt`) are the shared row and icon components reused by Notes, Search, Tasks, and Widgets. `StoredIcon` renders emoji, native `HugeIconView` (`assets/hugeicons.bin`, `icon:<Name>`), and `custom:<id>` over the 18-swatch `IconColor` palette (`design/IconColor.kt`) while preserving unknown icon values untouched.
- Detailed note row previews (`NoteRowDetail` / `NoteInlineLabel`) render inline marks, literal `[[Note]]` / `[[Note|alias]]`, and `#tag` tints without attaching clickable link annotations, so tapping anywhere on a row opens the note.
- Never log note titles, IDs, folder paths, or raw exception messages; use literal strings with `LogDetail.Count` or `LogDetail.Code`.

## Note page

- `NotePageStore` (`features/notes/page/`) owns note reads, body pulls, binary file reads (`NoteFileView`), attachment bindings, and cover resolution. `NotePageActions` handles move, duplicate, delete, favorite and full width.
- `NoteMetadataModel` (`editor/metadata/`) serializes title, icon, alias, tag and property writes on the page scope. Both title and property fields use `MetadataDraft` with `DraftCommits`. Route Rename and Change icon through the same model. The body editor supplies `NotePageSlots.titleFocus` and `returnToBody`; without a receiver, Return commits the title and clears focus.
- Opening a note calls `store.open()` and `store.refreshFromRemote()` on appear and on every `syncPasses`, pulling both windowed-out bodies and body-only peer edits through `VaultFilling.fetchNoteBody`, and reloads on `bodyLanded`, `attachmentLanded`, and `firstSyncLanded`. Cold process-death restores directly onto `NoteRoute` without `NotesRootScreen` composed first.
- Opening a note is explicit for attachment downloads (`AttachmentDownload.openedPath` maps cellular to `Reachable.WIFI` while keeping offline `Reachable.OFFLINE`). Unbound attachments ask `fetchNoteManifests`, deferred images stay in the waiting state ("Not downloaded yet") instead of failing, and shared-folder covers provisionally rebind across sync passes.
- `NotePageSlots` (`title`, `metadata`, `belowBody`, `afterBody`, `renderers`, `layout`, `textSlot`, `rowDecorator`, `inlineTransform`, and menu groups) is the single extension surface for Steps 17–33 so later features plug in without rewiring `NotePageScreen`.
- `DefaultNoteBodyLayout` keys every rendered block row by `"b:<block.id>"` when unique (falling back to `"i:<index>"`) with `contentType = block.kind`, keeping `LazyColumn` scroll offsets and focus pinning stable when blocks are inserted above.

## Portals

- `PortalFence` names the target and `PortalAncestry` guards cycles and the three-window limit. Only the core's `Notes.portalSlice` resolves the original fence. Keep portals read-only, bind tables and attachments to the source note, and strip anchors only from displayed runs. Never rebuild the fence or save a portal's content into its host.

## Tasks

- Edit advanced task filters by path through `TaskFilterNode`. Keep unknown JSON keys, rules, and value types intact when another rule changes.
- Count a project's tasks from `TasksStore.data` before offering deletion. A separate asynchronous count can show an occupied project as empty and hide the option to move its tasks to the Inbox.
- `TaskListScreen` owns selection per vault and view. The lazy list owns only the drag preview. Persist manual order per vault and section, not in the selection.
- Task reminder writes go through `TasksStoreReminders.kt`. Forget the changed notification and schedule a refill through the vault’s `ReminderScheduler`.
- `TasksStore` (`features/tasks/store/`, owned by `VaultGraph`) is the single owner for task snapshots, view state (`tasks.preferences_pb` DataStore), undo/toast state, prompts, and mutations. Every write runs on `TasksStore.scope` (`VaultGraph.scope`) — never `rememberCoroutineScope()` — and calls `VaultGraph.requestSync()`.
- Every task completion checkbox and delete control routes through `TasksStore.requestComplete` and `TasksStore.requestDelete` so parent/subtask prompts (`CompleteParent`, `AllSubtasksDone`, `DeleteParent`) fire consistently across lists, detail, branch screens, and swipes.
- Detail title and description edits commit through one `DraftCommits` owner (`design/DraftCommits.kt`): stale reloads never clobber an active draft, a failed write retains the typed draft and re-arms the base for retry, and `DisposableEffect` flushes on `TasksStore.scope` so rapid Back never drops edits.
- `TaskMonthCalendar` (`features/tasks/dates/`) honors `LocalSettings.weekStart` independently of display locale while formatting labels with `LocalLocale.current` and storing ISO `YYYY-MM-DD` keys.
- `TasksStore` observes `firstSyncLanded`, `syncPasses`, `LocalSettings.weekStart`, and `AppLifecycle.phase` (`FOREGROUND` -> `refreshIfDayOrZoneChanged()`), and secondary routes (`TaskDetailRoute`, `TaskBranchRoute`) call `ensureTaskLoaded` for cold process-death restore.

## Notifications

- Notification text sits in plaintext outside the vault: task and calendar event titles plus due/project or relative-timing context may appear, and note body, reminder note, journal entry, capture, or event description text never appears in a notification body or payload.
- Ask `POST_NOTIFICATIONS` only on the first reminder add (or Inbox review/test action), never at app launch; track the prompt in `DevicePrefs.Keys.remindersNotificationsAsked`.
- Every reminder write calls `ReminderScheduler.forget(id)` (cancelling primary and `.r1`–`.r3` follow-ups plus delivered banners) and `ReminderScheduler.scheduleRefill()`.
- Only `seams/LocalNotifications.kt` touches `AlarmManager` or `NotificationManagerCompat`. Declare `SCHEDULE_EXACT_ALARM` only and never `USE_EXACT_ALARM`; fall back to inexact `setAndAllowWhileIdle` when exact access is absent or revoked.
- `StoragePaths.notificationLedger` (`noBackupFilesDir/notifications/armed.json`) is a device-local, unbacked-up cache rebuilt on refill and re-armed on boot, update, time/time-zone change, and exact-alarm permission changes.
- Keep live event status (#8151) separate from reminder/calendar alerts; calendar alerts attach via `CalendarAlertSource` on `ReminderScheduler` without adding a second scheduler.

## Large screens

Layouts are phone layouts. Tablets, foldables and split screen get the phone layout at whatever size the window has (ADR 0002, decision 2).

- The app is resizable, declares no orientation lock, and keeps its state across rotation, fold, split screen, and window resize.
- Branch layout on the window size the composable receives, never on the device type.

## Data

- Vault files and sync payloads may come from a desktop build newer or older than this one. Accept both, and never rewrite a vault as a side effect of reading it.
- Anything the server checks against a device, such as a pushed record's signer or an attachment manifest's signer, uses the server-registered id from the access token's `device_id` claim (`AuthSession::registered_device_id`). The local id derived from the signing key only names this device inside field clocks, and the server rejects it with `AUTH_DEVICE_NOT_FOUND`.
- Address a journal day by its date, never by `j<date>`. Days written by older desktops carry other ids, and every write goes to the existing record's id.
- `BlockEdit.SetText` edits a single plain run in place, so a peer's concurrent typing in the same block survives. Keep plain-text edits on that path instead of replacing the whole run.
- Every persistent file (vaults, databases, preferences, queues) lives under `Context.noBackupFilesDir`, at a path named in `seams/StoragePaths.kt`. `filesDir`, `databases/` and `shared_prefs/` stay empty. Device-wide values go in `core/DevicePrefs.kt`, and nothing uses `SharedPreferences`. Backup and device transfer exclude everything.
- Keys exist only in the Keystore-backed secure store seam.
