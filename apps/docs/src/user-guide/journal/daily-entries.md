# Daily Entries

A dated note per day. memrynote creates one on demand and remembers where you left off.

<!-- screenshot: journal day view with full-width writing -->

## Opening Today

Open Journal from the sidebar, or press <kbd>⌘</kbd>+<kbd>⌥</kbd>+<kbd>T</kbd> (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> on Windows, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd> on Linux). A new Journal tab opens on **today's** entry. The sidebar brings back the Journal tab on the day you left it, while the shortcut always moves it to today's entry, even from a month or year view.

If today's entry doesn't exist yet, it's created on first focus, seeded by your [default journal template](/user-guide/journal/templates-settings).

## Writing

The same BlockNote editor is used for journal entries — slash commands, markdown shortcuts, wiki links, attachments, AI inline. Anything you can do in a note works here too.

Journal entries also share note review tools: selection comments and the aligned right review rail. See [Comments](/user-guide/notes/editing#comments).

Use **Add details** below the date heading to organize a daily entry before writing.

## Tracking a Property

A property you fill in every day, such as `sleep`, `workout` or `mood`, can be
charted over time. Hover its row and click the chart icon at the end to see its
last 13 weeks: a line for numbers, a heatmap for checkboxes and selects. Click a
day to open that entry. **Copy as chart block** copies a chart of the property
that you can paste into any note, such as a habits dashboard. To start one from
scratch, type `/chart` in a note; see [Charts](/user-guide/notes/editing#charts).

## Header Actions

The journal header carries the same controls as a note:

- **Reminder** — set a reminder to revisit the day. Works on a day you have not written in yet.
- **Bookmark** — bookmark the day. Bookmarking an empty day creates its entry first.
- **Mind map** — show the entry's headings as a mind map, when the canvas feature is on. The editor stays open underneath, so undo history survives.
- **⋮ menu** — local graph, find, version history, export, insert template, save as template, full width, copy path, reveal in Finder, open in default app, attachments, journal settings, and **Delete entry**.

Actions that need a file on disk (version history, export, local graph, file actions, delete) appear once the day has an entry. Rename and move are not offered: a journal file's name and folder come from its date and your [journal settings](/user-guide/journal/templates-settings).

## Width

Journal pages follow the global **Width** setting in [Settings → Editor](/user-guide/settings#editor). To override it just for the Journal, use the **Full width** toggle in the journal ⋮ menu — it widens the writing column edge to edge and applies to every journal page until you turn it off.

## Stats Footer

If enabled, a footer at the bottom of the entry shows:

- Word count
- Character count
- Reading time, such as "3 min read"
- The date the entry was last modified

The footer is off by default. Turn on **Show Stats Footer** in [Settings → Journal](/user-guide/settings#journal).

## Navigating Days

| How                                | Action                                             |
| ---------------------------------- | -------------------------------------------------- |
| Header arrows                      | Previous / next day                                |
| Left / right arrow keys            | Previous / next day when the editor is not focused |
| Date breadcrumb                    | Click for the date picker                          |
| [Day Panel](/user-guide/day-panel) | Calendar grid; click any date                      |
| Calendar nav                       | Day / month / year views                           |

When the journal editor is focused, arrow keys stay inside the editor. Press <kbd>Esc</kbd> to leave the editor, then use the left / right arrow keys to move between days.

See [Calendar Navigation](/user-guide/journal/calendar-navigation) for the larger views.

## Tasks Written in a Day

A task you create inside a journal entry — from the `/task` block or by turning a checkbox into one — is related to that day. Opening it from the task's **Related** section takes you back to the entry it came from, including for journal files Memry first found on disk rather than creating itself.

## Wiki Linking from Today

You can wiki-link to a journal day from any note or entry: `[[2026-05-07]]` opens that day in the Journal. Backlinks work the same as for notes, so the day lists every note that links to it.

In the `[[` menu, type a date to find its day. A full date such as `2026-05-07`, or `today`, `yesterday`, `tomorrow` or `journal`, offers that day. A partial date such as `2026-05` lists the days you wrote in that month, newest first.

A day you have not written yet is offered too, as a muted row marked **Journal · not written yet**. Linking it writes a normal `[[2026-05-08]]` link, shown with a dashed underline until the day exists. Hovering it says the day is not written yet, and clicking it opens the empty day instead of offering to create a note. The empty day already lists the note in its backlinks. Once you write anything on that day, the link turns into a regular link.

A [relation property](/user-guide/notes/properties-tags#relation-properties) can point at a day the same way. Relations to a day are listed with its backlinks.

## What If I Skip a Day?

Nothing. memrynote doesn't pad missing days with empty entries. Calendar heatmaps show genuine activity, not noise.

## Sync

Journal entries sync as Yjs CRDTs (same as notes). Two devices writing on the same date during a flight merge cleanly when they reconnect.

A day's tags and properties changed on another device update the file on disk without touching the entry's text. Edits made on several devices while offline all survive: tags merge as a set, so one device adding a tag and another removing a different one keeps both changes, and properties merge one key at a time. When two devices change the same tag or property, every device ends on the same one of the two edits, and a tag you removed is not brought back by a device that had not seen the removal. A device still on an older version sends its tags and properties as a whole, so its change can override edits it has not seen yet. To write in your journal on the phone, see [Journal on iPhone](/user-guide/journal/on-iphone).

A day has one entry on every device. A day file added to the journal folder outside memrynote (another editor, Dropbox, iCloud) joins that day's entry. Older versions gave such a file a separate ID, and that copy failed to sync to other devices. When one of those copies arrives, memrynote merges its text into the day's entry, moves its task links there, and removes the copy. If two devices merge the same copy at the same moment, or a device that ran an older version still held it, its text can appear twice in the day; delete the extra paragraph. See [CRDT & Notes Sync](/architecture/crdt) for the underlying behavior.
