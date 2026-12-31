# Android note metadata (#4575)

API 37 used an isolated local vault. API 31 used the staging test account and a separate Tauri desktop installation. The captures show synthetic records only. The notes list and desktop window are cropped to exclude unrelated records.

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
