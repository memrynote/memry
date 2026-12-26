# Snooze & Archive

Defer items to reappear later, and file processed items so they leave the active inbox.

<!-- screenshot: snooze picker with presets and custom option -->

## Snooze

Snoozing an inbox item hides it until the wake time arrives. The item leaves the active inbox view and rejoins it when wake fires.

### Snooze Presets

- 30 minutes
- 1 hour
- 3 hours
- Tomorrow morning (9:00 AM)
- Tomorrow afternoon (2:00 PM)
- Next week (Monday 9:00 AM)
- Custom date and time

### Custom Snooze

The custom dialog accepts any future date and time. Past times are rejected. When the window is too
short for the whole dialog, the calendar and time field scroll while the **Snooze** button stays
pinned below them.

### Snoozed View

Snoozed items are not a separate view tab. In the **Inbox** view, the alarm-clock button in the header is a toggle: its tooltip reads **Show snoozed items**, and a badge counts the upcoming entries. Click it and the list is replaced by two sections:

- **Upcoming**: snoozed items and scheduled reminders, soonest first, each with its wake date and time.
- **Past**: reminders that have already fired, newest first, each with how long ago it fired.

Click a snoozed item to open it in the detail panel. Click a reminder to open the note, journal day, or task it points to. Click the button again (**Hide snoozed items**) to return to the inbox list.

### When the Wake Fires

When wake fires, the item appears at the top of the active inbox. If memrynote isn't running, the item appears next time the app opens.

If the inbox is open — including in more than one pane or window — you also get a single system notification for that wake, not one per open inbox. A later wake for different items always gets its own notification, even when the titles happen to match.

A wake for one item names that item; a wake for several summarises the count. Both the notification and the in-app toast follow the app language you picked under [Settings → Language & Region](/user-guide/settings#language-region), falling back to English for any language that has no translation for them yet.

## Archive

Archived items leave the active inbox but stay in your vault. They're still:

- Searchable via the [global search palette](/user-guide/search)
- Visible in the **Archived** view
- Re-openable to extract content or convert to other types

Archive is non-destructive. To truly remove an item, use **Delete**.

### Archiving from the List

The fastest path: press <kbd>Delete</kbd> or <kbd>Backspace</kbd> on the focused row. The item is archived and focus moves to the next one. You can also hover a row and click its **Archive** button, or press **Archive** at the bottom of the detail panel.

To archive several items, select them and press **Archive** in the bar at the bottom of the inbox. See [Processing the Inbox](/user-guide/inbox/triage#working-on-many-items).

### Restoring from Archive

In the **Archived** view, hover a row and click **Restore to inbox**, or open the item and press **Restore**. The item comes back as pending.

## Snooze vs Archive

| Use snooze when                          | Use archive when                           |
| ---------------------------------------- | ------------------------------------------ |
| You want the item to **come back** later | You're **done** with the item              |
| The work isn't relevant right now        | The work is complete or no longer relevant |
| You'll need a reminder                   | You only need it findable later            |

## Cross-Cutting

Snooze in the inbox is the same picker used for tasks and note reminders. See [Snooze & Reminders](/user-guide/snooze-reminders) for the broader cross-app view.

## See Also

- [Capturing to Inbox](/user-guide/inbox/capturing)
- [Processing the Inbox](/user-guide/inbox/triage)
- [Snooze & Reminders](/user-guide/snooze-reminders)
