# 0003. Android phone parity baseline and release environments

## Status

Accepted, 2026-12-27. Deciders: Kaan.

Amends [ADR 0002](./0002-android-app.md) decisions 2, 9, 11, and 12. All other decisions in ADR 0002 stand unchanged, including the single `:app` Jetpack Compose shell over `crates/memry-core`, hand-written `AppGraph` and `VaultGraph`, single-file Google Play Services seams, `Context.noBackupFilesDir` storage, Keystore-backed keys, and desktop product semantics. Step 09c (#8139) owns replacing the English-only rule in `apps/android/AGENTS.md` and `apps/android/app/build.gradle.kts`.

## Context

ADR 0002 pinned the initial Android target to commit `c7b590c2f6e07c6aeb36304970b03f86abebd7a5` (2026-11-13). Between `c7b590c2f6` and `1e78c36f61de14c1502a6d155df30e3d4d88edd3` (2026-12-27), `main` added 245 first-parent commits and 77 merge-branch commits touching `apps/ios`, along with shared core, contract, binding, locale, sync-server route, and sync-protocol documentation changes.

Those changes expanded the compact iPhone product with paid-gated recovery setup (`#7950`, merged inside `#7979`), the Notes-first shell and guarded `memry://` links, Lens scanning and on-device OCR, touch and stylus drawing on whiteboards, desktop's 32-language set (`Languages.all`, including English), detailed note rows with saved icon appearances, pull-down Quick Open, calendar and repeat reminder alerts, Home Screen widgets and quick actions, and opt-in live event status. Epic #4550 grew from 52 steps to 70 steps to cover the complete phone experience.

## Decision

1. **Phone parity baseline (amends ADR 0002 decisions 2 and 12).** The compact phone parity target moves from `c7b590c2f6e07c6aeb36304970b03f86abebd7a5` to `1e78c36f61de14c1502a6d155df30e3d4d88edd3` on `main`. Commit `c7b590c2f6` remains the historical reference for older step notes. The baseline commit is a target, not a claim of verified parity. Parity is claimed only after an Android feature PR implements the journey, proves it on API 31 and API 37, updates [apps/android/parity/phone-inventory.md](./parity/phone-inventory.md), and passes Step 49 (#4599).
2. **Compact phone scope versus tablet-only and Apple-only code.** Every compact phone journey through `1e78c36f61` is in scope, including phone behavior added inside iPad-labeled commits or epics. Multi-column iPad layouts, sidebar boards, and window arrangements stay out of scope. Tablets, foldables, split screen, and rotation preserve the phone layout, draft, focus, and selection without clipping. Apple-only system mechanisms (Handoff, Spotlight App Shortcuts, Control Center controls, Live Activities, PencilKit, Vision, StoreKit, EventKit, MetricKit) are separated from the user behavior that needs a native Android equivalent. Any remaining difference is recorded for Kaan, never silently exempted.
3. **Continuous drift tracking and single inventory.** `pnpm android:ios-drift -- --base <sha> --target <sha> --out <file>` (`apps/android/scripts/ios-drift.mjs`) resolves full 40-character SHAs, requires full git history and a valid ancestry range, compares merge results against their first parent, and inspects merge branch commits as well as squash commits. It watches `apps/ios/`, `crates/memry-core/src/`, `packages/contracts/`, `packages/swift/`, `packages/kotlin/`, `packages/i18n/src/locales/`, `packages/i18n/src/shared/`, `apps/sync-server/src/routes/`, `apps/sync-server/src/middleware/`, and `apps/docs/src/architecture/sync-protocol.md`. No root `docs/` directory is created or referenced. [apps/android/parity/phone-inventory.md](./parity/phone-inventory.md) is the single reviewable inventory of compact phone entry points and reconciled drift from `c7b590c2f6` through `1e78c36f61`.
4. **Two release environments (amends ADR 0002 decisions 9 and 11).** Android uses two backend environments across three Gradle build types (`apps/android/app/build.gradle.kts`):
   - **Staging environment.** `debug` (`com.memrynote.app.debug`, unminified, pseudolocales enabled, signed with `apps/android/debug.keystore`) and `staging` (`com.memrynote.app.staging`, minified with R8 and resource shrinking, signed with `apps/android/debug.keystore`) both talk to staging. Agents build, run, and test staging builds only and keep staging billing tests separate from Play installs.
   - **Production environment.** `release` (`com.memrynote.app`, minified, Play-signed) talks to production and ships to Google Play internal testing only. Step 52 (#4602) verifies the Play-signed build with Kaan's approval before each upload or production action.

## Consequences

- Feature PRs check their own paths against `main` via `pnpm android:ios-drift` instead of deferring all post-snapshot drift to Step 49 (#4599).
- Every tablet-only exclusion requires source evidence of a width or size-class guard, preventing phone regressions from hiding inside iPad commits or multi-commit merges.
- Step 49 (#4599) runs `pnpm android:ios-drift` from `1e78c36f61de14c1502a6d155df30e3d4d88edd3` to the release candidate SHA and blocks release on any unresolved phone gap.
