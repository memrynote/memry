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
| `account-sync` | pending | JS-ready: the commands it needs exist |
| `agent-chat-codex-create-task` | pending | agent spec, blocked on J4 |
| `agent-chat-create-task` | pending | agent spec, blocked on J4 |
| `agent-chat-text-editing` | pending | agent spec, blocked on J4 |
| `agent-mcp-external-client` | pending | agent spec, blocked on J4 |
| `app-rail-order` | `specs/shell/app-rail-order.e2e.ts` | |
| `apply-template-note-menu` | `specs/notes/apply-template-note-menu.e2e.ts` | |
| `attachment-block-menu` | `specs/notes/attachment-block-menu.e2e.ts` | |
| `attachment-file-note-embed` | pending | sync spec (L93 sync area) |
| `attachment-file-note-startup` | pending | sync spec (L93 sync area) |
| `attachment-linked-path` | pending | sync spec (L93 sync area) |
| `attachment-on-demand-download` | pending | sync spec (L93 sync area) |
| `attachment-self-heal` | `specs/notes/attachment-self-heal.e2e.ts` | |
| `attachment-upload-redrive` | pending | sync spec (L93 sync area) |
| `auth-state-machine` | `specs/settings/auth-state-machine.e2e.ts` | |
| `body-crdt-coverage-variants` | pending | sync spec (L93 sync area) |
| `body-crdt-create-propagation` | `specs/two-device/body-crdt-create-propagation.e2e.ts` | |
| `body-crdt-debt-restart` | pending | sync spec (L93 sync area) |
| `body-crdt-different-note-edit` | `specs/two-device/body-crdt-different-note-edit.e2e.ts` | |
| `body-crdt-feed-delivery` | pending | sync spec (L93 sync area) |
| `body-crdt-outbox-restart` | `specs/two-device/body-crdt-outbox-restart.e2e.ts` | |
| `body-crdt-same-note-merge` | pending | sync spec (L93 sync area) |
| `body-crdt-single-writer-edit` | `specs/two-device/body-crdt-single-writer-edit.e2e.ts` | |
| `calendar` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `calendar-comprehensive` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `calendar-google-two-way-sync` | pending | needs e2e hook: e2e_seed_google_calendar_tokens, e2e_connect_google_calendar, e2e_sync_google_calendar_source, e2e_list_calendar_external_events, e2e_create/delete_google_calendar_event |
| `calendar-google-writeback` | pending | needs e2e hook: e2e_create_memry_event_for_writeback, e2e_push_memry_event_to_google, e2e_fetch_google_event |
| `calendar-inbox-snooze-click` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `calendar-marquee` | pending | JS-ready: the commands it needs exist |
| `calendar-overlap` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `calendar-promote-external` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `calendar-push-channels` | pending | needs e2e hook: e2e_google_push_channel_probe |
| `calendar-week-scroll` | pending | JS-ready: the commands it needs exist |
| `canvas-cards` | pending | JS-ready: the commands it needs exist |
| `canvas-editing` | pending | JS-ready: the commands it needs exist |
| `canvas-folder-rename` | pending | JS-ready: the commands it needs exist |
| `canvas-linking` | pending | JS-ready: the commands it needs exist |
| `canvas-management` | pending | JS-ready: the commands it needs exist |
| `canvas-project-file-cards` | pending | JS-ready: the commands it needs exist |
| `canvas-surface` | pending | JS-ready: the commands it needs exist |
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
| `home-calendar-widget-refresh` | pending | needs e2e hook: e2e_seed_calendar_projection |
| `home-dashboard` | `specs/home/home-dashboard.e2e.ts` | |
| `home-journal-widget-refresh` | `specs/home/home-journal-widget-refresh.e2e.ts` | |
| `home-journal-widget-upcoming` | `specs/home/home-journal-widget-upcoming.e2e.ts` | |
| `home-widget-bookmarks` | `specs/home/home-widget-bookmarks.e2e.ts` | |
| `home-widget-recently-edited` | `specs/home/home-widget-recently-edited.e2e.ts` | |
| `i18n` | pending | JS-ready: the commands it needs exist |
| `imported-task-affordances` | pending | needs e2e hook: e2e_delete_all_task_projects |
| `in-memory-session-edits-survive-store` | dropped | crdt-store-process: the in-memory session after a preflight crash |
| `inbox` | pending | JS-ready: the commands it needs exist |
| `inbox-bulk-actions` | pending | JS-ready: the commands it needs exist |
| `inbox-review-reminder` | pending | needs e2e hook: e2e_seed_inbox_item, e2e_set_inbox_review_settings, e2e_force_inbox_review_tick |
| `inline-date-ghost` | `specs/tasks/inline-date-ghost.e2e.ts` | |
| `inline-subtasks` | `specs/tasks/inline-subtasks.e2e.ts` | |
| `inline-tag-header` | `specs/notes/inline-tag-header.e2e.ts` | |
| `inline-tag-script-sync` | pending | sync spec (L93 sync area) |
| `insert-template-block-menu` | `specs/editor/insert-template-block-menu.e2e.ts` | |
| `insert-template-slash-menu` | `specs/editor/insert-template-slash-menu.e2e.ts` | |
| `integration` | pending | JS-ready: the commands it needs exist |
| `journal` | `specs/notes/journal.e2e.ts` | |
| `journal-reminder-edit` | `specs/shell/journal-reminder-edit.e2e.ts` | |
| `journal-reminder-navigation` | pending | JS-ready: the commands it needs exist |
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
| `note-sync-helpers` | pending | sync spec (L93 sync area) |
| `note-task-drawer` | `specs/tasks/note-task-drawer.e2e.ts` | |
| `notes` | `specs/notes/notes.e2e.ts` | |
| `obsidian-tasks-import` | pending | JS-ready: the commands it needs exist |
| `outside-edit-after-writeback` | pending | JS-ready: the commands it needs exist |
| `pdf-embed-resize` | `specs/notes/pdf-embed-resize.e2e.ts` | |
| `project-hub` | pending | JS-ready: the commands it needs exist |
| `project-unassign` | pending | JS-ready: the commands it needs exist |
| `property-space-input` | `specs/notes/property-space-input.e2e.ts` | |
| `property-status-options` | `specs/notes/property-status-options.e2e.ts` | |
| `quick-capture` | pending | JS-ready: the commands it needs exist |
| `readwise-takeover` | `specs/two-device/readwise-takeover.e2e.ts` | |
| `restored-tab-in-memory-keeps-note-body` | dropped | crdt-store-process: the in-memory session after a preflight crash |
| `save-note-as-template` | `specs/notes/save-note-as-template.e2e.ts` | |
| `saved-filters-events` | `specs/tasks/saved-filters-events.e2e.ts` | |
| `search-command-palette` | `specs/notes/search-command-palette.e2e.ts` | |
| `session-context-settings-states` | pending | JS-ready: the commands it needs exist |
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
| `sync-cursor-skip` | pending | sync spec (L93 sync area) |
| `sync-download-manager` | pending | sync spec (L93 sync area) |
| `sync-equal-clock-echo` | `specs/two-device/sync-equal-clock-echo.e2e.ts` | |
| `sync-field-merge-queue` | pending | sync spec (L93 sync area) |
| `sync-fresh-device-bootstrap` | `specs/two-device/sync-fresh-device-bootstrap.e2e.ts` | |
| `sync-inline-changes` | `specs/two-device/sync-inline-changes.e2e.ts` | |
| `sync-pack-bootstrap` | `specs/two-device/sync-pack-bootstrap.e2e.ts` | |
| `sync-seeding-push` | pending | sync spec (L93 sync area) |
| `sync-socket-items` | pending | #6125 open, blocked: no socket items on Tauri |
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
| `task-convert-keeps-inline` | pending | JS-ready: the commands it needs exist |
| `tasks` | `specs/tasks/tasks.e2e.ts` | |
| `tasks-kanban` | `specs/tasks/tasks-kanban.e2e.ts` | |
| `template-task-identity` | pending | JS-ready: the commands it needs exist |
| `templates` | `specs/notes/templates.e2e.ts` | |
| `templates-sync` | pending | sync spec (L93 sync area) |
| `text-alignment-persist` | `specs/editor/text-alignment-persist.e2e.ts` | |
| `toggle-blocks` | `specs/editor/toggle-blocks.e2e.ts` | |
| `toggle-writeback-byte-stability` | `specs/editor/toggle-writeback-byte-stability.e2e.ts` | |
| `update-notice-focus` | `specs/updater/update-notice-focus.e2e.ts` | |
| `vault` | `specs/vault/vault.e2e.ts` | |
| `vault-deletion` | pending | needs e2e hook: e2e_reset_vault_directory_throttle |
| `vault-markdown-fidelity` | `specs/vault/vault-markdown-fidelity.e2e.ts` | |
| `wiki-heading-links` | `specs/editor/wiki-heading-links.e2e.ts` | |
| `wiki-link-broken` | `specs/notes/wiki-link-broken.e2e.ts` | |
| `wiki-link-open-promotion` | `specs/editor/wiki-link-open-promotion.e2e.ts` | |
| `wiki-link-revisit` | `specs/notes/wiki-link-revisit.e2e.ts` | |
