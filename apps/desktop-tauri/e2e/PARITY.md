# Electron e2e parity

One row per Electron spec in `apps/desktop/tests/e2e`, named by its stem (the file name without
`.e2e.ts`). The Tauri spec column holds the port's path under `apps/desktop-tauri/e2e`, `pending`,
or `dropped`.

`node scripts/cutover/check-e2e-parity.mjs` checks this file against both suites, and
`--write` regenerates it: a port with the same stem fills in, a new Electron spec gets a
`pending` row, and a removed one loses its row. Edit the Tauri spec and Reason cells by hand
for a pending note, a port under another stem (its path plus what it covers), or a drop.
`--write` keeps those cells. Without a flag, a `pending` row whose port exists is reported
and passes, so a port PR need not edit this file. `--strict` (Step 43) also fails on every
`pending` row.

A `dropped` row names one of these reasons first:

- `electron-updater`: exercises electron-updater, which the Tauri updater replaces.
- `pdfjs-worker-chromium`: exercises the pdf.js worker under Electron's Chromium.
- `playwright-memry-attach`: exercises the playwright-memry attach to a running Electron app.
- `crdt-store-process`: exercises the Electron-only CRDT store process (`crdt-store-late-open`, `in-memory-session-edits-survive-store`, `restored-tab-in-memory-keeps-note-body`).

<!-- prettier-ignore -->
| Electron spec | Tauri spec | Reason |
| --- | --- | --- |
| `account-sync` | pending | revoke case skipped in the port (account-sync.e2e.ts:52): a revoked device reports idle, not device_revoked (OWNER-SYNC-REVOKE-STATUS) |
| `agent-chat-codex-create-task` | pending | agent spec, blocked on J4 |
| `agent-chat-create-task` | pending | agent spec, blocked on J4 |
| `agent-chat-text-editing` | pending | agent spec, blocked on J4 |
| `agent-mcp-external-client` | `specs/agent/agent-mcp-external-client.e2e.ts` | |
| `app-rail-order` | `specs/shell/app-rail-order.e2e.ts` | |
| `apply-template-note-menu` | `specs/notes/apply-template-note-menu.e2e.ts` | |
| `attachment-block-menu` | `specs/notes/attachment-block-menu.e2e.ts` | |
| `attachment-file-note-embed` | pending | its one case is skipped in the port (attachment-file-note-embed.e2e.ts:28): embedded file notes do not sync (OWNER-BINARY-FILE-NOTES) |
| `attachment-file-note-startup` | pending | its one case is skipped in the port (attachment-file-note-startup.e2e.ts:26): file notes indexed at startup do not sync (OWNER-BINARY-FILE-NOTES) |
| `attachment-linked-path` | pending | its one case is skipped in the port (attachment-linked-path.e2e.ts:33): linked-path attachments do not sync (OWNER-EMBEDDED-FILES-UPLOAD-ON-WRITE) |
| `attachment-on-demand-download` | pending | its one case is skipped in the port (attachment-on-demand-download.e2e.ts:66): on-demand binary note download does not index the file (OWNER-BINARY-FILE-NOTES) |
| `attachment-self-heal` | `specs/notes/attachment-self-heal.e2e.ts` | |
| `attachment-upload-redrive` | pending | API-body-write case skipped in the port (attachment-upload-redrive.e2e.ts:77): an API body write does not upload its embeds (OWNER-EMBEDDED-FILES-UPLOAD-ON-WRITE) |
| `auth-state-machine` | `specs/settings/auth-state-machine.e2e.ts` | |
| `body-crdt-coverage-variants` | pending | sync spec (L93 sync area) |
| `body-crdt-create-propagation` | `specs/two-device/body-crdt-create-propagation.e2e.ts` | |
| `body-crdt-debt-restart` | pending | sync spec (L93 sync area) |
| `body-crdt-different-note-edit` | pending | online-edit cases D2, D3, D4 skipped in the port (body-crdt-different-note-edit.e2e.ts:200, :224, :248): a synced note opens blank on the receiver and body edits wait for the 60 s tick (OWNER-MAC-SYNCED-NOTE-BLANK, #7106) |
| `body-crdt-feed-delivery` | pending | sync spec (L93 sync area) |
| `body-crdt-outbox-restart` | `specs/two-device/body-crdt-outbox-restart.e2e.ts` | |
| `body-crdt-same-note-merge` | pending | sync spec (L93 sync area) |
| `body-crdt-single-writer-edit` | pending | online-edit cases E5, E6 skipped in the port (body-crdt-single-writer-edit.e2e.ts:246, :273): a synced note opens blank on the receiver and body edits wait for the 60 s tick (OWNER-MAC-SYNCED-NOTE-BLANK, #7106) |
| `calendar` | `specs/calendar/calendar.e2e.ts` | |
| `calendar-comprehensive` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `calendar-google-two-way-sync` | pending | needs e2e hook: e2e_seed_google_calendar_tokens, e2e_connect_google_calendar, e2e_sync_google_calendar_source, e2e_list_calendar_external_events, e2e_create/delete_google_calendar_event |
| `calendar-google-writeback` | pending | needs e2e hook: e2e_create_memry_event_for_writeback, e2e_push_memry_event_to_google, e2e_fetch_google_event |
| `calendar-inbox-snooze-click` | `specs/calendar/calendar-inbox-snooze-click.e2e.ts` | |
| `calendar-marquee` | `specs/calendar/calendar-marquee.e2e.ts` | |
| `calendar-overlap` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `calendar-promote-external` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `calendar-push-channels` | pending | needs e2e hook: e2e_google_push_channel_probe |
| `calendar-week-scroll` | `specs/calendar/calendar-week-scroll.e2e.ts` | |
| `canvas-cards` | pending | Add card picker task case is `test.fixme` in the port (canvas-cards.e2e.ts:158): a task made in the session never reaches quick search |
| `canvas-editing` | `specs/canvas/canvas-editing.e2e.ts` | |
| `canvas-folder-rename` | `specs/canvas/canvas-folder-rename.e2e.ts` | |
| `canvas-linking` | `specs/canvas/canvas-linking.e2e.ts` | |
| `canvas-management` | `specs/canvas/canvas-management.e2e.ts` | |
| `canvas-project-file-cards` | pending | filed-image case skipped in the port (canvas-project-file-cards.e2e.ts:161): non-markdown vault files are not indexed (#4209) |
| `canvas-surface` | `specs/canvas/canvas-surface.e2e.ts` | |
| `crdt-preflight-crash` | `specs/editor/core-readonly-window.e2e.ts` | no CRDT preflight child on Tauri; a store that cannot be written opens read-only |
| `crdt-store-late-open` | dropped | crdt-store-process: a late store answer after the probe timeout (MEMRY_TEST_CRDT_PROBE_DELAY_MS) |
| `critic-markup-review` | `specs/editor/critic-markup-review.e2e.ts` | |
| `diagnostics-report` | `specs/settings/diagnostics-report.e2e.ts` | |
| `dual-device-isolation` | `specs/two-device/dual-device-isolation.e2e.ts` | |
| `editor-block-type-select` | `specs/editor/editor-block-type-select.e2e.ts` | |
| `editor-bullet-fold` | `specs/editor/editor-bullet-fold.e2e.ts` | |
| `editor-command-flows` | `specs/editor/editor-command-flows.e2e.ts` | |
| `editor-drag-handle-menu` | `specs/editor/editor-drag-handle-menu.e2e.ts` | |
| `editor-multi-block-indent` | `specs/editor/editor-multi-block-indent.e2e.ts` | |
| `editor-undo` | `specs/editor/editor-undo.e2e.ts` | |
| `file-attachments-viewer` | `specs/notes/file-attachments-viewer.e2e.ts` | |
| `folder-view` | `specs/notes/folder-view.e2e.ts` | |
| `folder-view-middle-click` | `specs/notes/folder-view-middle-click.e2e.ts` | |
| `foreign-markdown-roundtrip` | `specs/editor/foreign-markdown-roundtrip.e2e.ts` | |
| `graph-links` | `specs/graph/graph-links.e2e.ts` | |
| `hint-mode` | `specs/shell/hint-mode.e2e.ts` | |
| `home-calendar-widget-refresh` | `specs/home/home-calendar-widget-refresh.e2e.ts` | |
| `home-dashboard` | `specs/home/home-dashboard.e2e.ts` | |
| `home-journal-widget-refresh` | `specs/home/home-journal-widget-refresh.e2e.ts` | |
| `home-journal-widget-upcoming` | `specs/home/home-journal-widget-upcoming.e2e.ts` | |
| `home-widget-bookmarks` | `specs/home/home-widget-bookmarks.e2e.ts` | |
| `home-widget-recently-edited` | `specs/home/home-widget-recently-edited.e2e.ts` | |
| `i18n` | pending | main-process namespace case skipped in the port (i18n.e2e.ts:119): needs e2e hook: e2e_translate_in_main |
| `imported-task-affordances` | pending | failed-conversion case is `test.fixme` in the port (imported-task-affordances.e2e.ts:93): needs e2e hook: e2e_delete_all_task_projects |
| `in-memory-session-edits-survive-store` | dropped | crdt-store-process: the in-memory session after a preflight crash |
| `inbox` | `specs/inbox/inbox.e2e.ts` | |
| `inbox-bulk-actions` | `specs/inbox/inbox-bulk-actions.e2e.ts` | |
| `inbox-review-reminder` | pending | needs e2e hook: e2e_seed_inbox_item, e2e_set_inbox_review_settings, e2e_force_inbox_review_tick |
| `inline-date-ghost` | `specs/tasks/inline-date-ghost.e2e.ts` | |
| `inline-subtasks` | `specs/tasks/inline-subtasks.e2e.ts` | |
| `inline-tag-header` | `specs/notes/inline-tag-header.e2e.ts` | |
| `inline-tag-script-sync` | `specs/two-device/inline-tag-script-sync.e2e.ts` | WebDriver has no IME: the port commits each composed word with `insertText` where Electron ran `Input.imeSetComposition` |
| `insert-template-block-menu` | `specs/editor/insert-template-block-menu.e2e.ts` | |
| `insert-template-slash-menu` | `specs/editor/insert-template-slash-menu.e2e.ts` | |
| `integration` | `specs/inbox/integration.e2e.ts` | |
| `journal` | `specs/notes/journal.e2e.ts` | |
| `journal-reminder-edit` | `specs/shell/journal-reminder-edit.e2e.ts` | |
| `journal-reminder-navigation` | `specs/shell/journal-reminder-navigation.e2e.ts` | |
| `keyboard-shortcuts` | `specs/shell/keyboard-shortcuts.e2e.ts` | |
| `manual-sync-smoke` | `specs/two-device/manual-sync-smoke.e2e.ts` | |
| `marquee-selection` | `specs/editor/marquee-selection.e2e.ts` | |
| `marquee-selection-block-types` | `specs/editor/marquee-selection-block-types.e2e.ts` | |
| `marquee-selection-journal` | `specs/editor/marquee-selection-journal.e2e.ts` | |
| `marquee-table-cells` | `specs/editor/marquee-table-cells.e2e.ts` | |
| `mind-map` | `specs/editor/mind-map.e2e.ts` | |
| `minimize-to-tray` | `specs/shell/tray.e2e.ts` | tray.e2e.ts: close hides the window with the tray on, a link restores it |
| `network-control` | `specs/two-device/network-control.e2e.ts` | |
| `new-note-from-note` | `specs/notes/new-note-from-note.e2e.ts` | |
| `note-cover-image` | `specs/notes/note-cover-image.e2e.ts` | |
| `note-export-images` | `specs/notes/note-export-images.e2e.ts` | |
| `note-menu-actions` | `specs/notes/note-menu-actions.e2e.ts` | |
| `note-open-byte-stability` | `specs/editor/note-open-byte-stability.e2e.ts` | |
| `note-sync-helpers` | `specs/two-device/note-sync-helpers.e2e.ts` | |
| `note-task-drawer` | `specs/tasks/note-task-drawer.e2e.ts` | |
| `notes` | `specs/notes/notes.e2e.ts` | |
| `obsidian-tasks-import` | `specs/tasks/obsidian-tasks-import.e2e.ts` | |
| `outside-edit-after-writeback` | `specs/notes/outside-edit-after-writeback.e2e.ts` | |
| `pdf-embed-resize` | `specs/notes/pdf-embed-resize.e2e.ts` | |
| `project-hub` | `specs/projects/project-hub.e2e.ts` | |
| `project-unassign` | pending | file chips case skipped in the port (project-unassign.e2e.ts:142): notes_list has no row for an imported image file (#4209) |
| `property-space-input` | `specs/notes/property-space-input.e2e.ts` | |
| `property-status-options` | `specs/notes/property-status-options.e2e.ts` | |
| `quick-capture` | pending | fallback shortcut case skipped in the port (quick-capture.e2e.ts:133): e2e_global_shortcut_state does not report fallbackAttempted |
| `readwise-takeover` | `specs/two-device/readwise-takeover.e2e.ts` | |
| `restored-tab-in-memory-keeps-note-body` | dropped | crdt-store-process: the in-memory session after a preflight crash |
| `save-note-as-template` | `specs/notes/save-note-as-template.e2e.ts` | |
| `saved-filters-events` | `specs/tasks/saved-filters-events.e2e.ts` | |
| `search-command-palette` | `specs/notes/search-command-palette.e2e.ts` | |
| `session-context-settings-states` | `specs/shell/session-context-settings-states.e2e.ts` | |
| `settings-persistence` | `specs/settings/settings-persistence.e2e.ts` | |
| `shared-attachment-reference` | `specs/notes/shared-attachment-reference.e2e.ts` | |
| `shared-sync-bootstrap` | `specs/two-device/shared-sync-bootstrap.e2e.ts` | |
| `sidebar-folder-drag` | `specs/notes/sidebar-folder-drag.e2e.ts` | |
| `sidebar-folder-rename` | `specs/notes/sidebar-folder-rename.e2e.ts` | |
| `sidebar-icon-picker-context-menu` | `specs/notes/sidebar-icon-picker-context-menu.e2e.ts` | |
| `sidebar-icon-picker-scroll` | `specs/notes/sidebar-icon-picker-scroll.e2e.ts` | |
| `sidebar-icon-picker-viewport` | `specs/notes/sidebar-icon-picker-viewport.e2e.ts` | |
| `sidebar-open-state` | `specs/shell/sidebar-open-state.e2e.ts` | |
| `sidebar-reveal-new-note` | `specs/notes/sidebar-reveal-new-note.e2e.ts` | |
| `sidebar-section-order` | `specs/shell/sidebar-section-order.e2e.ts` | |
| `sidebar-short-window` | `specs/shell/sidebar-short-window.e2e.ts` | |
| `sidebar-window-controls` | `specs/shell/sidebar-window-controls.e2e.ts` | |
| `signout-crdt-handlers` | `specs/settings/signout-crdt-handlers.e2e.ts` | |
| `slash-menu` | `specs/editor/slash-menu.e2e.ts` | |
| `startup-recovery` | `specs/shell/startup-recovery.e2e.ts` | |
| `switch-vault-shortcut` | `specs/shell/switch-vault-shortcut.e2e.ts` | |
| `sync-adoption-store-restart` | `specs/two-device/sync-adoption-store-restart.e2e.ts` | |
| `sync-cursor-skip` | `specs/two-device/sync-cursor-skip.e2e.ts` | |
| `sync-download-manager` | `specs/two-device/sync-download-manager.e2e.ts` | |
| `sync-equal-clock-echo` | `specs/two-device/sync-equal-clock-echo.e2e.ts` | |
| `sync-field-merge-queue` | pending | both cases skipped in the port (sync-field-merge-queue.e2e.ts:137, :257): offline pending count (OWNER-OFFLINE-PENDING-COUNT) |
| `sync-fresh-device-bootstrap` | `specs/two-device/sync-fresh-device-bootstrap.e2e.ts` | |
| `sync-inline-changes` | `specs/two-device/sync-inline-changes.e2e.ts` | |
| `sync-pack-bootstrap` | `specs/two-device/sync-pack-bootstrap.e2e.ts` | |
| `sync-seeding-push` | `specs/two-device/sync-seeding-push.e2e.ts` | |
| `sync-socket-items` | `specs/two-device/sync-socket-items.e2e.ts` | |
| `sync-wake-coalesce` | `specs/two-device/sync-wake-coalesce.e2e.ts` | |
| `tab-reuse-on-page-click` | `specs/shell/tab-reuse-on-page-click.e2e.ts` | |
| `table-border-handles` | `specs/editor/table-border-handles.e2e.ts` | |
| `table-cell-checkbox` | `specs/editor/table-cell-checkbox.e2e.ts` | |
| `table-cell-colors` | `specs/editor/table-cell-colors.e2e.ts` | |
| `table-cell-image` | `specs/editor/table-cell-image.e2e.ts` | |
| `table-cell-paste` | `specs/editor/table-cell-paste.e2e.ts` | |
| `table-cell-wiki-link` | `specs/editor/table-cell-wiki-link.e2e.ts` | |
| `table-column-widths-persist` | `specs/editor/table-column-widths-persist.e2e.ts` | |
| `tabs` | `specs/shell/tabs.e2e.ts` | |
| `tag-categories` | `specs/notes/tag-categories.e2e.ts` | |
| `tag-creation-entry-point` | `specs/notes/tag-creation-entry-point.e2e.ts` | |
| `tag-custom-color` | `specs/notes/tag-custom-color.e2e.ts` | |
| `tag-filter-suggestions` | `specs/notes/tag-filter-suggestions.e2e.ts` | |
| `tag-icon-picker` | `specs/notes/tag-icon-picker.e2e.ts` | |
| `tag-multi-select` | `specs/notes/tag-multi-select.e2e.ts` | |
| `tags-rename-delete` | `specs/notes/tags-rename-delete.e2e.ts` | |
| `tags-with-fields` | `specs/notes/tags-with-fields.e2e.ts` | |
| `task-block-empty-title` | `specs/tasks/task-block-empty-title.e2e.ts` | |
| `task-convert-keeps-inline` | `specs/tasks/task-convert-keeps-inline.e2e.ts` | |
| `tasks` | `specs/tasks/tasks.e2e.ts` | |
| `tasks-kanban` | `specs/tasks/tasks-kanban.e2e.ts` | |
| `template-task-identity` | `specs/tasks/template-task-identity.e2e.ts` | |
| `templates` | `specs/notes/templates.e2e.ts` | |
| `templates-sync` | `specs/two-device/templates-sync.e2e.ts` | |
| `text-alignment-persist` | `specs/editor/text-alignment-persist.e2e.ts` | |
| `toggle-blocks` | `specs/editor/toggle-blocks.e2e.ts` | |
| `toggle-writeback-byte-stability` | `specs/editor/toggle-writeback-byte-stability.e2e.ts` | |
| `update-notice-focus` | `specs/updater/update-notice-focus.e2e.ts` | |
| `vault` | `specs/vault/vault.e2e.ts` | |
| `vault-deletion` | `specs/sync/vault-deletion.e2e.ts` | |
| `vault-markdown-fidelity` | `specs/vault/vault-markdown-fidelity.e2e.ts` | |
| `wiki-heading-links` | `specs/editor/wiki-heading-links.e2e.ts` | |
| `wiki-link-broken` | `specs/notes/wiki-link-broken.e2e.ts` | |
| `wiki-link-open-promotion` | `specs/editor/wiki-link-open-promotion.e2e.ts` | |
| `wiki-link-revisit` | `specs/notes/wiki-link-revisit.e2e.ts` | |
