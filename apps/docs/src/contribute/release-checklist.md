# Release parity checklist

Before the first Tauri release is published as a canary (gate G2 of Step 44, [#3561](https://github.com/memrynote/memry/issues/3561)), every line of this page needs a result. The page lists one row per user guide page, one row per parity row id that a step issue of epic [#3517](https://github.com/memrynote/memry/issues/3517) names in its `Parity rows` section, and the release rows of Step 44.

## How to walk a line

- **Platform** names where the line runs. An `e2e` line runs on an e2e build of the release commit (feature `e2e`, driven over WebDriver): macOS arm64 on a Mac, Windows 11 ARM64 and Ubuntu 24.04 in the vm-repro VMs with the e2e artifacts of that commit. A `candidate` line runs on the installed, signed release candidate, because deep links, notifications, EventKit and the keychain depend on the installed bundle.
- **Result** is `pass`, `fail` with the issue number, or `n/a` with the reason in Evidence. A failed line opens a GitHub issue labelled `ready-for-agent`, blocks G2, and is fixed in a separate PR.
- **Evidence** links the screenshots, logs or run that show the result.

## Regenerate

Run `node scripts/release/build-checklist.mjs` with `gh` signed in. It reads the user guide directory and the step issues #3518 to #3560, so a new guide page or parity row appears as a new line. It keeps the Result and Evidence of every line whose Id and Platform still exist, and moves a line with a result whose row is gone to Retired rows. Edit only the Result and Evidence columns by hand.

## User guide pages

| Id | Row | Owner | Platform | Result | Evidence |
| --- | --- | --- | --- | --- | --- |
| `guide:ai/agent-api-reference` | [Agent API reference](../user-guide/ai/agent-api-reference.md) | - | macOS arm64 e2e |  |  |
| `guide:ai/agent-backends` | [Agent Backends](../user-guide/ai/agent-backends.md) | - | macOS arm64 e2e |  |  |
| `guide:ai/agent-mcp` | [Agent Chat & MCP Server](../user-guide/ai/agent-mcp.md) | - | macOS arm64 e2e |  |  |
| `guide:ai/embeddings-search` | [Embeddings & Semantic Search](../user-guide/ai/embeddings-search.md) | - | macOS arm64 e2e |  |  |
| `guide:ai/inline-menu` | [Inline AI Menu](../user-guide/ai/inline-menu.md) | - | macOS arm64 e2e |  |  |
| `guide:ai/provider-setup` | [Provider Setup](../user-guide/ai/provider-setup.md) | - | macOS arm64 e2e |  |  |
| `guide:ai/voice-transcription` | [Voice Transcription](../user-guide/ai/voice-transcription.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/fastmail` | [Fastmail (CalDAV)](../user-guide/caldav/fastmail.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/icloud` | [Apple iCloud (CalDAV)](../user-guide/caldav/icloud.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/index` | [CalDAV Calendars](../user-guide/caldav/index.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/mailbox-org` | [mailbox.org (CalDAV)](../user-guide/caldav/mailbox-org.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/nextcloud` | [Nextcloud (CalDAV)](../user-guide/caldav/nextcloud.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/posteo` | [Posteo (CalDAV)](../user-guide/caldav/posteo.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/self-hosted` | [Radicale and Baïkal (Self-Hosted CalDAV)](../user-guide/caldav/self-hosted.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/synology` | [Synology Calendar (CalDAV)](../user-guide/caldav/synology.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/yahoo` | [Yahoo Calendar (CalDAV)](../user-guide/caldav/yahoo.md) | - | macOS arm64 e2e |  |  |
| `guide:caldav/zoho` | [Zoho Calendar (CalDAV)](../user-guide/caldav/zoho.md) | - | macOS arm64 e2e |  |  |
| `guide:calendar` | [Calendar](../user-guide/calendar.md) | - | macOS arm64 e2e |  |  |
| `guide:canvas/cards-and-links` | [Cards & Links](../user-guide/canvas/cards-and-links.md) | - | macOS arm64 e2e |  |  |
| `guide:canvas/organizing` | [Organizing Canvases](../user-guide/canvas/organizing.md) | - | macOS arm64 e2e |  |  |
| `guide:canvas/overview` | [Canvas Overview](../user-guide/canvas/overview.md) | - | macOS arm64 e2e |  |  |
| `guide:canvas/sections` | [Sections & Categorizing](../user-guide/canvas/sections.md) | - | macOS arm64 e2e |  |  |
| `guide:canvas/sync-and-limits` | [Canvas Sync & Limits](../user-guide/canvas/sync-and-limits.md) | - | macOS arm64 e2e |  |  |
| `guide:cli-reference` | [CLI Reference](../user-guide/cli-reference.md) | - | macOS arm64 e2e |  |  |
| `guide:cli` | [Command Line](../user-guide/cli.md) | - | macOS arm64 e2e |  |  |
| `guide:command-palette` | [Command Palette](../user-guide/command-palette.md) | - | macOS arm64 e2e |  |  |
| `guide:day-panel` | [Day Panel](../user-guide/day-panel.md) | - | macOS arm64 e2e |  |  |
| `guide:faq` | [Frequently Asked Questions](../user-guide/faq.md) | - | macOS arm64 e2e |  |  |
| `guide:folder-view` | [Folder View](../user-guide/folder-view.md) | - | macOS arm64 e2e |  |  |
| `guide:home-dashboard` | [Home Dashboard](../user-guide/home-dashboard.md) | - | macOS arm64 e2e |  |  |
| `guide:import` | [Importing Notes](../user-guide/import.md) | - | macOS arm64 e2e |  |  |
| `guide:inbox/capturing` | [Capturing to Inbox](../user-guide/inbox/capturing.md) | - | macOS arm64 e2e |  |  |
| `guide:inbox/filters` | [Filters & Views](../user-guide/inbox/filters.md) | - | macOS arm64 e2e |  |  |
| `guide:inbox/health` | [Health (Insights)](../user-guide/inbox/health.md) | - | macOS arm64 e2e |  |  |
| `guide:inbox/on-iphone` | [Inbox on iPhone](../user-guide/inbox/on-iphone.md) | - | macOS arm64 e2e |  |  |
| `guide:inbox/review-reminder` | [Daily Review Reminder](../user-guide/inbox/review-reminder.md) | - | macOS arm64 e2e |  |  |
| `guide:inbox/snooze-archive` | [Snooze & Archive](../user-guide/inbox/snooze-archive.md) | - | macOS arm64 e2e |  |  |
| `guide:inbox/triage` | [Triage Mode](../user-guide/inbox/triage.md) | - | macOS arm64 e2e |  |  |
| `guide:journal/calendar-navigation` | [Calendar Navigation](../user-guide/journal/calendar-navigation.md) | - | macOS arm64 e2e |  |  |
| `guide:journal/daily-entries` | [Daily Entries](../user-guide/journal/daily-entries.md) | - | macOS arm64 e2e |  |  |
| `guide:journal/on-iphone` | [Journal on iPhone](../user-guide/journal/on-iphone.md) | - | macOS arm64 e2e |  |  |
| `guide:journal/templates-settings` | [Journal Templates & Settings](../user-guide/journal/templates-settings.md) | - | macOS arm64 e2e |  |  |
| `guide:keyboard-shortcuts` | [Keyboard Shortcuts](../user-guide/keyboard-shortcuts.md) | - | macOS arm64 e2e |  |  |
| `guide:lens` | [Scanning on iPhone and iPad](../user-guide/lens.md) | - | macOS arm64 e2e |  |  |
| `guide:menu-bar` | [Menu Bar](../user-guide/menu-bar.md) | - | macOS arm64 e2e |  |  |
| `guide:menu-bar` | [Menu Bar](../user-guide/menu-bar.md) | - | Windows 11 ARM64 e2e |  |  |
| `guide:menu-bar` | [Menu Bar](../user-guide/menu-bar.md) | - | Ubuntu 24.04 e2e |  |  |
| `guide:notes/attachments` | [Attachments](../user-guide/notes/attachments.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/bookmarks-reminders` | [Bookmarks & Reminders](../user-guide/notes/bookmarks-reminders.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/cover-image` | [Cover Image](../user-guide/notes/cover-image.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/custom-icons` | [Custom Icons](../user-guide/notes/custom-icons.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/editing` | [Creating & Editing Notes](../user-guide/notes/editing.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/find-in-page` | [Find in Page](../user-guide/notes/find-in-page.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/folding` | [Folding Long Notes](../user-guide/notes/folding.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/mind-map` | [Mind Map](../user-guide/notes/mind-map.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/portals` | [Portals](../user-guide/notes/portals.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/properties-tags` | [Properties & Tags](../user-guide/notes/properties-tags.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/read-only-locks` | [Read-Only Locks](../user-guide/notes/read-only-locks.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/tags-with-fields` | [Tags With Fields](../user-guide/notes/tags-with-fields.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/version-history` | [Version History](../user-guide/notes/version-history.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/wiki-links` | [Wiki Links & Backlinks](../user-guide/notes/wiki-links.md) | - | macOS arm64 e2e |  |  |
| `guide:notes/writing-tools` | [Writing Tools](../user-guide/notes/writing-tools.md) | - | macOS arm64 e2e |  |  |
| `guide:projects` | [Projects](../user-guide/projects.md) | - | macOS arm64 e2e |  |  |
| `guide:readwise` | [Readwise](../user-guide/readwise.md) | - | macOS arm64 e2e |  |  |
| `guide:search` | [Search](../user-guide/search.md) | - | macOS arm64 e2e |  |  |
| `guide:settings` | [Settings Reference](../user-guide/settings.md) | - | macOS arm64 e2e |  |  |
| `guide:snooze-reminders` | [Snooze & Reminders](../user-guide/snooze-reminders.md) | - | macOS arm64 e2e |  |  |
| `guide:sticky` | [Sticky](../user-guide/sticky.md) | - | macOS arm64 e2e |  |  |
| `guide:sync/conflict-health` | [Conflict & Health](../user-guide/sync/conflict-health.md) | - | macOS arm64 e2e |  |  |
| `guide:sync/how-sync-works` | [How Sync Works](../user-guide/sync/how-sync-works.md) | - | macOS arm64 e2e |  |  |
| `guide:sync/iphone-plans` | [iPhone: Free Use and Sync Plans](../user-guide/sync/iphone-plans.md) | - | macOS arm64 e2e |  |  |
| `guide:sync/linking-devices` | [Linking Another Device](../user-guide/sync/linking-devices.md) | - | macOS arm64 e2e |  |  |
| `guide:sync/recovery-rotation` | [Recovery Key](../user-guide/sync/recovery-rotation.md) | - | macOS arm64 e2e |  |  |
| `guide:sync/web-account` | [Account on the Web](../user-guide/sync/web-account.md) | - | macOS arm64 e2e |  |  |
| `guide:tabs-split-view` | [Tabs & Split View](../user-guide/tabs-split-view.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/activity-log` | [Activity Log](../user-guide/tasks/activity-log.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/bulk-actions` | [Bulk Actions](../user-guide/tasks/bulk-actions.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/capturing` | [Capturing Tasks](../user-guide/tasks/capturing.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/drag-and-drop` | [Drag & Drop](../user-guide/tasks/drag-and-drop.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/filters-sorting` | [Filters & Sorting](../user-guide/tasks/filters-sorting.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/import-obsidian` | [Import from Obsidian Tasks](../user-guide/tasks/import-obsidian.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/import-ticktick` | [Import from TickTick](../user-guide/tasks/import-ticktick.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/import-todoist` | [Import from Todoist](../user-guide/tasks/import-todoist.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/list-vs-kanban` | [List vs Kanban](../user-guide/tasks/list-vs-kanban.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/on-iphone` | [Tasks on iPhone](../user-guide/tasks/on-iphone.md) | - | macOS arm64 e2e |  |  |
| `guide:tasks/subtasks-recurrence` | [Subtasks & Recurrence](../user-guide/tasks/subtasks-recurrence.md) | - | macOS arm64 e2e |  |  |
| `guide:templates` | [Templates](../user-guide/templates.md) | - | macOS arm64 e2e |  |  |

## Parity rows of the step issues

| Id | Row | Owner | Platform | Result | Evidence |
| --- | --- | --- | --- | --- | --- |
| `inv09#37` | Startup sequence (order) | #3519 | macOS arm64 e2e |  |  |
| `inv09#64` | Preload API surface (`window.api`) | #3519 | macOS arm64 e2e |  |  |
| `inv09#66` | Window broadcast helper | #3519, #3527 | macOS arm64 e2e |  |  |
| `inv09#70` | Environment/profile variants | #3519 | macOS arm64 e2e |  |  |
| `inv11#1` | Typed invoke surface (588 channels) | #3519 | macOS arm64 e2e |  |  |
| `inv11#2` | RPC domain generator | #3519 | macOS arm64 e2e |  |  |
| `inv11#3` | Validation and error envelope | #3519 | macOS arm64 e2e |  |  |
| `inv11#4` | Main to renderer broadcasts | #3519 | macOS arm64 e2e |  |  |
| `inv11#41` | Device profiles (`MEMRY_DEVICE`) | #3519 | macOS arm64 e2e |  |  |
| `inv11#51` | `memry` Rust CLI | #3519 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-generate-rpc-bindings-ts-generate-ipc-invoke-map-js-` | scripts/generate-rpc-bindings.ts, generate-ipc-invoke-map.js, pnpm ipc:generate/ipc:check, check:contracts, check:archit | #3519 | macOS arm64 e2e |  |  |
| `inv13#A2-github-workflows-editor-crypto-gates-yml-security-ci-yml-rus` | .github/workflows/editor-crypto-gates.yml, security-ci.yml, rust-ci.yml | #3519 | macOS arm64 e2e |  |  |
| `inv09#63` | Test hooks and test-only seams | #3520 | macOS arm64 e2e |  |  |
| `inv13#A2-src-main-test-hooks-ts-memrytesthooks` | src/main/test-hooks.ts (__memryTestHooks) | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-tests-e2e-fixtures-ts-fixtures-index-ts` | tests/e2e/fixtures.ts, fixtures/index.ts | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-utils-electron-lifecycle-ts-276-l` | utils/electron-lifecycle.ts (276 l.) | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-utils-electron-helpers-ts-713-l` | utils/electron-helpers.ts (713 l.) | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-utils-keychain-cleanup-ts-scripts-purge-e2e-keychain-mjs` | utils/keychain-cleanup.ts, scripts/purge-e2e-keychain.mjs | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-utils-sync-backend-ts-sync-proxy-ts-fixtures-sync-ts-tests-s` | utils/sync-backend.ts, sync-proxy.ts, fixtures/sync-.ts, tests/sync-harness | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-utils-network-control-ts` | utils/network-control.ts | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-utils-note-sync-helpers-ts-441-l` | utils/note-sync-helpers.ts (441 l.) | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-global-setup-ts` | global-setup.ts | #3520 | macOS arm64 e2e |  |  |
| `inv13#A1-config-playwright-config-ts` | config/playwright.config.ts | #3520 | macOS arm64 e2e |  |  |
| `inv13#A2-apps-desktop-scripts-agent-app-mjs-269-l` | apps/desktop/scripts/agent-app.mjs (269 l.) | #3521 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-dev-mjs-dev-build-reuse-mts-package-json-dev-dev-a-b` | scripts/dev.mjs, dev-build-reuse.mts, package.json dev, dev:a/b/c, dev:staging, dev:a:staging, root pnpm dev, pnpm stagi | #3521 | macOS arm64 e2e |  |  |
| `inv13#A2-pi-mcp-json-playwright-memry-npx-playwright-mcp-latest-cdp-e` | .pi/mcp.json (playwright-memry: npx @playwright/mcp@latest --cdp-endpoint http://127.0.0.1:9222 --output-dir /tmp/memry- | #3521, #3560 | macOS arm64 e2e |  |  |
| `inv01#6` | Markdown -> Y.Doc seed (file to body) | #3522 | macOS arm64 e2e |  |  |
| `inv01#7` | Y.Doc -> markdown serialization | #3522 | macOS arm64 e2e |  |  |
| `inv01#14` | Core block types | #3522 | macOS arm64 e2e |  |  |
| `inv01#15` | Callout block | #3522 | macOS arm64 e2e |  |  |
| `inv01#16` | Structured quote | #3522 | macOS arm64 e2e |  |  |
| `inv01#17` | Toggle list | #3522 | macOS arm64 e2e |  |  |
| `inv01#18` | Multi-column layout | #3522 | macOS arm64 e2e |  |  |
| `inv01#19` | Math block | #3522 | macOS arm64 e2e |  |  |
| `inv01#20` | Diagram (Mermaid) | #3522 | macOS arm64 e2e |  |  |
| `inv01#21` | Whiteboard block | #3522 | macOS arm64 e2e |  |  |
| `inv01#22` | View block (`memry-view`) and charts | #3522 | macOS arm64 e2e |  |  |
| `inv01#23` | Code block | #3522 | macOS arm64 e2e |  |  |
| `inv01#24` | File block, PDF, audio, video, HTML embed | #3522 | macOS arm64 e2e |  |  |
| `inv01#25` | Image block | #3522 | macOS arm64 e2e |  |  |
| `inv01#26` | YouTube embed block | #3522 | macOS arm64 e2e |  |  |
| `inv01#27` | Bookmark block | #3522 | macOS arm64 e2e |  |  |
| `inv01#28` | Task block and inline checkboxes | #3522 | macOS arm64 e2e |  |  |
| `inv01#29` | Tables | #3522 | macOS arm64 e2e |  |  |
| `inv01#30` | Inline wiki link | #3522 | macOS arm64 e2e |  |  |
| `inv01#31` | Inline hash tag | #3522 | macOS arm64 e2e |  |  |
| `inv01#32` | Inline date mention | #3522 | macOS arm64 e2e |  |  |
| `inv01#33` | Inline link mention | #3522 | macOS arm64 e2e |  |  |
| `inv01#34` | Inline image and inline checkbox in table cells | #3522 | macOS arm64 e2e |  |  |
| `inv01#35` | HTML comment node and Obsidian `%%` comments | #3522 | macOS arm64 e2e |  |  |
| `inv01#36` | Marks and block sidecars | #3522 | macOS arm64 e2e |  |  |
| `inv01#37` | Footnotes, link references, hard breaks | #3522 | macOS arm64 e2e |  |  |
| `inv11#42` | App identity and profile directory | #3523 | macOS arm64 e2e |  |  |
| `inv06#58` | App identity pin / safeStorage identity probe | #3523 | macOS arm64 e2e |  |  |
| `inv09#38` | App identity, userData path and keychain name | #3523 | macOS arm64 e2e |  |  |
| `inv09#38` | App identity, userData path and keychain name | #3523 | Windows 11 ARM64 e2e |  |  |
| `inv09#38` | App identity, userData path and keychain name | #3523 | Ubuntu 24.04 e2e |  |  |
| `inv09#38` | App identity, userData path and keychain name | #3523 | macOS arm64 candidate |  |  |
| `inv09#38` | App identity, userData path and keychain name | #3523 | Windows 11 ARM64 candidate |  |  |
| `inv09#38` | App identity, userData path and keychain name | #3523 | Ubuntu 24.04 candidate |  |  |
| `inv09#56` | Updater backends (today) | #3524, #3555 | macOS arm64 e2e |  |  |
| `inv09#61` | Installers and packaging config | #3524 | macOS arm64 e2e |  |  |
| `inv06#82` | DB corruption repair prompt | #3525 | macOS arm64 e2e |  |  |
| `inv08#47` | Open folder as vault (picker) | #3525 | macOS arm64 e2e |  |  |
| `inv08#48` | Create vault | #3525 | macOS arm64 e2e |  |  |
| `inv08#49` | Vault open pipeline | #3525 | macOS arm64 e2e |  |  |
| `inv08#50` | Close vault and lifecycle queue | #3525 | macOS arm64 e2e |  |  |
| `inv08#51` | Vault registry (`memry-config.json`) | #3525 | macOS arm64 e2e |  |  |
| `inv08#52` | Switch vault and switch UX | #3525 | macOS arm64 e2e |  |  |
| `inv08#53` | Vault list, missing vaults, forget | #3525 | macOS arm64 e2e |  |  |
| `inv08#54` | Vault icon, name, accent | #3525 | macOS arm64 e2e |  |  |
| `inv08#60` | Auto-open last vault and launch selection | #3525 | macOS arm64 e2e |  |  |
| `inv09#39` | Config store (`memry-config.json`) | #3525 | macOS arm64 e2e |  |  |
| `inv11#8` | data.db lifecycle | #3525 | macOS arm64 e2e |  |  |
| `inv11#9` | Additive-migration rule and journal | #3525 | macOS arm64 e2e |  |  |
| `inv11#10` | index.db lifecycle and health | #3525 | macOS arm64 e2e |  |  |
| `inv11#13` | Custom SQL functions and collations | #3525 | macOS arm64 e2e |  |  |
| `inv11#14` | data.db corruption detect and recover | #3525 | macOS arm64 e2e |  |  |
| `inv11#18` | App config store | #3525 | macOS arm64 e2e |  |  |
| `inv11#22` | Vault open/close orchestration | #3525 | macOS arm64 e2e |  |  |
| `inv11#28` | Projection bus/runtime | #3525 | macOS arm64 e2e |  |  |
| `inv11#29` | Projectors (9) | #3525 | macOS arm64 e2e |  |  |
| `inv11#30` | Reconcile passes | #3525 | macOS arm64 e2e |  |  |
| `inv11#39` | Vault registry and multi-vault | #3525 | macOS arm64 e2e |  |  |
| `inv11#54` | Agent live-app debug query | #3525 | macOS arm64 e2e |  |  |
| `inv10#1` | Generic settings get/set | #3526 | macOS arm64 e2e |  |  |
| `inv10#2` | Settings groups (general, editor, tasks, keyboard, sync, backup, voiceTranscription, calendar, features, inbox, sticky) | #3526 | macOS arm64 e2e |  |  |
| `inv10#3` | General: theme | #3526 | macOS arm64 e2e |  |  |
| `inv10#4` | Startup theme (sync, pre-first-frame) | #3526 | macOS arm64 e2e |  |  |
| `inv10#5` | Color theme + accent + background/foreground overrides | #3526 | macOS arm64 e2e |  |  |
| `inv10#6` | Font size | #3526 | macOS arm64 e2e |  |  |
| `inv10#7` | Font family + custom + system font picker | #3526 | macOS arm64 e2e |  |  |
| `inv10#8` | Display density | #3526 | macOS arm64 e2e |  |  |
| `inv10#9` | Zoom | #3526 | macOS arm64 e2e |  |  |
| `inv10#10` | Language selection | #3526 | macOS arm64 e2e |  |  |
| `inv10#11` | Startup locale resolution | #3526 | macOS arm64 e2e |  |  |
| `inv10#12` | Renderer i18n runtime | #3526 | macOS arm64 e2e |  |  |
| `inv10#13` | Main-process i18n | #3526 | macOS arm64 e2e |  |  |
| `inv10#14` | RTL / direction | #3526 | macOS arm64 e2e |  |  |
| `inv10#15` | i18n tooling | #3526 | macOS arm64 e2e |  |  |
| `inv10#16` | Locale-aware formatting | #3526 | macOS arm64 e2e |  |  |
| `inv10#17` | General toggles | #3526 | macOS arm64 e2e |  |  |
| `inv10#18` | Editor settings | #3526 | macOS arm64 e2e |  |  |
| `inv10#19` | Shortcuts settings | #3526 | macOS arm64 e2e |  |  |
| `inv10#20` | Modules (features) + drill-ins | #3526 | macOS arm64 e2e |  |  |
| `inv10#21` | Journal settings | #3526 | macOS arm64 e2e |  |  |
| `inv10#22` | Tasks settings | #3526 | macOS arm64 e2e |  |  |
| `inv10#23` | Inbox settings | #3526 | macOS arm64 e2e |  |  |
| `inv10#25` | Sidebar settings | #3526 | macOS arm64 e2e |  |  |
| `inv10#26` | Callout types, tag searches, graph views, saved filters | #3526 | macOS arm64 e2e |  |  |
| `inv10#29` | Vault / import / tags / account / templates / setup-wizard sections | #3526 | macOS arm64 e2e |  |  |
| `inv10#30` | Settings modal, deep links, search | #3526 | macOS arm64 e2e |  |  |
| `inv10#30` | Settings modal, deep links, search | #3526 | Windows 11 ARM64 e2e |  |  |
| `inv10#30` | Settings modal, deep links, search | #3526 | Ubuntu 24.04 e2e |  |  |
| `inv10#30` | Settings modal, deep links, search | #3526 | macOS arm64 candidate |  |  |
| `inv10#30` | Settings modal, deep links, search | #3526 | Windows 11 ARM64 candidate |  |  |
| `inv10#30` | Settings modal, deep links, search | #3526 | Ubuntu 24.04 candidate |  |  |
| `inv10#31` | Settings sync (field clocks) | #3526 | macOS arm64 e2e |  |  |
| `inv10#32` | Vault-portable preferences | #3526 | macOS arm64 e2e |  |  |
| `inv10#33` | App-level store | #3526 | macOS arm64 e2e |  |  |
| `inv10#36` | Telemetry opt-out | #3526 | macOS arm64 e2e |  |  |
| `inv10#37` | Telemetry client | #3526 | macOS arm64 e2e |  |  |
| `inv10#38` | Install ID | #3526 | macOS arm64 e2e |  |  |
| `inv10#39` | Lifecycle events | #3526 | macOS arm64 e2e |  |  |
| `inv10#40` | Crash detection | #3526 | macOS arm64 e2e |  |  |
| `inv10#41` | Main error reporting | #3526 | macOS arm64 e2e |  |  |
| `inv10#42` | Renderer error reporting | #3526 | macOS arm64 e2e |  |  |
| `inv10#43` | Log file | #3526 | macOS arm64 e2e |  |  |
| `inv10#44` | Worker log forwarding | #3526 | macOS arm64 e2e |  |  |
| `inv10#45` | Log shipping (Path A) | #3526 | macOS arm64 e2e |  |  |
| `inv10#46` | Redaction | #3526 | macOS arm64 e2e |  |  |
| `inv10#47` | Incident report (Path B) | #3526 | macOS arm64 e2e |  |  |
| `inv10#48` | Feedback submit | #3526 | macOS arm64 e2e |  |  |
| `inv10#50` | Domain-event telemetry | #3526 | macOS arm64 e2e |  |  |
| `inv10#51` | Accessibility: SR announcer | #3526 | macOS arm64 e2e |  |  |
| `inv10#52` | Accessibility/motion CSS | #3526 | macOS arm64 e2e |  |  |
| `inv10#53` | Base CSS/theme tokens | #3526 | macOS arm64 e2e |  |  |
| `inv10#54` | Sticky window settings | #3526 | macOS arm64 e2e |  |  |
| `inv10#55` | Runtime effects | #3526 | macOS arm64 e2e |  |  |
| `inv10#56` | Env/runtime config | #3526 | macOS arm64 e2e |  |  |
| `inv09#36` | Startup phases and deferred tasks | #3526, #3557 | macOS arm64 e2e |  |  |
| `inv09#40` | First-run locale detection and pre-boot copy | #3526 | macOS arm64 e2e |  |  |
| `inv09#42` | Pre-paint renderer bootstrap (preload) | #3526 | macOS arm64 e2e |  |  |
| `inv11#17` | Settings dual store | #3526 | macOS arm64 e2e |  |  |
| `inv12#18` | Settings | #3526 | macOS arm64 e2e |  |  |
| `inv12#27` | Telemetry | #3526 | macOS arm64 e2e |  |  |
| `inv12#40` | settings | #3526 | macOS arm64 e2e |  |  |
| `inv09#1` | Main window creation and options | #3527 | macOS arm64 e2e |  |  |
| `inv09#2` | Vault picker size and picker<->app transition | #3527 | macOS arm64 e2e |  |  |
| `inv09#3` | Window bounds persistence | #3527 | macOS arm64 e2e |  |  |
| `inv09#4` | Main window reveal, failure recovery, timeline | #3527 | macOS arm64 e2e |  |  |
| `inv09#5` | Title bar per OS | #3527 | macOS arm64 e2e |  |  |
| `inv09#6` | Window drag regions | #3527 | macOS arm64 e2e |  |  |
| `inv09#7` | Window control IPC (min/max/close) | #3527 | macOS arm64 e2e |  |  |
| `inv09#10` | Application menu: structure | #3527 | macOS arm64 e2e |  |  |
| `inv09#11` | Menu items -> renderer commands ("bridge") | #3527 | macOS arm64 e2e |  |  |
| `inv09#12` | Menu accelerators and rebinds | #3527 | macOS arm64 e2e |  |  |
| `inv09#13` | Native editable-text context menu | #3527 | macOS arm64 e2e |  |  |
| `inv09#16` | Generic native context menu API | #3527 | macOS arm64 e2e |  |  |
| `inv09#28` | Startup-error recovery window | #3527 | macOS arm64 e2e |  |  |
| `inv09#32` | Mouse, keyboard and trackpad back/forward | #3527 | macOS arm64 e2e |  |  |
| `inv09#41` | Zoom | #3527 | macOS arm64 e2e |  |  |
| `inv09#44` | CSP | #3527 | macOS arm64 e2e |  |  |
| `inv09#45` | `memry-file://` protocol | #3527 | macOS arm64 e2e |  |  |
| `inv09#46` | `memry-html://` protocol | #3527 | macOS arm64 e2e |  |  |
| `inv09#47` | Frame navigation guard, window.open, external links | #3527 | macOS arm64 e2e |  |  |
| `inv09#48` | YouTube embed referrer | #3527 | macOS arm64 e2e |  |  |
| `inv09#49` | Session permissions (deny by default) | #3527 | macOS arm64 e2e |  |  |
| `inv09#67` | File drop paths | #3527 | macOS arm64 e2e |  |  |
| `inv09#68` | Dev-only behaviours | #3527 | macOS arm64 e2e |  |  |
| `inv09#73` | Menu command: Close Window / Cmd+W split | #3527 | macOS arm64 e2e |  |  |
| `inv01#53` | `memry-file://` protocol | #3527 | macOS arm64 e2e |  |  |
| `inv01#54` | `memry-html://` protocol and HTML attachment embed | #3527 | macOS arm64 e2e |  |  |
| `inv09#8` | Close-to-tray and tray | #3528 | macOS arm64 e2e |  |  |
| `inv09#8` | Close-to-tray and tray | #3528 | Windows 11 ARM64 e2e |  |  |
| `inv09#8` | Close-to-tray and tray | #3528 | Ubuntu 24.04 e2e |  |  |
| `inv09#9` | Tray menu | #3528 | macOS arm64 e2e |  |  |
| `inv09#9` | Tray menu | #3528 | Windows 11 ARM64 e2e |  |  |
| `inv09#9` | Tray menu | #3528 | Ubuntu 24.04 e2e |  |  |
| `inv09#14` | Note-editor context menu hand-off with spelling data | #3528 | macOS arm64 e2e |  |  |
| `inv09#15` | Spellcheck on/off and personal dictionary | #3528 | macOS arm64 e2e |  |  |
| `inv09#19` | Global shortcut: quick capture (configured + fallback) | #3528 | macOS arm64 e2e |  |  |
| `inv09#19` | Global shortcut: quick capture (configured + fallback) | #3528 | Windows 11 ARM64 e2e |  |  |
| `inv09#19` | Global shortcut: quick capture (configured + fallback) | #3528 | Ubuntu 24.04 e2e |  |  |
| `inv09#29` | Deep links (`memry://`) | #3528 | macOS arm64 e2e |  |  |
| `inv09#29` | Deep links (`memry://`) | #3528 | Windows 11 ARM64 e2e |  |  |
| `inv09#29` | Deep links (`memry://`) | #3528 | Ubuntu 24.04 e2e |  |  |
| `inv09#29` | Deep links (`memry://`) | #3528 | macOS arm64 candidate |  |  |
| `inv09#29` | Deep links (`memry://`) | #3528 | Windows 11 ARM64 candidate |  |  |
| `inv09#29` | Deep links (`memry://`) | #3528 | Ubuntu 24.04 candidate |  |  |
| `inv09#30` | Single instance | #3528 | macOS arm64 e2e |  |  |
| `inv09#31` | macOS Dock activate and window-all-closed | #3528 | macOS arm64 e2e |  |  |
| `inv09#33` | Flush-on-quit/close handshake | #3528 | macOS arm64 e2e |  |  |
| `inv09#34` | Graceful shutdown sequence | #3528 | macOS arm64 e2e |  |  |
| `inv09#35` | Crash and failure guards | #3528 | macOS arm64 e2e |  |  |
| `inv09#54` | Power events | #3528 | macOS arm64 e2e |  |  |
| `inv09#58` | Windows install layout and AppUserModelID | #3528 | macOS arm64 e2e |  |  |
| `inv09#69` | Login item (start on boot) | #3528 | macOS arm64 e2e |  |  |
| `inv09#74` | OAuth/loopback state for deep link | #3528 | macOS arm64 e2e |  |  |
| `inv09#74` | OAuth/loopback state for deep link | #3528 | Windows 11 ARM64 e2e |  |  |
| `inv09#74` | OAuth/loopback state for deep link | #3528 | Ubuntu 24.04 e2e |  |  |
| `inv09#74` | OAuth/loopback state for deep link | #3528 | macOS arm64 candidate |  |  |
| `inv09#74` | OAuth/loopback state for deep link | #3528 | Windows 11 ARM64 candidate |  |  |
| `inv09#74` | OAuth/loopback state for deep link | #3528 | Ubuntu 24.04 candidate |  |  |
| `inv01#45` | Spellcheck and editor context menu | #3528 | macOS arm64 e2e |  |  |
| `inv07#49` | Deep links / agent refs for events | #3528 | macOS arm64 e2e |  |  |
| `inv07#49` | Deep links / agent refs for events | #3528 | Windows 11 ARM64 e2e |  |  |
| `inv07#49` | Deep links / agent refs for events | #3528 | Ubuntu 24.04 e2e |  |  |
| `inv07#49` | Deep links / agent refs for events | #3528 | macOS arm64 candidate |  |  |
| `inv07#49` | Deep links / agent refs for events | #3528 | Windows 11 ARM64 candidate |  |  |
| `inv07#49` | Deep links / agent refs for events | #3528 | Ubuntu 24.04 candidate |  |  |
| `inv10#49` | GPU crash guard | #3528 | macOS arm64 e2e |  |  |
| `inv12#60` | Notifications | #3528 | macOS arm64 e2e |  |  |
| `inv12#60` | Notifications | #3528 | Windows 11 ARM64 e2e |  |  |
| `inv12#60` | Notifications | #3528 | Ubuntu 24.04 e2e |  |  |
| `inv12#60` | Notifications | #3528 | macOS arm64 candidate |  |  |
| `inv12#60` | Notifications | #3528 | Windows 11 ARM64 candidate |  |  |
| `inv12#60` | Notifications | #3528 | Ubuntu 24.04 candidate |  |  |
| `inv11#16` | Vault config cache | #3529 | macOS arm64 e2e |  |  |
| `inv11#21` | Vault init | #3529 | macOS arm64 e2e |  |  |
| `inv11#23` | Note file write path | #3529 | macOS arm64 e2e |  |  |
| `inv11#26` | File watcher | #3529 | macOS arm64 e2e |  |  |
| `inv11#26` | File watcher | #3529 | Windows 11 ARM64 e2e |  |  |
| `inv11#26` | File watcher | #3529 | Ubuntu 24.04 e2e |  |  |
| `inv11#27` | Vault unreachable handling | #3529 | macOS arm64 e2e |  |  |
| `inv11#31` | CRDT write-back to file | #3529 | macOS arm64 e2e |  |  |
| `inv11#32` | External edit feed | #3529 | macOS arm64 e2e |  |  |
| `inv11#33` | Property definitions file | #3529 | macOS arm64 e2e |  |  |
| `inv11#34` | Vault activity log | #3529 | macOS arm64 e2e |  |  |
| `inv01#8` | Vault write-back | #3529 | macOS arm64 e2e |  |  |
| `inv01#9` | External file edit ingest | #3529 | macOS arm64 e2e |  |  |
| `inv08#23` | Obsidian vault open-as-copy | #3529, #3549 | macOS arm64 e2e |  |  |
| `inv08#55` | `.memry` layout and config | #3529 | macOS arm64 e2e |  |  |
| `inv08#62` | Vault activity log | #3529, #3549 | macOS arm64 e2e |  |  |
| `inv06#36` | Markdown write-back from CRDT | #3529 | macOS arm64 e2e |  |  |
| `inv06#8` | Bulk-apply journal (crash safety) | #3529 | macOS arm64 e2e |  |  |
| `inv01#50` | Cover image | #3530 | macOS arm64 e2e |  |  |
| `inv01#51` | Custom icons | #3530 | macOS arm64 e2e |  |  |
| `inv01#56` | Note CRUD IPC on the note file | #3530 | macOS arm64 e2e |  |  |
| `inv01#57` | Local-only notes | #3530 | macOS arm64 e2e |  |  |
| `inv01#60` | Wiki-link resolution, backlinks, unlinked mentions | #3530 | macOS arm64 e2e |  |  |
| `inv01#61` | Note header: title, icon, emoji, tags row, info section | #3530 | macOS arm64 e2e |  |  |
| `inv04#54` | Unsplash | #3530 | macOS arm64 e2e |  |  |
| `inv08#61` | Reindex, reveal, status events | #3530 | macOS arm64 e2e |  |  |
| `inv12#28` | note | #3530 | macOS arm64 e2e |  |  |
| `inv12#29` | journal | #3530 | macOS arm64 e2e |  |  |
| `inv12#30` | folder_config | #3530 | macOS arm64 e2e |  |  |
| `inv12#31` | custom_icon | #3530 | macOS arm64 e2e |  |  |
| `inv12#32` | tag_definition | #3530 | macOS arm64 e2e |  |  |
| `inv12#33` | tag_category | #3530 | macOS arm64 e2e |  |  |
| `inv12#34` | property_definition | #3530 | macOS arm64 e2e |  |  |
| `inv12#35` | template | #3530 | macOS arm64 e2e |  |  |
| `inv02#1` | Notes tree (Collections section) | #3530 | macOS arm64 e2e |  |  |
| `inv02#3` | Create note / folder | #3530 | macOS arm64 e2e |  |  |
| `inv02#4` | Rename note / folder | #3530 | macOS arm64 e2e |  |  |
| `inv02#5` | Move note / folder (drag and drop, Move to folder) | #3530 | macOS arm64 e2e |  |  |
| `inv02#6` | Duplicate note / folder | #3530 | macOS arm64 e2e |  |  |
| `inv02#7` | Delete note / folder | #3530 | macOS arm64 e2e |  |  |
| `inv02#8` | Folder icons and folder config | #3530 | macOS arm64 e2e |  |  |
| `inv02#12` | Sidebar tags list | #3530 | macOS arm64 e2e |  |  |
| `inv02#31` | Journal: daily entries | #3530 | macOS arm64 e2e |  |  |
| `inv02#32` | Journal: calendar navigation | #3530 | macOS arm64 e2e |  |  |
| `inv02#33` | Journal: templates and settings | #3530 | macOS arm64 e2e |  |  |
| `inv02#34` | Journal reminders and habit/property charts | #3530 | macOS arm64 e2e |  |  |
| `inv02#35` | Templates (settings list, editor, apply/insert/save-as) | #3530 | macOS arm64 e2e |  |  |
| `inv02#36` | Wiki links, backlinks, outgoing links, unlinked mentions (UI side) | #3530 | macOS arm64 e2e |  |  |
| `inv02#40` | Tags hub | #3530 | macOS arm64 e2e |  |  |
| `inv02#41` | Tag page | #3530 | macOS arm64 e2e |  |  |
| `inv02#42` | Tags with fields (tag schema) | #3530 | macOS arm64 e2e |  |  |
| `inv02#43` | Properties and property definitions | #3530 | macOS arm64 e2e |  |  |
| `inv11#24` | Per-note write ordering | #3530 | macOS arm64 e2e |  |  |
| `inv11#25` | Vault indexer (open-time walk) | #3530 | macOS arm64 e2e |  |  |
| `inv11#35` | Folder config `.folder.md` | #3530 | macOS arm64 e2e |  |  |
| `inv11#36` | Custom icons / home covers storage | #3530 | macOS arm64 e2e |  |  |
| `inv12#1` | Notes (records) | #3530 | macOS arm64 e2e |  |  |
| `inv12#3` | Folders | #3530 | macOS arm64 e2e |  |  |
| `inv12#4` | Tags | #3530 | macOS arm64 e2e |  |  |
| `inv12#5` | Properties | #3530 | macOS arm64 e2e |  |  |
| `inv12#6` | Templates | #3530 | macOS arm64 e2e |  |  |
| `inv12#7` | Journal | #3530 | macOS arm64 e2e |  |  |
| `inv12#17` | Linking | #3530 | macOS arm64 e2e |  |  |
| `inv01#1` | Editor shell | #3531 | macOS arm64 e2e |  |  |
| `inv01#2` | Renderer Yjs IPC provider | #3531 | macOS arm64 e2e |  |  |
| `inv01#3` | Y.Doc ownership and open-doc lifecycle | #3531 | macOS arm64 e2e |  |  |
| `inv01#4` | CRDT persistence store | #3531 | macOS arm64 e2e |  |  |
| `inv01#5` | Store epoch, legacy partition, sign-out keeps store | #3531 | macOS arm64 e2e |  |  |
| `inv01#10` | Note-open does not modify file (fixed point) | #3531 | macOS arm64 e2e |  |  |
| `inv01#11` | Large-file classification (sync/editor gate) | #3531 | macOS arm64 e2e |  |  |
| `inv01#12` | Large-file read-only viewer | #3531 | macOS arm64 e2e |  |  |
| `inv01#13` | Find in large file | #3531 | macOS arm64 e2e |  |  |
| `inv01#38` | Slash menu, block menu, side menu, drag/marquee | #3531 | macOS arm64 e2e |  |  |
| `inv01#39` | Block clipboard, paste, formatting menus | #3531 | macOS arm64 e2e |  |  |
| `inv01#40` | Template insert/apply on a note | #3531 | macOS arm64 e2e |  |  |
| `inv01#41` | Appended and rewritten body from main | #3531 | macOS arm64 e2e |  |  |
| `inv01#42` | Find in page | #3531 | macOS arm64 e2e |  |  |
| `inv01#43` | Comments and suggestions (review) | #3531 | macOS arm64 e2e |  |  |
| `inv01#44` | Writing tools: alternatives, ghost, overflow | #3531 | macOS arm64 e2e |  |  |
| `inv01#46` | Version history | #3531 | macOS arm64 e2e |  |  |
| `inv01#47` | Read-only locks | #3531 | macOS arm64 e2e |  |  |
| `inv01#48` | Note folding (AI summary levels) | #3531, #3539 | macOS arm64 e2e |  |  |
| `inv01#49` | Mind map | #3531 | macOS arm64 e2e |  |  |
| `inv01#52` | Attachment storage | #3531 | macOS arm64 e2e |  |  |
| `inv01#55` | Viewers: PDF, image, audio, video | #3531 | macOS arm64 e2e |  |  |
| `inv01#59` | Saving, word count, body-sync hint | #3531 | macOS arm64 e2e |  |  |
| `inv01#63` | Journal day bodies | #3531 | macOS arm64 e2e |  |  |
| `inv06#28` | CRDT body sync: Y.Doc ownership | #3531 | macOS arm64 e2e |  |  |
| `inv06#29` | CRDT store lifecycle | #3531 | macOS arm64 e2e |  |  |
| `inv06#30` | CRDT preflight child | #3531 | macOS arm64 e2e |  |  |
| `inv06#34` | CRDT local compaction | #3531 | macOS arm64 e2e |  |  |
| `inv11#38` | Attachments layout | #3531 | macOS arm64 e2e |  |  |
| `inv11#6` | CRDT IPC provider | #3531 | macOS arm64 e2e |  |  |
| `inv11#7` | Binary payload channels | #3531 | macOS arm64 e2e |  |  |
| `inv12#2` | Note bodies / CRDT | #3531 | macOS arm64 e2e |  |  |
| `inv06#57` | Secret storage (keychain) | #3532 | macOS arm64 e2e |  |  |
| `inv06#57` | Secret storage (keychain) | #3532 | Windows 11 ARM64 e2e |  |  |
| `inv06#57` | Secret storage (keychain) | #3532 | Ubuntu 24.04 e2e |  |  |
| `inv06#57` | Secret storage (keychain) | #3532 | macOS arm64 candidate |  |  |
| `inv06#57` | Secret storage (keychain) | #3532 | Windows 11 ARM64 candidate |  |  |
| `inv06#57` | Secret storage (keychain) | #3532 | Ubuntu 24.04 candidate |  |  |
| `inv06#77` | Certificate pinning | #3532 | macOS arm64 e2e |  |  |
| `inv09#50` | Certificate pinning on the renderer session | #3532 | macOS arm64 e2e |  |  |
| `inv11#19` | Secret storage | #3532 | macOS arm64 e2e |  |  |
| `inv12#56` | SecureStore | #3532 | macOS arm64 e2e |  |  |
| `inv12#57` | Transport | #3532 | macOS arm64 e2e |  |  |
| `inv12#58` | Reachability | #3532 | macOS arm64 e2e |  |  |
| `inv12#59` | FileProtection | #3532 | macOS arm64 e2e |  |  |
| `inv06#10` | Item handlers (27 record types) | #3533 | macOS arm64 e2e |  |  |
| `inv12#50` | agent_conversation | #3533 | macOS arm64 e2e |  |  |
| `inv12#51` | agent_message | #3533 | macOS arm64 e2e |  |  |
| `inv12#52` | canvas_folder | #3533 | macOS arm64 e2e |  |  |
| `inv12#53` | home_page | #3533 | macOS arm64 e2e |  |  |
| `inv12#54` | vault_lock | #3533 | macOS arm64 e2e |  |  |
| `inv12#55` | sticky_draft | #3533 | macOS arm64 e2e |  |  |
| `inv06#1` | Sync runtime start gates | #3534 | macOS arm64 e2e |  |  |
| `inv06#2` | Sync status + indicator + popover | #3534 | macOS arm64 e2e |  |  |
| `inv06#3` | Sync Now result reasons | #3534 | macOS arm64 e2e |  |  |
| `inv06#4` | Pause / auto-pause on clock skew | #3534 | macOS arm64 e2e |  |  |
| `inv06#5` | Record push (outbox) | #3534 | macOS arm64 e2e |  |  |
| `inv06#6` | Record pull + cursor | #3534 | macOS arm64 e2e |  |  |
| `inv06#7` | Apply order, parent-retry, orphan repair | #3534 | macOS arm64 e2e |  |  |
| `inv06#9` | Error ledgers: corrupt / quarantine / schema-invalid | #3534 | macOS arm64 e2e |  |  |
| `inv06#11` | Field-level vector-clock merge | #3534 | macOS arm64 e2e |  |  |
| `inv06#12` | Tombstones / delete-wins / delete attestation | #3534 | macOS arm64 e2e |  |  |
| `inv06#13` | Delete-wins keeps unseen text | #3534 | macOS arm64 e2e |  |  |
| `inv06#14` | Purged tombstones | #3534 | macOS arm64 e2e |  |  |
| `inv06#15` | Unknown-field preservation | #3534 | macOS arm64 e2e |  |  |
| `inv06#16` | Sync intents (durable local->adapter replay) | #3534 | macOS arm64 e2e |  |  |
| `inv06#18` | Manifest integrity check | #3534 | macOS arm64 e2e |  |  |
| `inv06#19` | Fresh-device bootstrap session | #3534 | macOS arm64 e2e |  |  |
| `inv06#20` | Packs (MPAK) bootstrap | #3534 | macOS arm64 e2e |  |  |
| `inv06#21` | Realtime WebSocket | #3534 | macOS arm64 e2e |  |  |
| `inv06#22` | Periodic pull tick | #3534 | macOS arm64 e2e |  |  |
| `inv06#23` | Error recovery policy | #3534 | macOS arm64 e2e |  |  |
| `inv06#24` | Offline/online + suspend/resume | #3534 | macOS arm64 e2e |  |  |
| `inv06#25` | Client version header + floor | #3534 | macOS arm64 e2e |  |  |
| `inv06#26` | Version-incompatible UX | #3534 | macOS arm64 e2e |  |  |
| `inv06#27` | Entitlement gating of sync | #3534, #3537 | macOS arm64 e2e |  |  |
| `inv06#31` | Note body outbox | #3534 | macOS arm64 e2e |  |  |
| `inv06#32` | CRDT update push + encryption | #3534 | macOS arm64 e2e |  |  |
| `inv06#33` | CRDT snapshots + scheduler | #3534 | macOS arm64 e2e |  |  |
| `inv06#35` | CRDT body pull | #3534 | macOS arm64 e2e |  |  |
| `inv06#37` | Journal day merge | #3534 | macOS arm64 e2e |  |  |
| `inv06#38` | Settings sync | #3534 | macOS arm64 e2e |  |  |
| `inv06#45` | Large notes / size ceiling | #3534 | macOS arm64 e2e |  |  |
| `inv06#46` | Per-note sync state + unsent notes | #3534 | macOS arm64 e2e |  |  |
| `inv06#47` | Conflict health (behavioural) | #3534 | macOS arm64 e2e |  |  |
| `inv06#48` | Sync history | #3534 | macOS arm64 e2e |  |  |
| `inv06#59` | Keychain unavailable recovery | #3534 | macOS arm64 e2e |  |  |
| `inv06#59` | Keychain unavailable recovery | #3534 | Windows 11 ARM64 e2e |  |  |
| `inv06#59` | Keychain unavailable recovery | #3534 | Ubuntu 24.04 e2e |  |  |
| `inv06#59` | Keychain unavailable recovery | #3534 | macOS arm64 candidate |  |  |
| `inv06#59` | Keychain unavailable recovery | #3534 | Windows 11 ARM64 candidate |  |  |
| `inv06#59` | Keychain unavailable recovery | #3534 | Ubuntu 24.04 candidate |  |  |
| `inv06#79` | Sync IPC contract / error envelope | #3534 | macOS arm64 e2e |  |  |
| `inv06#80` | Sync worker (crypto off-thread) | #3534 | macOS arm64 e2e |  |  |
| `inv06#81` | Sync error categories | #3534 | macOS arm64 e2e |  |  |
| `inv06#83` | Sync telemetry / activity | #3534 | macOS arm64 e2e |  |  |
| `inv01#58` | Note-body sync obligations that sit on the doc owner (slice 06 edges) | #3534 | macOS arm64 e2e |  |  |
| `inv08#58` | Vault packs (fresh-device bootstrap, client half) | #3534 | macOS arm64 e2e |  |  |
| `inv12#19` | Sync engine | #3534 | macOS arm64 e2e |  |  |
| `inv12#61` | BackgroundExec + LifecycleObserver | #3534 | macOS arm64 e2e |  |  |
| `inv13#A1-body-crdt-same-note-merge` | body-crdt-same-note-merge | #3534 | macOS arm64 e2e |  |  |
| `inv13#A1-body-crdt-single-writer-edit` | body-crdt-single-writer-edit | #3534 | macOS arm64 e2e |  |  |
| `inv13#A1-body-crdt-coverage-variants` | body-crdt-coverage-variants | #3534 | macOS arm64 e2e |  |  |
| `inv13#A1-body-crdt-create-propagation` | body-crdt-create-propagation | #3534 | macOS arm64 e2e |  |  |
| `inv13#A1-body-crdt-debt-restart` | body-crdt-debt-restart | #3534 | macOS arm64 e2e |  |  |
| `inv13#A1-body-crdt-different-note-edit` | body-crdt-different-note-edit | #3534 | macOS arm64 e2e |  |  |
| `inv13#A1-body-crdt-feed-delivery` | body-crdt-feed-delivery | #3534 | macOS arm64 e2e |  |  |
| `inv13#A1-body-crdt-outbox-restart` | body-crdt-outbox-restart | #3534 | macOS arm64 e2e |  |  |
| `inv06#39` | Attachment upload | #3535 | macOS arm64 e2e |  |  |
| `inv06#40` | Attachment download | #3535 | macOS arm64 e2e |  |  |
| `inv06#41` | Attachment redrivers + backfill | #3535 | macOS arm64 e2e |  |  |
| `inv06#42` | Chunk holds | #3535 | macOS arm64 e2e |  |  |
| `inv06#43` | Deleted-asset release | #3535 | macOS arm64 e2e |  |  |
| `inv06#49` | Initial sync progress / upload / download progress UI | #3535 | macOS arm64 e2e |  |  |
| `inv06#76` | Storage usage | #3535, #3537 | macOS arm64 e2e |  |  |
| `inv12#15` | Attachments | #3535 | macOS arm64 e2e |  |  |
| `inv12#49` | attachment | #3535 | macOS arm64 e2e |  |  |
| `inv06#50` | Vault <-> account binding | #3536 | macOS arm64 e2e |  |  |
| `inv06#51` | Vault adoption / account vault list / server vault ops | #3536 | macOS arm64 e2e |  |  |
| `inv06#52` | Sign-in: email OTP | #3536 | macOS arm64 e2e |  |  |
| `inv06#53` | Clipboard OTP autofill | #3536 | macOS arm64 e2e |  |  |
| `inv06#54` | Google OAuth (loopback) | #3536 | macOS arm64 e2e |  |  |
| `inv06#55` | Session tokens + refresh | #3536 | macOS arm64 e2e |  |  |
| `inv06#56` | Session-expired / revoked UX | #3536 | macOS arm64 e2e |  |  |
| `inv06#60` | Key hierarchy + local vault verifier | #3536 | macOS arm64 e2e |  |  |
| `inv06#61` | Item crypto IPC | #3536 | macOS arm64 e2e |  |  |
| `inv06#62` | Recovery phrase: generate/display/confirm | #3536 | macOS arm64 e2e |  |  |
| `inv06#63` | Recovery phrase restore / vault recovery | #3536 | macOS arm64 e2e |  |  |
| `inv06#64` | Key rotation | #3536 | macOS arm64 e2e |  |  |
| `inv06#65` | Device registration | #3536 | macOS arm64 e2e |  |  |
| `inv06#66` | Known-device sign-in | #3536 | macOS arm64 e2e |  |  |
| `inv06#67` | Device list / rename / revoke | #3536 | macOS arm64 e2e |  |  |
| `inv06#68` | Device key mismatch / repair / emergency wipe | #3536 | macOS arm64 e2e |  |  |
| `inv06#69` | Device linking: approver (existing device) | #3536 | macOS arm64 e2e |  |  |
| `inv06#70` | Device linking: new device | #3536 | macOS arm64 e2e |  |  |
| `inv06#78` | Session teardown / sign-out | #3536 | macOS arm64 e2e |  |  |
| `inv08#56` | Account vault directory and multiple vaults | #3536 | macOS arm64 e2e |  |  |
| `inv08#57` | Download vault from sync (cloud-only vault) | #3536 | macOS arm64 e2e |  |  |
| `inv12#20` | Auth | #3536 | macOS arm64 e2e |  |  |
| `inv12#21` | Account | #3536 | macOS arm64 e2e |  |  |
| `inv12#22` | Device linking | #3536 | macOS arm64 e2e |  |  |
| `inv12#24` | Crypto / keys | #3536 | macOS arm64 e2e |  |  |
| `inv12#25` | Recovery / rotation | #3536 | macOS arm64 e2e |  |  |
| `inv12#62` | CodeCapture | #3536 | macOS arm64 e2e |  |  |
| `inv06#71` | Web account | #3537 | macOS arm64 e2e |  |  |
| `inv06#72` | Billing: status / checkout / portal / change plan | #3537 | macOS arm64 e2e |  |  |
| `inv06#73` | Billing deep links + activation | #3537 | macOS arm64 e2e |  |  |
| `inv06#73` | Billing deep links + activation | #3537 | Windows 11 ARM64 e2e |  |  |
| `inv06#73` | Billing deep links + activation | #3537 | Ubuntu 24.04 e2e |  |  |
| `inv06#73` | Billing deep links + activation | #3537 | macOS arm64 candidate |  |  |
| `inv06#73` | Billing deep links + activation | #3537 | Windows 11 ARM64 candidate |  |  |
| `inv06#73` | Billing deep links + activation | #3537 | Ubuntu 24.04 candidate |  |  |
| `inv06#74` | Entitlement cache + offline | #3537 | macOS arm64 e2e |  |  |
| `inv06#75` | Plan gating surfaces | #3537 | macOS arm64 e2e |  |  |
| `inv12#23` | Billing / plans | #3537 | macOS arm64 e2e |  |  |
| `inv03#1` | Task create (all fields) | #3538 | macOS arm64 e2e |  |  |
| `inv03#2` | Task update / edit | #3538 | macOS arm64 e2e |  |  |
| `inv03#3` | Task fields semantics (priority, dates, duration, start) | #3538 | macOS arm64 e2e |  |  |
| `inv03#4` | Custom task fields (`fields` map) | #3538 | macOS arm64 e2e |  |  |
| `inv03#5` | Complete / reopen | #3538 | macOS arm64 e2e |  |  |
| `inv03#6` | Recurrence rules engine | #3538 | macOS arm64 e2e |  |  |
| `inv03#7` | Quick-add grammar and natural dates | #3538 | macOS arm64 e2e |  |  |
| `inv03#8` | Capture bar chips and options menu | #3538 | macOS arm64 e2e |  |  |
| `inv03#9` | List view (flat/grouped) | #3538 | macOS arm64 e2e |  |  |
| `inv03#10` | Kanban view | #3538 | macOS arm64 e2e |  |  |
| `inv03#11` | Drag-and-drop reorder and re-parent | #3538 | macOS arm64 e2e |  |  |
| `inv03#12` | Subtasks (any depth) | #3538 | macOS arm64 e2e |  |  |
| `inv03#13` | Task context menu and keyboard actions | #3538 | macOS arm64 e2e |  |  |
| `inv03#14` | Delete task | #3538 | macOS arm64 e2e |  |  |
| `inv03#15` | Archive / unarchive task | #3538 | macOS arm64 e2e |  |  |
| `inv03#16` | Duplicate task | #3538 | macOS arm64 e2e |  |  |
| `inv03#17` | Bulk actions on tasks | #3538 | macOS arm64 e2e |  |  |
| `inv03#18` | Undo (10 s global, 5 s toast) | #3538 | macOS arm64 e2e |  |  |
| `inv03#19` | Filters | #3538 | macOS arm64 e2e |  |  |
| `inv03#20` | Sorting and grouping | #3538 | macOS arm64 e2e |  |  |
| `inv03#21` | Scope dropdown (All / Today / Tomorrow / Next 7 / Archived) and tab counts | #3538 | macOS arm64 e2e |  |  |
| `inv03#22` | Saved filters | #3538 | macOS arm64 e2e |  |  |
| `inv03#23` | Projects: CRUD, archive, reorder, inbox | #3538 | macOS arm64 e2e |  |  |
| `inv03#24` | Project statuses | #3538 | macOS arm64 e2e |  |  |
| `inv03#25` | Project hub | #3538 | macOS arm64 e2e |  |  |
| `inv03#26` | Note `project` property <-> project_links | #3538 | macOS arm64 e2e |  |  |
| `inv03#27` | Task activity log | #3538 | macOS arm64 e2e |  |  |
| `inv03#28` | Task reminders | #3538 | macOS arm64 e2e |  |  |
| `inv03#29` | Reminder scheduling and fire loop | #3538 | macOS arm64 e2e |  |  |
| `inv03#30` | Snooze picker | #3538 | macOS arm64 e2e |  |  |
| `inv03#31` | Task <-> note links (Related) | #3538 | macOS arm64 e2e |  |  |
| `inv03#32` | Inline task blocks in notes | #3538 | macOS arm64 e2e |  |  |
| `inv03#33` | Inline task two-way sync (checkbox is truth) | #3538 | macOS arm64 e2e |  |  |
| `inv03#34` | Project resolution for note tasks | #3538 | macOS arm64 e2e |  |  |
| `inv03#35` | Header status follows tasks | #3538 | macOS arm64 e2e |  |  |
| `inv03#36` | Task settings | #3538 | macOS arm64 e2e |  |  |
| `inv03#37` | Tags on tasks | #3538 | macOS arm64 e2e |  |  |
| `inv03#38` | Task detail drawer | #3538 | macOS arm64 e2e |  |  |
| `inv03#42` | Task sync item handler | #3538 | macOS arm64 e2e |  |  |
| `inv03#43` | Project item sync (statuses and links embedded) | #3538 | macOS arm64 e2e |  |  |
| `inv03#44` | Empty states, celebration, progress UI | #3538 | macOS arm64 e2e |  |  |
| `inv03#45` | Task telemetry | #3538 | macOS arm64 e2e |  |  |
| `inv03#46` | Task list/pagination query | #3538 | macOS arm64 e2e |  |  |
| `inv03#47` | Task stats | #3538 | macOS arm64 e2e |  |  |
| `inv02#45` | Saved filters (task filter chips in sidebar/home) | #3538 | macOS arm64 e2e |  |  |
| `inv09#51` | Desktop notifications: reminders | #3538 | macOS arm64 e2e |  |  |
| `inv09#51` | Desktop notifications: reminders | #3538 | Windows 11 ARM64 e2e |  |  |
| `inv09#51` | Desktop notifications: reminders | #3538 | Ubuntu 24.04 e2e |  |  |
| `inv09#51` | Desktop notifications: reminders | #3538 | macOS arm64 candidate |  |  |
| `inv09#51` | Desktop notifications: reminders | #3538 | Windows 11 ARM64 candidate |  |  |
| `inv09#51` | Desktop notifications: reminders | #3538 | Ubuntu 24.04 candidate |  |  |
| `inv11#53` | Minute-tick and shared timers touching data | #3538 | macOS arm64 e2e |  |  |
| `inv12#8` | Tasks | #3538 | macOS arm64 e2e |  |  |
| `inv12#9` | Projects | #3538 | macOS arm64 e2e |  |  |
| `inv12#10` | Saved filters | #3538 | macOS arm64 e2e |  |  |
| `inv12#26` | Notifications / reminders | #3538 | macOS arm64 e2e |  |  |
| `inv12#26` | Notifications / reminders | #3538 | Windows 11 ARM64 e2e |  |  |
| `inv12#26` | Notifications / reminders | #3538 | Ubuntu 24.04 e2e |  |  |
| `inv12#26` | Notifications / reminders | #3538 | macOS arm64 candidate |  |  |
| `inv12#26` | Notifications / reminders | #3538 | Windows 11 ARM64 candidate |  |  |
| `inv12#26` | Notifications / reminders | #3538 | Ubuntu 24.04 candidate |  |  |
| `inv12#36` | task | #3538 | macOS arm64 e2e |  |  |
| `inv12#37` | project | #3538 | macOS arm64 e2e |  |  |
| `inv12#38` | task_activity | #3538 | macOS arm64 e2e |  |  |
| `inv12#39` | reminder | #3538 | macOS arm64 e2e |  |  |
| `inv12#41` | filter | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-imported-task-affordances` | imported-task-affordances | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-inline-date-ghost` | inline-date-ghost | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-inline-subtasks` | inline-subtasks | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-note-task-drawer` | note-task-drawer | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-obsidian-tasks-import` | obsidian-tasks-import | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-project-hub` | project-hub | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-project-unassign` | project-unassign | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-saved-filters-events` | saved-filters-events | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-task-block-empty-title` | task-block-empty-title | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-task-convert-keeps-inline` | task-convert-keeps-inline | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-journal-reminder-edit` | journal-reminder-edit | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-journal-reminder-navigation` | journal-reminder-navigation | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-tasks` | tasks | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-tasks-kanban` | tasks-kanban | #3538 | macOS arm64 e2e |  |  |
| `inv13#A1-template-task-identity` | template-task-identity | #3538 | macOS arm64 e2e |  |  |
| `inv05#27` | Built-in (local OpenAI-compatible) backend | #3539 | macOS arm64 e2e |  |  |
| `inv05#28` | Capability probe + tool-call profile | #3539 | macOS arm64 e2e |  |  |
| `inv05#29` | Text-embedded tool calls and reasoning round-trip | #3539 | macOS arm64 e2e |  |  |
| `inv05#30` | Reasoning controls (local) | #3539 | macOS arm64 e2e |  |  |
| `inv05#31` | Tool images to vision models | #3539 | macOS arm64 e2e |  |  |
| `inv05#32` | Local provider settings, presets, keys, non-loopback gate | #3539 | macOS arm64 e2e |  |  |
| `inv05#49` | Smoke script | #3539 | macOS arm64 e2e |  |  |
| `inv05#50` | Inline AI chat server | #3539 | macOS arm64 e2e |  |  |
| `inv05#51` | Inline AI settings + providers | #3539 | macOS arm64 e2e |  |  |
| `inv05#52` | Inline AI menu + slash commands | #3539 | macOS arm64 e2e |  |  |
| `inv05#53` | Writing-assist alternatives | #3539 | macOS arm64 e2e |  |  |
| `inv05#54` | Field fill ("Agent fill") | #3539 | macOS arm64 e2e |  |  |
| `inv10#27` | AI settings | #3539 | macOS arm64 e2e |  |  |
| `inv05#55` | Embedding model (text) | #3540 | macOS arm64 e2e |  |  |
| `inv05#56` | Embedding worker lifecycle | #3540 | macOS arm64 e2e |  |  |
| `inv05#57` | Input shaping, windows and versions | #3540 | macOS arm64 e2e |  |  |
| `inv05#58` | Vector storage | #3540 | macOS arm64 e2e |  |  |
| `inv05#59` | Embedding projector (index-time) | #3540 | macOS arm64 e2e |  |  |
| `inv05#60` | Image + PDF page embeddings | #3540, #3542 | macOS arm64 e2e |  |  |
| `inv05#61` | Audio / voice-memo embeddings | #3540, #3541 | macOS arm64 e2e |  |  |
| `inv05#62` | Model download / cache / failure UX | #3540 | macOS arm64 e2e |  |  |
| `inv05#63` | Semantic search leg + RRF merge | #3540 | macOS arm64 e2e |  |  |
| `inv05#64` | Similar notes / tag suggestions / canvas groups | #3540 | macOS arm64 e2e |  |  |
| `inv05#66` | Reindex and AI on/off semantics | #3540 | macOS arm64 e2e |  |  |
| `inv02#21` | Global search (Cmd+K) | #3540 | macOS arm64 e2e |  |  |
| `inv02#22` | Semantic search leg and hybrid merge | #3540 | macOS arm64 e2e |  |  |
| `inv02#23` | Search index health and rebuild | #3540 | macOS arm64 e2e |  |  |
| `inv02#39` | Similarity (similar notes, tag suggestions, clusters) | #3540 | macOS arm64 e2e |  |  |
| `inv11#11` | FTS5 search tables | #3540 | macOS arm64 e2e |  |  |
| `inv11#12` | Vector tables | #3540 | macOS arm64 e2e |  |  |
| `inv12#16` | Search / FTS | #3540 | macOS arm64 e2e |  |  |
| `inv04#12` | Voice recording (renderer) | #3541 | macOS arm64 e2e |  |  |
| `inv04#13` | Voice item storage | #3541 | macOS arm64 e2e |  |  |
| `inv04#14` | Voice playback + stored waveform | #3541 | macOS arm64 e2e |  |  |
| `inv04#15` | Local Whisper transcription | #3541 | macOS arm64 e2e |  |  |
| `inv04#16` | OpenAI Whisper transcription | #3541 | macOS arm64 e2e |  |  |
| `inv04#17` | Voice transcription settings, readiness, memo naming | #3541 | macOS arm64 e2e |  |  |
| `inv04#18` | Whisper model download + progress | #3541 | macOS arm64 e2e |  |  |
| `inv04#19` | Dictation (transcribe-only) | #3541 | macOS arm64 e2e |  |  |
| `inv05#16` | Voice dictation into prompt | #3541 | macOS arm64 e2e |  |  |
| `inv04#48` | Background file-text extraction (PDF, image, HTML in the vault) | #3542 | macOS arm64 e2e |  |  |
| `inv04#49` | OCR engine | #3542 | macOS arm64 e2e |  |  |
| `inv04#50` | OCR languages (bundled + download) | #3542 | macOS arm64 e2e |  |  |
| `inv04#51` | PDF host (page text + page render) | #3542 | macOS arm64 e2e |  |  |
| `inv04#52` | Image processing worker | #3542 | macOS arm64 e2e |  |  |
| `inv09#71` | Hidden PDF reading host (text and page rendering) | #3542 | macOS arm64 e2e |  |  |
| `inv06#44` | Thumbnails for synced attachments | #3542 | macOS arm64 e2e |  |  |
| `inv10#35` | OCR languages row | #3542 | macOS arm64 e2e |  |  |
| `inv04#6` | Readable-article extraction | #3543 | macOS arm64 e2e |  |  |
| `inv04#1` | Inbox page (list, filters, search, sort, segments) | #3544 | macOS arm64 e2e |  |  |
| `inv04#2` | Text capture | #3544 | macOS arm64 e2e |  |  |
| `inv04#3` | Link capture + dedupe | #3544 | macOS arm64 e2e |  |  |
| `inv04#4` | Social/tweet items | #3544 | macOS arm64 e2e |  |  |
| `inv04#5` | Link metadata enrichment job | #3544 | macOS arm64 e2e |  |  |
| `inv04#7` | Thumbnail / hero image download | #3544 | macOS arm64 e2e |  |  |
| `inv04#8` | Link preview in Quick Capture | #3544 | macOS arm64 e2e |  |  |
| `inv04#9` | Image / file capture (paste, picker, drop, quick capture) | #3544 | macOS arm64 e2e |  |  |
| `inv04#10` | Drag-drop into inbox | #3544 | macOS arm64 e2e |  |  |
| `inv04#11` | PDF and video capture | #3544 | macOS arm64 e2e |  |  |
| `inv04#20` | Retry transcription / metadata | #3544 | macOS arm64 e2e |  |  |
| `inv04#21` | Durable inbox job queue | #3544 | macOS arm64 e2e |  |  |
| `inv04#22` | Quick Capture window | #3544 | macOS arm64 e2e |  |  |
| `inv04#23` | Capture bar (shared field) | #3544 | macOS arm64 e2e |  |  |
| `inv04#24` | Extension capture server | #3544 | macOS arm64 e2e |  |  |
| `inv04#25` | Extension pairing + auth | #3544 | macOS arm64 e2e |  |  |
| `inv04#26` | Extension folder routing | #3544 | macOS arm64 e2e |  |  |
| `inv04#27` | Extension capture ingest | #3544 | macOS arm64 e2e |  |  |
| `inv04#28` | Extension tags + open-app | #3544 | macOS arm64 e2e |  |  |
| `inv04#29` | Filing suggestions (AI) | #3544 | macOS arm64 e2e |  |  |
| `inv04#30` | Suggestion feedback + stats | #3544 | macOS arm64 e2e |  |  |
| `inv04#31` | Filing UI components | #3544 | macOS arm64 e2e |  |  |
| `inv04#32` | File to folder (text, link, clip, social, voice-as-note) | #3544 | macOS arm64 e2e |  |  |
| `inv04#33` | File binary to folder | #3544 | macOS arm64 e2e |  |  |
| `inv04#34` | Link to existing notes / embed image | #3544 | macOS arm64 e2e |  |  |
| `inv04#35` | Convert to note | #3544 | macOS arm64 e2e |  |  |
| `inv04#36` | Convert to task | #3544 | macOS arm64 e2e |  |  |
| `inv04#37` | Convert to event | #3544 | macOS arm64 e2e |  |  |
| `inv04#38` | Convert to reminder | #3544 | macOS arm64 e2e |  |  |
| `inv04#39` | Filing history + undo | #3544 | macOS arm64 e2e |  |  |
| `inv04#40` | Triage actions (archive, restore, delete, rename, update, viewed) | #3544 | macOS arm64 e2e |  |  |
| `inv04#41` | Bulk actions | #3544 | macOS arm64 e2e |  |  |
| `inv04#42` | Snooze / unsnooze / resurface | #3544 | macOS arm64 e2e |  |  |
| `inv04#43` | Snoozed and reminders panel + wake notification | #3544 | macOS arm64 e2e |  |  |
| `inv04#43` | Snoozed and reminders panel + wake notification | #3544 | Windows 11 ARM64 e2e |  |  |
| `inv04#43` | Snoozed and reminders panel + wake notification | #3544 | Ubuntu 24.04 e2e |  |  |
| `inv04#43` | Snoozed and reminders panel + wake notification | #3544 | macOS arm64 candidate |  |  |
| `inv04#43` | Snoozed and reminders panel + wake notification | #3544 | Windows 11 ARM64 candidate |  |  |
| `inv04#43` | Snoozed and reminders panel + wake notification | #3544 | Ubuntu 24.04 candidate |  |  |
| `inv04#44` | Stale threshold, stale chip | #3544 | macOS arm64 e2e |  |  |
| `inv04#45` | Inbox health and insights | #3544 | macOS arm64 e2e |  |  |
| `inv04#46` | Daily review reminder | #3544 | macOS arm64 e2e |  |  |
| `inv04#47` | Inbox settings (image filing, review) | #3544 | macOS arm64 e2e |  |  |
| `inv04#53` | Attachment serving to renderer | #3544 | macOS arm64 e2e |  |  |
| `inv04#56` | Telemetry events | #3544 | macOS arm64 e2e |  |  |
| `inv04#58` | Voice/quick-capture/inbox i18n | #3544 | macOS arm64 e2e |  |  |
| `inv05#65` | Inbox filing / linked-note suggestions (AI linking) | #3544 | macOS arm64 e2e |  |  |
| `inv09#17` | Quick capture window | #3544 | macOS arm64 e2e |  |  |
| `inv09#18` | Quick capture IPC | #3544 | macOS arm64 e2e |  |  |
| `inv09#52` | Desktop notifications: inbox review nudge and test notification | #3544 | macOS arm64 e2e |  |  |
| `inv09#52` | Desktop notifications: inbox review nudge and test notification | #3544 | Windows 11 ARM64 e2e |  |  |
| `inv09#52` | Desktop notifications: inbox review nudge and test notification | #3544 | Ubuntu 24.04 e2e |  |  |
| `inv09#52` | Desktop notifications: inbox review nudge and test notification | #3544 | macOS arm64 candidate |  |  |
| `inv09#52` | Desktop notifications: inbox review nudge and test notification | #3544 | Windows 11 ARM64 candidate |  |  |
| `inv09#52` | Desktop notifications: inbox review nudge and test notification | #3544 | Ubuntu 24.04 candidate |  |  |
| `inv09#53` | Notifications: inbox snooze (renderer Web Notification) | #3544 | macOS arm64 e2e |  |  |
| `inv09#53` | Notifications: inbox snooze (renderer Web Notification) | #3544 | Windows 11 ARM64 e2e |  |  |
| `inv09#53` | Notifications: inbox snooze (renderer Web Notification) | #3544 | Ubuntu 24.04 e2e |  |  |
| `inv09#53` | Notifications: inbox snooze (renderer Web Notification) | #3544 | macOS arm64 candidate |  |  |
| `inv09#53` | Notifications: inbox snooze (renderer Web Notification) | #3544 | Windows 11 ARM64 candidate |  |  |
| `inv09#53` | Notifications: inbox snooze (renderer Web Notification) | #3544 | Ubuntu 24.04 candidate |  |  |
| `inv12#11` | Inbox | #3544 | macOS arm64 e2e |  |  |
| `inv12#42` | inbox | #3544 | macOS arm64 e2e |  |  |
| `inv05#1` | Lazy agent runtime start | #3545 | macOS arm64 e2e |  |  |
| `inv05#2` | Conversation list / create / load / delete-by-sync | #3545 | macOS arm64 e2e |  |  |
| `inv05#3` | Message persistence incl. streaming rows | #3545 | macOS arm64 e2e |  |  |
| `inv05#4` | At-rest encryption of transcript | #3545 | macOS arm64 e2e |  |  |
| `inv05#5` | Agent chat sync (paid only) | #3545 | macOS arm64 e2e |  |  |
| `inv05#6` | Conversation title generation | #3545 | macOS arm64 e2e |  |  |
| `inv05#7` | History compaction | #3545 | macOS arm64 e2e |  |  |
| `inv05#8` | Prompt assembly | #3545 | macOS arm64 e2e |  |  |
| `inv05#9` | Attachments / mentions | #3545 | macOS arm64 e2e |  |  |
| `inv05#10` | Turn lifecycle, queueing, stop | #3545 | macOS arm64 e2e |  |  |
| `inv05#11` | Event streaming to windows | #3545 | macOS arm64 e2e |  |  |
| `inv05#12` | Settings: access mode, approval mode, disclosure, trust list | #3545 | macOS arm64 e2e |  |  |
| `inv05#13` | Renderer-local model preference | #3545 | macOS arm64 e2e |  |  |
| `inv05#14` | Conversation pop-out tab, sidebar Day/Agent switch, header menu (Windows overflow menu) | #3545 | macOS arm64 e2e |  |  |
| `inv05#15` | Composer (prompt bar) | #3545 | macOS arm64 e2e |  |  |
| `inv05#17` | Message rendering | #3545 | macOS arm64 e2e |  |  |
| `inv05#18` | Source refs / citation extraction | #3545 | macOS arm64 e2e |  |  |
| `inv05#19` | Connected-tools tray (Google Calendar consent) | #3545 | macOS arm64 e2e |  |  |
| `inv05#20` | Agent memory folder + Clear memory | #3545 | macOS arm64 e2e |  |  |
| `inv05#21` | CLI discovery + version gate | #3545 | macOS arm64 e2e |  |  |
| `inv05#22` | Login-shell PATH augmentation | #3545 | macOS arm64 e2e |  |  |
| `inv05#23` | Claude Code backend | #3545 | macOS arm64 e2e |  |  |
| `inv05#24` | Codex backend | #3545 | macOS arm64 e2e |  |  |
| `inv05#25` | Antigravity (`agy`) backend | #3545 | macOS arm64 e2e |  |  |
| `inv05#26` | Escalating kill and reaping | #3545 | macOS arm64 e2e |  |  |
| `inv05#33` | Backend registry, `turnHasTools`, structured completion | #3545 | macOS arm64 e2e |  |  |
| `inv05#34` | MCP HTTP server | #3545 | macOS arm64 e2e |  |  |
| `inv05#35` | MCP session context headers | #3545 | macOS arm64 e2e |  |  |
| `inv05#36` | Single-use write capability | #3545 | macOS arm64 e2e |  |  |
| `inv05#37` | Read tools (22) | #3545 | macOS arm64 e2e |  |  |
| `inv05#38` | Write tools (52) | #3545 | macOS arm64 e2e |  |  |
| `inv05#39` | Desktop-API bridge (`vault_desktop_read/write/describe`) | #3545 | macOS arm64 e2e |  |  |
| `inv05#40` | Current-note + canvas write RPC | #3545 | macOS arm64 e2e |  |  |
| `inv05#41` | Reply cap + error shape | #3545 | macOS arm64 e2e |  |  |
| `inv05#42` | Approval gate (`decideToolGate`) | #3545 | macOS arm64 e2e |  |  |
| `inv05#43` | Approval UI + previews | #3545 | macOS arm64 e2e |  |  |
| `inv05#44` | In-page review of note/journal edits | #3545 | macOS arm64 e2e |  |  |
| `inv05#45` | External MCP client access | #3545 | macOS arm64 e2e |  |  |
| `inv05#46` | Memry help tools | #3545 | macOS arm64 e2e |  |  |
| `inv05#48` | Agent API reference generation | #3545 | macOS arm64 e2e |  |  |
| `inv01#62` | Agent body review | #3545 | macOS arm64 e2e |  |  |
| `inv03#41` | Agent / MCP / CLI task surface | #3545 | macOS arm64 e2e |  |  |
| `inv09#65` | Main -> renderer request/response RPC | #3545 | macOS arm64 e2e |  |  |
| `inv11#5` | Main to renderer request/response | #3545 | macOS arm64 e2e |  |  |
| `inv07#1` | Calendar page, 5 views (Day/Week/Month/Year/Timeline) | #3546 | macOS arm64 e2e |  |  |
| `inv07#2` | Range projection (what shows up) | #3546 | macOS arm64 e2e |  |  |
| `inv07#3` | Event CRUD (native events) | #3546 | macOS arm64 e2e |  |  |
| `inv07#4` | Event search | #3546 | macOS arm64 e2e |  |  |
| `inv07#5` | Quick create (click slot / drag range / month cell) | #3546 | macOS arm64 e2e |  |  |
| `inv07#6` | Event detail popover (native) | #3546 | macOS arm64 e2e |  |  |
| `inv07#7` | Linked notes for an event | #3546 | macOS arm64 e2e |  |  |
| `inv07#8` | Multi-day span bars | #3546 | macOS arm64 e2e |  |  |
| `inv07#9` | Drag/resize/move events and tasks | #3546 | macOS arm64 e2e |  |  |
| `inv07#10` | Timeline (Gantt) view | #3546 | macOS arm64 e2e |  |  |
| `inv07#11` | Chips: tasks, reminders, snoozes, notes | #3546 | macOS arm64 e2e |  |  |
| `inv07#12` | Notes on calendar | #3546 | macOS arm64 e2e |  |  |
| `inv07#13` | Calendar search/filter sidebar + picker | #3546 | macOS arm64 e2e |  |  |
| `inv07#14` | External event details (read-only popover) | #3546 | macOS arm64 e2e |  |  |
| `inv07#15` | Promote external event to vault | #3546 | macOS arm64 e2e |  |  |
| `inv07#16` | Provider registry + generic IPC | #3546 | macOS arm64 e2e |  |  |
| `inv07#17` | Legacy/alias channels | #3546 | macOS arm64 e2e |  |  |
| `inv07#18` | Google OAuth connect | #3546 | macOS arm64 e2e |  |  |
| `inv07#19` | Credential storage (all providers) | #3546 | macOS arm64 e2e |  |  |
| `inv07#20` | Google token refresh | #3546 | macOS arm64 e2e |  |  |
| `inv07#21` | Google REST client | #3546 | macOS arm64 e2e |  |  |
| `inv07#22` | Google multi-account + calendar discovery | #3546 | macOS arm64 e2e |  |  |
| `inv07#23` | Google sync schedule | #3546 | macOS arm64 e2e |  |  |
| `inv07#24` | Google push channels (webhooks via sync-server relay) | #3546 | macOS arm64 e2e |  |  |
| `inv07#25` | Google write (two-way) | #3546 | macOS arm64 e2e |  |  |
| `inv07#26` | Write routing (one writer per item) | #3546 | macOS arm64 e2e |  |  |
| `inv07#27` | "Push queue and retry" semantics | #3546 | macOS arm64 e2e |  |  |
| `inv07#28` | Writer version-floor check | #3546 | macOS arm64 e2e |  |  |
| `inv07#29` | Provider-auth transfer on device linking | #3546 | macOS arm64 e2e |  |  |
| `inv07#30` | ICS / webcal subscriptions | #3546 | macOS arm64 e2e |  |  |
| `inv07#31` | CalDAV connect & discovery | #3546 | macOS arm64 e2e |  |  |
| `inv07#32` | CalDAV transport/auth | #3546 | macOS arm64 e2e |  |  |
| `inv07#33` | CalDAV read/sync | #3546 | macOS arm64 e2e |  |  |
| `inv07#34` | CalDAV write | #3546 | macOS arm64 e2e |  |  |
| `inv07#35` | CalDAV account states / other devices | #3546 | macOS arm64 e2e |  |  |
| `inv07#36` | macOS Calendar "This Mac" (EventKit) | #3546 | macOS arm64 e2e |  |  |
| `inv07#36` | macOS Calendar "This Mac" (EventKit) | #3546 | macOS arm64 candidate |  |  |
| `inv07#37` | EventKit permission (TCC) flow | #3546 | macOS arm64 e2e |  |  |
| `inv07#37` | EventKit permission (TCC) flow | #3546 | macOS arm64 candidate |  |  |
| `inv07#38` | Agent read consent per provider | #3546 | macOS arm64 e2e |  |  |
| `inv07#39` | Calendar settings (non-provider) | #3546 | macOS arm64 e2e |  |  |
| `inv07#40` | Calendar settings sync (D3a) | #3546 | macOS arm64 e2e |  |  |
| `inv07#41` | Provider settings shape | #3546 | macOS arm64 e2e |  |  |
| `inv07#42` | Source states / sync health UI | #3546 | macOS arm64 e2e |  |  |
| `inv07#43` | Source selection semantics | #3546 | macOS arm64 e2e |  |  |
| `inv07#44` | Sync items for calendar | #3546 | macOS arm64 e2e |  |  |
| `inv07#45` | Cross-version foreign-provider safety | #3546 | macOS arm64 e2e |  |  |
| `inv07#46` | Calendar change events | #3546 | macOS arm64 e2e |  |  |
| `inv07#47` | Day panel / journal calendar parts | #3546 | macOS arm64 e2e |  |  |
| `inv07#48` | Home calendar widget, canvas event cards, project event rows | #3546 | macOS arm64 e2e |  |  |
| `inv07#51` | Telemetry | #3546 | macOS arm64 e2e |  |  |
| `inv07#52` | Docs pages | #3546 | macOS arm64 e2e |  |  |
| `inv03#40` | Task projection and calendar | #3546 | macOS arm64 e2e |  |  |
| `inv10#24` | Calendar settings | #3546 | macOS arm64 e2e |  |  |
| `inv12#12` | Calendar | #3546 | macOS arm64 e2e |  |  |
| `inv12#43` | calendar_source | #3546 | macOS arm64 e2e |  |  |
| `inv12#44` | calendar_event | #3546 | macOS arm64 e2e |  |  |
| `inv12#45` | calendar_external_event | #3546 | macOS arm64 e2e |  |  |
| `inv12#46` | calendar_binding | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar` | calendar | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-comprehensive` | calendar-comprehensive | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-google-two-way-sync` | calendar-google-two-way-sync | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-google-writeback` | calendar-google-writeback | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-inbox-snooze-click` | calendar-inbox-snooze-click | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-marquee` | calendar-marquee | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-overlap` | calendar-overlap | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-promote-external` | calendar-promote-external | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-push-channels` | calendar-push-channels | #3546 | macOS arm64 e2e |  |  |
| `inv13#A1-calendar-week-scroll` | calendar-week-scroll | #3546 | macOS arm64 e2e |  |  |
| `inv02#2` | Sort modes (collections, projects, bookmarks, canvases, tags) | #3547 | macOS arm64 e2e |  |  |
| `inv02#9` | Sidebar shell and sections | #3547 | macOS arm64 e2e |  |  |
| `inv02#10` | Sidebar bookmarks list | #3547 | macOS arm64 e2e |  |  |
| `inv02#11` | Canvases sidebar tree | #3547 | macOS arm64 e2e |  |  |
| `inv02#13` | Folder View (table) | #3547 | macOS arm64 e2e |  |  |
| `inv02#14` | Folder View: chart layout and gallery | #3547 | macOS arm64 e2e |  |  |
| `inv02#15` | List view (inbox/folder lists) | #3547 | macOS arm64 e2e |  |  |
| `inv02#16` | Tabs: bar, pinning, preview, reuse | #3547 | macOS arm64 e2e |  |  |
| `inv02#17` | Session persistence (tabs + split layout, per vault) | #3547 | macOS arm64 e2e |  |  |
| `inv02#18` | Back / forward history per pane | #3547 | macOS arm64 e2e |  |  |
| `inv02#19` | Split view | #3547 | macOS arm64 e2e |  |  |
| `inv02#20` | Recents (search reasons + recently opened) | #3547 | macOS arm64 e2e |  |  |
| `inv02#24` | Command palette (Cmd+P) | #3547 | macOS arm64 e2e |  |  |
| `inv02#25` | Command dispatch and menu bridge | #3547 | macOS arm64 e2e |  |  |
| `inv02#26` | Keyboard shortcuts (all in-app) | #3547 | macOS arm64 e2e |  |  |
| `inv02#27` | Hint mode (keyboard click overlay) | #3547 | macOS arm64 e2e |  |  |
| `inv02#28` | Home dashboard: boards | #3547 | macOS arm64 e2e |  |  |
| `inv02#29` | Home dashboard: grid and widgets | #3547 | macOS arm64 e2e |  |  |
| `inv02#30` | Day panel | #3547 | macOS arm64 e2e |  |  |
| `inv02#37` | Graph view (global) | #3547 | macOS arm64 e2e |  |  |
| `inv02#38` | Local graph panel | #3547 | macOS arm64 e2e |  |  |
| `inv02#44` | Bookmarks and reminders on notes (toggle) | #3547 | macOS arm64 e2e |  |  |
| `inv02#46` | Canvas: editor surface | #3547 | macOS arm64 e2e |  |  |
| `inv02#47` | Canvas: cards and links | #3547 | macOS arm64 e2e |  |  |
| `inv02#48` | Canvas: sections (frames) and categorize | #3547 | macOS arm64 e2e |  |  |
| `inv02#49` | Canvas: assets (images) externalization | #3547 | macOS arm64 e2e |  |  |
| `inv02#50` | Canvas: sync, conflict copies, size cap | #3547 | macOS arm64 e2e |  |  |
| `inv02#51` | Canvas: vault-open reconcile and adoption | #3547 | macOS arm64 e2e |  |  |
| `inv02#52` | Canvas: delete, duplicate, reveal, open external | #3547 | macOS arm64 e2e |  |  |
| `inv02#53` | Files tab (PDF/image/audio/video viewer host) | #3547 | macOS arm64 e2e |  |  |
| `inv02#54` | Empty states, icon picker, quick actions | #3547 | macOS arm64 e2e |  |  |
| `inv02#55` | Open in new tab / Open to the side / reveal | #3547 | macOS arm64 e2e |  |  |
| `inv02#56` | Copy link / deep link text | #3547 | macOS arm64 e2e |  |  |
| `inv03#48` | Today widget / Home tasks / Calendar task rows (consumers) | #3547 | macOS arm64 e2e |  |  |
| `inv11#37` | Canvas file reconcile | #3547 | macOS arm64 e2e |  |  |
| `inv12#13` | Canvas | #3547 | macOS arm64 e2e |  |  |
| `inv12#14` | Bookmarks | #3547 | macOS arm64 e2e |  |  |
| `inv12#47` | bookmark | #3547 | macOS arm64 e2e |  |  |
| `inv12#48` | canvas | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-app-rail-order` | app-rail-order | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-canvas-cards` | canvas-cards | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-canvas-editing` | canvas-editing | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-canvas-folder-rename` | canvas-folder-rename | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-canvas-linking` | canvas-linking | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-canvas-management` | canvas-management | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-canvas-project-file-cards` | canvas-project-file-cards | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-canvas-surface` | canvas-surface | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-folder-view` | folder-view | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-folder-view-middle-click` | folder-view-middle-click | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-graph-links` | graph-links | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-hint-mode` | hint-mode | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-home-calendar-widget-refresh` | home-calendar-widget-refresh | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-home-dashboard` | home-dashboard | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-home-journal-widget-refresh` | home-journal-widget-refresh | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-home-journal-widget-upcoming` | home-journal-widget-upcoming | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-home-widget-bookmarks` | home-widget-bookmarks | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-home-widget-recently-edited` | home-widget-recently-edited | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-keyboard-shortcuts` | keyboard-shortcuts | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-search-command-palette` | search-command-palette | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-session-context-settings-states` | session-context-settings-states | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-folder-rename` | sidebar-folder-rename | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-icon-picker-context-menu` | sidebar-icon-picker-context-menu | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-icon-picker-scroll` | sidebar-icon-picker-scroll | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-icon-picker-viewport` | sidebar-icon-picker-viewport | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-open-state` | sidebar-open-state | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-reveal-new-note` | sidebar-reveal-new-note | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-section-order` | sidebar-section-order | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-short-window` | sidebar-short-window | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-sidebar-window-controls` | sidebar-window-controls | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-switch-vault-shortcut` | switch-vault-shortcut | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-tab-reuse-on-page-click` | tab-reuse-on-page-click | #3547 | macOS arm64 e2e |  |  |
| `inv13#A1-tabs` | tabs | #3547 | macOS arm64 e2e |  |  |
| `inv09#20` | Global shortcut: sticky | #3548 | macOS arm64 e2e |  |  |
| `inv09#20` | Global shortcut: sticky | #3548 | Windows 11 ARM64 e2e |  |  |
| `inv09#20` | Global shortcut: sticky | #3548 | Ubuntu 24.04 e2e |  |  |
| `inv09#21` | Sticky window | #3548 | macOS arm64 e2e |  |  |
| `inv09#22` | Sticky edge tab window | #3548 | macOS arm64 e2e |  |  |
| `inv09#23` | Sticky drafts store | #3548 | macOS arm64 e2e |  |  |
| `inv09#24` | Sticky send and undo | #3548 | macOS arm64 e2e |  |  |
| `inv09#25` | Sticky IPC surface | #3548 | macOS arm64 e2e |  |  |
| `inv09#26` | Sticky renderer behaviours | #3548 | macOS arm64 e2e |  |  |
| `inv08#1` | Importer registry and catalog | #3549 | macOS arm64 e2e |  |  |
| `inv08#2` | Import run lifecycle: start, progress, cancel, summary | #3549 | macOS arm64 e2e |  |  |
| `inv08#3` | Import dialog UI | #3549 | macOS arm64 e2e |  |  |
| `inv08#4` | Checklist to task conversion on import | #3549 | macOS arm64 e2e |  |  |
| `inv08#5` | Shared importer helpers | #3549 | macOS arm64 e2e |  |  |
| `inv08#6` | Notion (HTML export zip) | #3549 | macOS arm64 e2e |  |  |
| `inv08#7` | Markdown (files or folder) | #3549 | macOS arm64 e2e |  |  |
| `inv08#8` | NotePlan (folder or Backups copy) | #3549 | macOS arm64 e2e |  |  |
| `inv08#9` | HTML (.html/.htm files) | #3549 | macOS arm64 e2e |  |  |
| `inv08#10` | Evernote (.enex) | #3549 | macOS arm64 e2e |  |  |
| `inv08#11` | Bear (.bear2bk/.zip) | #3549 | macOS arm64 e2e |  |  |
| `inv08#12` | Apple Notes (macOS) | #3549 | macOS arm64 e2e |  |  |
| `inv08#13` | Google Keep (Takeout .json/.zip) | #3549 | macOS arm64 e2e |  |  |
| `inv08#14` | Roam Research (graph .json) | #3549 | macOS arm64 e2e |  |  |
| `inv08#15` | Apple Journal (HTML export) | #3549 | macOS arm64 e2e |  |  |
| `inv08#16` | CSV (one note per row) | #3549 | macOS arm64 e2e |  |  |
| `inv08#17` | Raindrop (bookmark CSV -> Inbox) | #3549 | macOS arm64 e2e |  |  |
| `inv08#18` | OneNote (Microsoft Graph, account importer) | #3549 | macOS arm64 e2e |  |  |
| `inv08#19` | Todoist (project CSV -> project + tasks) | #3549 | macOS arm64 e2e |  |  |
| `inv08#20` | TickTick (backup CSV -> projects + tasks + reminders) | #3549 | macOS arm64 e2e |  |  |
| `inv08#22` | Sidebar file drop (copy files into vault) | #3549 | macOS arm64 e2e |  |  |
| `inv08#24` | Obsidian Tasks conversion on first note open | #3549 | macOS arm64 e2e |  |  |
| `inv08#25` | Detect import sources | #3549 | macOS arm64 e2e |  |  |
| `inv08#26` | Detect agents | #3549 | macOS arm64 e2e |  |  |
| `inv08#27` | `onboarding:is-memry-vault` | #3549 | macOS arm64 e2e |  |  |
| `inv03#39` | Import mapping (task model only) | #3549 | macOS arm64 e2e |  |  |
| `inv11#40` | Sandbox vault | #3549 | macOS arm64 e2e |  |  |
| `inv11#50` | CLI sandbox generator | #3549 | macOS arm64 e2e |  |  |
| `inv08#59` | Sandbox (demo) vault | #3549 | macOS arm64 e2e |  |  |
| `inv08#63` | First-run gate | #3549 | macOS arm64 e2e |  |  |
| `inv08#64` | New-user wizard | #3549 | macOS arm64 e2e |  |  |
| `inv08#65` | Wizard apply (new user) | #3549 | macOS arm64 e2e |  |  |
| `inv08#66` | Returning-user path | #3549 | macOS arm64 e2e |  |  |
| `inv08#67` | Vault picker (non-first-run) | #3549 | macOS arm64 e2e |  |  |
| `inv08#68` | First-run tour and old onboarding record | #3549 | macOS arm64 e2e |  |  |
| `inv08#69` | GitHub star prompt | #3549 | macOS arm64 e2e |  |  |
| `inv08#70` | Docs and FAQ content | #3549 | macOS arm64 e2e |  |  |
| `inv08#21` | Readwise as an importer (first import) | #3550 | macOS arm64 e2e |  |  |
| `inv08#28` | Connect, disconnect, token storage | #3550 | macOS arm64 e2e |  |  |
| `inv08#29` | Readwise HTTP client | #3550 | macOS arm64 e2e |  |  |
| `inv08#30` | First-import preview | #3550 | macOS arm64 e2e |  |  |
| `inv08#31` | Run engine: full read, incremental, cursors, retry list | #3550 | macOS arm64 e2e |  |  |
| `inv08#32` | Book note writer and section markers | #3550 | macOS arm64 e2e |  |  |
| `inv08#33` | Readwise images | #3550 | macOS arm64 e2e |  |  |
| `inv08#34` | Reader documents | #3550 | macOS arm64 e2e |  |  |
| `inv08#35` | Journal highlights section | #3550 | macOS arm64 e2e |  |  |
| `inv08#36` | Scheduler and cadence | #3550 | macOS arm64 e2e |  |  |
| `inv08#37` | Status, banner, row, error toast | #3550 | macOS arm64 e2e |  |  |
| `inv08#38` | Pull authority, claim, takeover | #3550 | macOS arm64 e2e |  |  |
| `inv08#39` | Book commands and Deleted books | #3550 | macOS arm64 e2e |  |  |
| `inv08#40` | Location, options and folder follow | #3550 | macOS arm64 e2e |  |  |
| `inv08#41` | Readwise telemetry | #3550 | macOS arm64 e2e |  |  |
| `inv08#42` | Readwise on iOS | #3550 | macOS arm64 e2e |  |  |
| `inv13#A1-readwise-takeover` | readwise-takeover | #3550 | macOS arm64 e2e |  |  |
| `inv08#43` | HTML export | #3551 | macOS arm64 e2e |  |  |
| `inv08#44` | PDF export | #3551 | macOS arm64 e2e |  |  |
| `inv08#45` | Export dialog, bulk and entry points | #3551 | macOS arm64 e2e |  |  |
| `inv08#46` | Headless export paths | #3551, #3552 | macOS arm64 e2e |  |  |
| `inv01#64` | Export and print of a note body | #3551 | macOS arm64 e2e |  |  |
| `inv09#72` | Export-to-PDF hidden window | #3551 | macOS arm64 e2e |  |  |
| `inv13#A1-note-export-images` | note-export-images | #3551 | macOS arm64 e2e |  |  |
| `inv11#43` | `memrynote` shim install | #3552 | macOS arm64 e2e |  |  |
| `inv11#44` | Headless CLI host | #3552 | macOS arm64 e2e |  |  |
| `inv11#45` | CLI parser/dispatcher | #3552 | macOS arm64 e2e |  |  |
| `inv11#46` | CLI app-core (service layer) | #3552 | macOS arm64 e2e |  |  |
| `inv11#47` | CLI DB open + init lock + migrations | #3552 | macOS arm64 e2e |  |  |
| `inv11#48` | CLI to desktop handoff | #3552 | macOS arm64 e2e |  |  |
| `inv11#49` | `migrate-installer` | #3552 | macOS arm64 e2e |  |  |
| `inv11#52` | Terminal command settings UI IPC | #3552 | macOS arm64 e2e |  |  |
| `inv06#84` | CLI sync (`memrynote sync history`) and memry-cli | #3552 | macOS arm64 e2e |  |  |
| `inv09#62` | Headless CLI mode of the same binary | #3552 | macOS arm64 e2e |  |  |
| `inv04#57` | CLI inbox surface (edge) | #3552 | macOS arm64 e2e |  |  |
| `inv07#50` | CLI / agent tools over calendar | #3552 | macOS arm64 e2e |  |  |
| `inv10#28` | Command-line install | #3552 | macOS arm64 e2e |  |  |
| `inv04#55` | Inbox sync (consumer side) | #3553 | macOS arm64 e2e |  |  |
| `inv06#17` | Initial seed | #3553 | macOS arm64 e2e |  |  |
| `inv05#47` | Secret storage for AI keys | #3554 | macOS arm64 e2e |  |  |
| `inv09#43` | Renderer origin change and localStorage migration | #3554 | macOS arm64 e2e |  |  |
| `inv11#20` | CRDT LevelDB store + preflight | #3554 | macOS arm64 e2e |  |  |
| `inv09#27` | Pre-boot "Installing update" splash window | #3555 | macOS arm64 e2e |  |  |
| `inv09#55` | Updater state machine | #3555 | macOS arm64 e2e |  |  |
| `inv09#57` | NSIS -> Velopack installer hand-off (Windows) | #3555 | macOS arm64 e2e |  |  |
| `inv09#59` | Install-failure detection and escalation | #3555 | macOS arm64 e2e |  |  |
| `inv09#60` | Update UI in the renderer | #3555 | macOS arm64 e2e |  |  |
| `inv10#34` | Updater preferences | #3555 | macOS arm64 e2e |  |  |
| `inv13#A2-github-workflows-publish-release-yml-820-l` | .github/workflows/publish-release.yml (820 l.) | #3556 | macOS arm64 e2e |  |  |
| `inv13#A2-github-workflows-velopack-smoke-yml-285-l` | .github/workflows/velopack-smoke.yml (285 l.) | #3556 | macOS arm64 e2e |  |  |
| `inv13#A2-github-workflows-release-drafter-yml-discord-release-yml-pub` | .github/workflows/release-drafter.yml, discord-release.yml, publish-homebrew-cask.yml | #3556 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-release-mjs-1085-l-release-utils-mjs-velopack-releas` | scripts/release.mjs (1085 l.), release-utils.mjs, velopack-release-utils.mjs, resolve-release-version.mjs, humanize-rele | #3556 | macOS arm64 e2e |  |  |
| `inv13#A2-apps-docs-src-contribute-testing-md-gotchas-md-releasing-md` | apps/docs/src/contribute/testing.md, gotchas.md, releasing.md | #3556, #3559 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-seed-vault-ts-seed-rich-vault-ts-seed-small-vault-ts` | scripts/seed-vault.ts, seed-rich-vault.ts, seed-small-vault.ts, seed-bench-vault.ts, seed-data/, seed-vault/, seed1k | #3557 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-measure-memory-ts-469-l-sqlite-memory-benchmark-ts-5` | scripts/measure-memory.ts (469 l.), sqlite-memory-benchmark.ts (509 l.), scripts/launch-bench.mjs (root, 5 runs against | #3557 | macOS arm64 e2e |  |  |
| `inv13#A2-marketing-tutorials-engine-app-pw-rec-record-mjs-marketing-s` | marketing/tutorials/engine/{app,pw,rec,record}.mjs, marketing/social/clips//scenes.mjs, drive.mjs (repo root) | #3557 | macOS arm64 e2e |  |  |
| `inv11#15` | Table-level data access packages | #3560 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-ensure-native-sh-334-l-check-native-js-warm-native-m` | scripts/ensure-native.sh (334 l.), check-native.js, warm-native.mjs, rebuild:node/electron(:force), postinstall, pretest | #3560 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-build-packaged-app-js-455-l-build-packaged-app-utils` | scripts/build-packaged-app.js (455 l.), build-packaged-app-utils.cjs, before-build-external-node-modules.cjs, prune-pack | #3560 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-check-packaged-runtime-deps-js-448-l-check-packaged-` | scripts/check-packaged-runtime-deps.js (448 l.), check-packaged-runtime-deps-utils.cjs, check-worker-bundles.mjs, check- | #3560 | macOS arm64 e2e |  |  |
| `inv13#A2-scripts-vitest-electron-cjs-config-vitest-config-ts-5-projec` | scripts/vitest-electron.cjs, config/vitest.config.ts (5 projects) | #3560 | macOS arm64 e2e |  |  |
| `inv13#A2-root-scripts-check-architecture-boundaries-js-check-contract` | root scripts/: check-architecture-boundaries.js, check-contract-boundaries.js, check-line-ceilings.mjs, check-lockfile.j | #3560 | macOS arm64 e2e |  |  |
| `inv13#A2-github-workflows-desktop-ci-yml-639-l` | .github/workflows/desktop-ci.yml (639 l.) | #3560 | macOS arm64 e2e |  |  |

## Release rows

| Id | Row | Owner | Platform | Result | Evidence |
| --- | --- | --- | --- | --- | --- |
| `rel:webview-rendering` | WebView rendering: WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux | #3561 | macOS arm64 e2e |  |  |
| `rel:webview-rendering` | WebView rendering: WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux | #3561 | Windows 11 ARM64 e2e |  |  |
| `rel:webview-rendering` | WebView rendering: WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux | #3561 | Ubuntu 24.04 e2e |  |  |
| `rel:file-text-worker` | File-text worker: OCR text of an image fixture and text of a PDF fixture | #3542 | macOS arm64 e2e |  |  |
| `rel:file-text-worker` | File-text worker: OCR text of an image fixture and text of a PDF fixture | #3542 | Windows 11 ARM64 e2e |  |  |
| `rel:file-text-worker` | File-text worker: OCR text of an image fixture and text of a PDF fixture | #3542 | Ubuntu 24.04 e2e |  |  |
| `rel:cli-shim` | CLI shim: install, `memrynote --json vault current`, uninstall | #3552 | macOS arm64 e2e |  |  |
| `rel:cli-shim` | CLI shim: install, `memrynote --json vault current`, uninstall | #3552 | Windows 11 ARM64 e2e |  |  |
| `rel:cli-shim` | CLI shim: install, `memrynote --json vault current`, uninstall | #3552 | Ubuntu 24.04 e2e |  |  |
| `rel:eventkit-prompt` | EventKit permission prompt on the first calendar access | #3546 | macOS arm64 e2e |  |  |
| `rel:eventkit-prompt` | EventKit permission prompt on the first calendar access | #3546 | macOS arm64 candidate |  |  |
| `rel:assert-payload` | `node scripts/release/assert-payload.mjs <payload-dir> <os>` passes on the candidate payload | #3556 | macOS arm64 candidate |  |  |
| `rel:assert-payload` | `node scripts/release/assert-payload.mjs <payload-dir> <os>` passes on the candidate payload | #3556 | Windows 11 ARM64 candidate |  |  |
| `rel:assert-payload` | `node scripts/release/assert-payload.mjs <payload-dir> <os>` passes on the candidate payload | #3556 | Ubuntu 24.04 candidate |  |  |
| `rel:telemetry-upgrade-vs-clean` | Telemetry rehearsal: sandboxed Electron upgrade and clean Tauri install produce distinguishable outcomes (`runtime`, `launch_kind`, `migration_mode`, `install_hash`) | #7981 | macOS arm64 e2e | pass | [c3446688dd live capture](https://github.com/memrynote/memry/blob/main/scripts/rehearsal/telemetry-8003.md#release-rows) |
| `rel:telemetry-save-recovery` | Telemetry rehearsal: failed note save followed by successful retry (`note_save_failed` + `note_save_recovered`) differs from an unresolved failure | #7981 | macOS arm64 e2e | pass | [c3446688dd live capture](https://github.com/memrynote/memry/blob/main/scripts/rehearsal/telemetry-8003.md#release-rows) |
| `rel:telemetry-opt-out-upgrade` | Telemetry rehearsal: opted-out Electron upgrade (and corrupt `telemetry.json`) sends zero telemetry or diagnostic log bytes | #7981 | macOS arm64 e2e | pass | [c3446688dd live capture](https://github.com/memrynote/memry/blob/main/scripts/rehearsal/telemetry-8003.md#release-rows) |
| `rel:telemetry-alert-rehearsal` | Telemetry rehearsal: exercise one failure and its pause-distribution alert via `scripts/analytics/release-decision.mjs` on a sandboxed upgrade | #7981 | macOS arm64 e2e | pass | [c3446688dd live capture](https://github.com/memrynote/memry/blob/main/scripts/rehearsal/telemetry-8003.md#release-rows) |
