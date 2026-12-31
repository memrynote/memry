# Android note metadata (#4575)

API 37 used an isolated local vault. API 31 used the staging test account and a separate Tauri desktop installation. The captures show synthetic records only. The notes list and desktop window are cropped to exclude unrelated records.

## Return inside the title

In a scratch vault, the two new `NoteMetadataTest` cases use the Android input connection to type `F1 paragraph`, put the caret at offset 7, send a newline or IME Done, then type `xy` before the receiver is ready. Both API 31 and 37 reproduced the same failures at `c67f88e8415a`:

| Return   | Saved title before fix | Keys taken before fix |
| -------- | ---------------------- | --------------------- |
| Newline  | `F1 para`              | `xygraph`             |
| IME Done | `F1 paraxygraph`       | None                  |

The assertions check no early delivery, a single `xy` when ready, an empty second take, and the complete `F1 paragraph` in the field and the vault list. This is the callback boundary, not the live body editor.

## Property rename action

API 37, property named F1. Long-pressing the property opened its real menu. These captures show the action in Czech, Finnish, Polish and Turkish.

![Czech property rename](4575-r1-cs.png)

![Finnish property rename](4575-r1-fi.png)

![Polish property rename](4575-r1-pl.png)

![Turkish property rename](4575-r1-tr.png)

## API 37 property sheet

Open Tag, type and confirm a new tag, remove it, then repeatedly open Add a property and tap a type. The unfixed test timed out in the full run and in the focused run at `NoteMetadataTest.kt:189`. The tag input kept focus behind the modal. On dismissal the keyboard reopened, so the next sheet changed position as the keyboard hid. Even when all ten taps landed, the compact Tag action never came back.

Both property buttons now clear the previous field's focus before opening the sheet. The same test still taps all ten types, checks each write within five seconds, verifies stored order and counts 12 sync requests. It also requires the compact Tag action to return. The added assertion failed before the fix and passed afterwards. These API 37 frames show the same ten additions in the instrumented Compose screen using a scratch vault.

| Before: tag input still active                                       | After: compact Tag action, no keyboard                 |
| -------------------------------------------------------------------- | ------------------------------------------------------ |
| ![Tag input and keyboard after adding ten fields](37-before-ime.png) | ![Ten fields and compact Tag action](37-after-ime.png) |

## Separate observations on base `0eefcae5b38b`

- **Desktop order:** Sync Date and Number to an existing desktop note. Move Number above Date on Android, sync and reopen both. Android kept the new order, but the desktop file kept Date first. The receiving desktop and core were unchanged from base. First delivery of already-reordered fields worked. Tracked separately in [#8740](https://github.com/memrynote/memry/issues/8740).
- **Android session:** On a cached account vault, restore Registered, then expire the session on the first billing check. On API 31 the core reported SessionExpired while the UI still reported Registered. The vault opened without sync or the reconnect prompt. A temporary JVM probe against the base Android sources reproduced the stale UI state after foregrounding, using a simulated 401 rather than changing a real session. Related: [#4595](https://github.com/memrynote/memry/issues/4595) and [#4560](https://github.com/memrynote/memry/issues/4560).

Neither observation is fixed in this Android metadata patch.

## What the checks establish

- **Title and drafts:** On API 31, the input method still reported its old view as visible while it had no served input connection. Injecting keys then lost the prefix. Sending `Instant4575` in one burst on the first `mInputShown=true` kept all 11 characters. After Home, process death and relaunch, the page, list and desktop all had the complete title. On API 37, rotation retained a partial title.
- **Return:** `NoteMetadataTest` starts composition through the Android input connection. The first Done leaves the title focused, with no write or navigation. After confirmation, the next Done waits for the receiver, which takes only the following keys, once. This tests the callback, not a live block editor. #4568 owns that integration.
- **Fields:** The desktop created the project, linked note and tag schema. Android changed the tag checkbox and all nine other property types. On desktop, the actual note read returned a number, boolean, date string, URI array, project-name array, text, URL, status, select and multiselect array. The alias, tag and tinted mountain icon survived reopening. Invalid numbers, retry, clear and a conflicting rename are covered by the device tests.
- **Order:** With desktop sync paused, Android added Text then Number and dragged Number first. Resuming desktop delivered Number before Text with their values intact. When both keys already existed in the desktop file, dragging Number above Date persisted on Android but not in desktop's existing frontmatter. The two captures of `Camp4575` show that difference. The desktop write-back in `crates/memry-desktop-kernel/src/vault/writeback/place.rs` updates keys whose values changed and does not move unchanged keys.
- **Cleanup:** Removed the four staging notes, project, tag and test definitions. Desktop returned to idle with no pending items. No account or vault reset.

## New note, keyboard and quiet actions

![New note, keyboard and quiet actions](01-new.png)

## Rotation with a partial title

![Rotation with a partial title](02-rotation.png)

## Another name

![Another name](03-alias.png)

## Create a tag

![Create a tag](04-tag.png)

## All ten types

![All ten types](05-property-types.png)

## Local calendar day

![Local calendar day](06-date.png)

## Project picker before any project exists

![Project picker before any project exists](08-project-empty.png)

## Stored icon selector

![Stored icon selector](10-icon-picker.png)

## Rename a property

![Rename a property](12-rename.png)

## Name collision

![Name collision](13-taken-name.png)

## Before moving Text

![Before moving Text](14-before-drag.png)

## After moving Text above Number

![After moving Text above Number](16-dropped.png)

## List entry after cold launch

![List entry after cold launch](17-list-cold.png)

## Reopened note and icon tint

![Reopened note and icon tint](18-cold.png)

## Dark appearance

![Dark appearance](19-dark.png)

## 200% font scale

![200% font scale](20-font.png)

## Mirrored ar-XB layout

![Mirrored ar-XB layout](21-rtl.png)

## Filtered relation picker

![Filtered relation picker](22-link.png)

## Relation chip

![Relation chip](23-relation.png)

## API 31: add sheet before Back dismissal

![API 31: add sheet before Back dismissal](31-sheet.png)

## API 31: calendar

![API 31: calendar](31-date.png)

## API 31: cold restoration of alias, tag and typed values

![API 31: cold restoration of alias, tag and typed values](31-restart.png)

## Title typed in one burst as soon as the keyboard opens

![Title typed in one burst as soon as the keyboard opens](31-immediate.png)

## The same note after backgrounding and killing the process

![The same note after backgrounding and killing the process](31-burst-cold.png)

## Notes after cold launch, cropped to the test records

![Notes after cold launch, cropped to the test records](31-synced-list.png)

## Desktop-defined checkbox edited on Android

![Desktop-defined checkbox edited on Android](31-field.png)

## Desktop project offered in the Android picker

![Desktop project offered in the Android picker](31-project.png)

## Nine local properties and one checkbox from the tag

![Nine local properties and one checkbox from the tag](31-all.png)

## Tinted icon and Number above Date after cold restart

![Tinted icon and Number above Date after cold restart](31-cold-proof.png)

## Reopened desktop note: matching values and icon, original Date and Number order

![Reopened desktop note: matching values and icon, original Date and Number order](desktop-reopened.png)

## Text then Number added with desktop paused, Number dragged first

![Text then Number added with desktop paused, Number dragged first](31-offline-order.png)

## Desktop resumed: first delivery preserved Number before Text

![Desktop resumed: first delivery preserved Number before Text](desktop-instant.png)
