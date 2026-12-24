# Bookmarks & Reminders

Mark notes you want quick access to, and schedule reminders that fire as a system notification and an in-app toast.

<!-- screenshot: reminder picker open over a note -->

## Bookmarking

Toggle a bookmark from the note toolbar. Bookmarked notes:

- Appear under the sidebar **Bookmarks** section
- Persist across sessions
- Sync across devices, including reordering and removal

A bookmark is a flag on the note; toggling it doesn't move the note or change its content.

### On iPhone

The **Notes** tab shows your bookmarks under **Collections**, in the order you set on desktop.
Tap one to open it: notes, folders and tags open in Notes, journal days in Journal, and tasks
in Tasks. The first ten show; **Show all** opens a page that lists every bookmark with a search
field. The iPhone shows bookmarks but doesn't add, remove or reorder them — do that on desktop.

## Reminders

Open the reminder picker from the note toolbar. Pick a date and time:

- A relative button (in 1 hour, tomorrow morning, next week)
- A custom date and time picker

A relative button sets the reminder as soon as you pick it. **Pick date & time** opens a panel that
needs confirming instead: choose the day, the time and an optional note, then press **Set reminder**.
That button and the summary of what you are about to set stay pinned to the bottom of the panel, so
they stay in reach even when the picker opens somewhere with little room and the rest of the panel
has to scroll.

The first panel holds the relative buttons, the optional note, and — once a note has reminders — the
list of the ones already set, each with its own edit and delete button. All of it scrolls together
when the panel is taller than the room the picker has, so the reminders at the end of the list stay
editable however low in the window you opened it from.

A note or a journal entry carries one reminder. Picking a relative button or a custom time while one
is already set moves that reminder to the new time instead of adding a second one, so changing the
hour on a reminder you set last week leaves you with one reminder rather than two firing on the same
entry. Use the delete button next to a reminder to remove it; removing the last one clears the bell
on the toolbar. Entries that collected duplicate reminders under an earlier version keep them, and
each duplicate is listed with its own delete button.

The optional note is available on both paths: type it before you press a relative button and it is
saved with that reminder too. It is kept everywhere the picker appears — notes, journal entries,
tasks and inbox items.

Selecting text in the editor does not open a separate reminder action; reminders are set at the note level.

When the reminder fires, memrynote posts a system notification and shows an in-app toast. Both show:

- The reminder's title, or the title of the note it is set on
- The reminder's note, a quote of the highlighted text, or the kind of reminder

Clicking the system notification brings memrynote to the front and opens what the reminder is set
on. When more than five reminders come due at once, five toasts show and one more toast counts the
rest.

### Toast Actions

The toast stays on screen for 10 seconds and has two buttons:

| Action  | What it does                                              |
| ------- | --------------------------------------------------------- |
| View    | Open the note, journal day or task the reminder is set on |
| Dismiss | Mark the reminder as handled, so it doesn't fire again    |

## Inline Date Pills

Typing `@` in note text offers a date. Accepting one drops a pill into the sentence, and the pill can
carry its own reminder — useful when the reminder belongs to a paragraph rather than to the note as a
whole. Click the pill to change the date, the clock format or the reminder lead time.

Type `@now` to stamp the current time: it drops a pill for today at the current minute, shown as
`Today 14:05` (or `Today 2:05 PM`, following your clock format setting). Handy for timing entries in
a bullet list. On later days the same pill reads `Yesterday 14:05`, then the weekday or the date.

A pill reads as one of three things:

| Appearance                             | Meaning                                   |
| -------------------------------------- | ----------------------------------------- |
| Muted text, no alarm icon              | A date, with no reminder attached         |
| Blue text with an alarm icon           | A reminder is armed and has not fired yet |
| Muted text on a soft fill, faded alarm | The reminder already fired                |

A fired pill keeps its date and time on the page. It is a record of what you scheduled, so you can
still read it back long after the reminder has passed. Fired styling is per-device: it comes from
this device's reminder history and is never written into the note file, so the note reads the same on
a machine where the reminder has not fired yet.

## Reminder Badge

Notes with upcoming reminders show a small bell badge in the sidebar and tab bar. Hover for the time.

## Where Reminders Live

- The note carries the reminder, and its reminder picker lists the reminders set on it
- In the Inbox, the alarm-clock button counts upcoming reminders and snoozed items. Press it to list
  the snoozed items and the reminders that already fired
- A snoozed item shows the date it comes back, such as `snoozed til Dec 4`

## Persistence

Reminders are stored in the data DB and sync end-to-end encrypted. If memrynote isn't running when a reminder fires, the toast appears the next time the app opens.

Reminders sync across devices: set one on your laptop and it shows up on your other devices too. Dismissing or snoozing a reminder on one device carries over everywhere else, so a reminder you've already handled won't nag you again elsewhere. Each device still shows its own toast locally when the reminder's time arrives — sync keeps the reminder's state in agreement, not the notification itself.

A reminder that already fired on a device stays fired there when another device's copy syncs in. Only rescheduling it, snoozing it, or dismissing it changes its state, so it doesn't fire a second time and add a duplicate inbox item.

## See Also

- [Snooze & Reminders](/user-guide/snooze-reminders) — the cross-cutting view including inbox snooze
- [Day Panel](/user-guide/day-panel) — see today's reminders alongside calendar and tasks
