# Widgets, Controls and the Live Activity on iPhone

The iPhone and iPad app puts your day outside the app. Home Screen and Lock Screen widgets show your tasks, events, journal, notes and inbox. Controls start a new task or note from Control Center, the Lock Screen or the Action button. A Live Activity counts down to your next event.

A widget can't open your vault: the vault is encrypted and stays inside the app. So the app writes a short summary of what the widgets show, and the widgets draw that summary. Most of this page follows from that one fact. A widget shows what the app last wrote, and it can be behind the vault until the app runs again.

## Add a widget

1. On the Home Screen, touch and hold an empty area until the icons jiggle.
2. Tap **Edit**, then **Add Widget**.
3. Find **MemryNote** in the list, swipe to the size you want and tap **Add Widget**.

For the Lock Screen, touch and hold the Lock Screen, tap **Customize**, pick the Lock Screen and tap the widget area under the clock.

To change a widget's options, touch and hold it and tap **Edit Widget**. Widgets without options don't offer this.

iOS lists Memry's widgets only after you have opened the app once since you installed it. Widgets show the vault that is open in the app, and a tap opens the app on that item. When you switch to another vault, the widgets empty until the app has written the new vault's summary.

## The widgets

| Widget            | Home Screen                              | Lock Screen         | Options                                      |
| ----------------- | ---------------------------------------- | ------------------- | -------------------------------------------- |
| **Tasks**         | small, medium, large, extra large (iPad) | rectangular, inline | **List**, **Show Completed**, **Checkboxes** |
| **Task Progress** | small                                    | circular            | none                                         |
| **Up Next**       | small, medium, large, extra large (iPad) | rectangular, inline | none                                         |
| **Month**         | medium, large                            | none                | none                                         |
| **Journal**       | small, medium, large                     | circular, inline    | none                                         |
| **Notes**         | small, medium, large                     | none                | **Source**                                   |
| **Note**          | small, medium, large                     | none                | **Find**, **Note**                           |
| **Inbox**         | small, medium, large                     | circular, inline    | **Type**                                     |
| **Today**         | medium, large, extra large (iPad)        | none                | none                                         |
| **Quick Actions** | small, medium                            | none                | **First**, **Second**, **Third**, **Fourth** |
| **Quick Action**  | none                                     | circular            | **Action**                                   |

![The Tasks widget, medium: today's tasks under Overdue and Today, with the done-today bar](/iphone-widgets/tasks-medium.webp)

### Tasks

Your open tasks, in the order and sections of the Tasks tab, with the page's sort, filters and manual order. A row opens its task, the header opens the list, and **+** opens a new task.

- **List**: **Today** (the default), **Tomorrow**, **Next 7 days**, **All**, then each project under **Projects** and each saved filter under **Filters**. A project or filter you archived or deleted shows "This project is no longer available" or "This filter is no longer available", and the widget keeps its setting.
- **Show Completed**: off by default. On, done tasks follow the open ones under **Completed**.
- **Checkboxes**: on by default. On, the circle of a row completes or reopens the task. See [Checking off a task](#checking-off-a-task).

The small size shows three tasks and opens the list when tapped. The Lock Screen sizes show the first tasks and are read-only.

### Task Progress

How much of today is done, as a ring with the open count and "N of M done today", the same line as the Tasks tab.

### Up Next

Your next event and what follows it today and in the days after. A row opens the Calendar on that day with the event open. Events that have ended drop off. Reminders, snoozed items and notes dated that day show too.

### Month

This month as a grid, with a dot under each day that has something on the calendar. Today's agenda sits beside the grid in the medium size and below it in the large. A day opens the Calendar on that day, and the month title opens today. Tasks don't get a dot here, unlike the app's month view.

### Journal

Your streak, today's entry and the days you wrote. Medium shows the last seven days as dots, and large shows the month with your best streak. A day opens the journal on that day, and the rest of the tile opens today. The small and Lock Screen sizes open today.

### Notes

A list of notes from one **Source**: **Recent** (the default), **Bookmarks**, a folder under **Folders**, or a tag under **Tags**. A row opens its note, journal day or task, the header opens Notes, and **+** starts a new note. A folder or tag shows "Open Memry to load this folder" (or tag) until the app has written its list once: open Memry and leave it.

### Note

One note you choose with **Note**: its icon, title and the start of its text. The list holds your bookmarked notes under **Bookmarks**, then up to 200 recent notes under **Recent**. To show a note that isn't in either list, bookmark it first. The whole tile opens the note.

To narrow the list, type part of a title in **Find** in the edit sheet. Case and accents don't matter, and ı counts as i, so "ışık" finds "IŞIK". When no title matches, **Note** offers nothing to choose. What you typed stays in **Find** the next time you edit the widget, until you clear it. **Find** doesn't change the tile.

The excerpt is at most 100 characters from the first 1,000 characters of the note. A note whose body hasn't downloaded to this device shows "Not on this iPhone yet". A deleted note shows "This note is no longer available".

### Inbox

The captures waiting in your Inbox, newest first, with the count. **Type** limits it to one kind of capture: **All types** (the default), **Links**, **Notes**, **Images**, **Voice**, **Clips**, **PDFs**, **Social** or **Reminders**. A row opens the item, and **+** opens Quick Capture.

### Today

Your next events, today's tasks, your Inbox count and your journal streak in one tile. Each part is the same as its own widget and opens its own screen. A module that is turned off is left out, and the other parts fill the tile. The widget says the modules are off only when every part it shows is off.

![The Today widget, large: today's events, today's tasks, the Inbox count and the journal streak](/iphone-widgets/today-large.webp)

### Quick Actions and Quick Action

Shortcuts that open the app on a composer or a screen. Each slot is one of **New Task**, **New Note**, **Quick Capture**, **Today's Journal**, **Search** or **Inbox**. Quick Actions holds four (New Task, New Note, Quick Capture and Search until you change them). Quick Action is the Lock Screen's single circle, Quick Capture until you change it. An action whose module is turned off is dimmed.

![The Quick Actions widget, medium: New Task, New Note, Quick Capture and Search](/iphone-widgets/quick-actions-medium.webp)

## Checking off a task

With **Checkboxes** on, the circle of a row in a medium, large or extra large Tasks widget completes the task, or reopens a done one. The widget shows the change at once.

Behind the tap, iOS runs Memry in the background and the app writes the change to your vault and starts a sync, so your other devices get it as soon as that sync reaches the server. This works whether Memry was open, in the background or closed.

The tick waits in a queue on the phone, and the app applies it the next time you open it, when:

- the app can't open your vault in the background;
- this vault hasn't finished its first sync on this phone;
- opening the vault takes longer than 12 seconds.

The app drops a tick instead of applying it when the task changed after you tapped, for example on another device, when the task was deleted or archived, or when it now has open subtasks. The widget then shows the task as the vault has it. Signing out or switching to another vault discards ticks that are still waiting, and a tick that waited more than 7 days is dropped.

Some circles open the task instead of completing it:

- A task with open subtasks. The app asks what to do with the subtasks, and a widget can't ask.
- Rows in the small size, the Lock Screen sizes and the Today widget.
- Every row with **Checkboxes** off.

With **Show Content in Widgets** off, the widget shows counts and no rows, so there is nothing to tick.

## Controls and the Action button

Five controls open the app on one action: **New Task**, **New Note**, **Quick Capture**, **Today's Journal** and **Search**. Add them where iOS accepts controls:

- **Control Center**: swipe down from the top-right corner, touch and hold an empty area, tap **Add a Control** and search for MemryNote.
- **Lock Screen**: touch and hold the Lock Screen, tap **Customize**, pick the Lock Screen, then replace one of the two buttons at the bottom.
- **Action button**: in the Settings app, open **Action Button**, choose **Controls** and pick a Memry control.

A control always opens the app. If the action's module is turned off, the app says so instead of opening the composer.

## The Live Activity

A Live Activity shows your next timed event today on the Lock Screen and in the Dynamic Island, with its time and a countdown. A tap opens the Calendar on that event.

It is off by default. Turn it on in the Calendar tab: open the menu, tap **Calendar settings**, then turn on **Live Activity for the next event**. **Starts** sets how early it appears: 5, 15 (the default) or 30 minutes before the event. If Live Activities are off for Memry in the Settings app, the switch is greyed out and says so.

Limits, because iOS only lets the app start a Live Activity while it is open:

- It starts only if Memry was opened earlier that day. The app schedules the next one each time it runs.
- It covers timed events only, not all-day events or reminders.
- Memry is usually not running when the event ends, so the card can read "Ended" until Memry next runs, iOS removes it, or you swipe it away.
- iPad has no Live Activities, so the setting is not shown there.

## What widgets store outside the vault

The app writes the widgets' summary to a folder on the phone that the widgets can read, outside the encrypted vault. It holds:

- the titles of the tasks, events, reminders, inbox items and notes the widgets list;
- the section names of the task lists, such as project and folder names, and the parent tasks of each subtask;
- the names of your projects, saved filters, folders and tags, for the widget options;
- the titles and emojis of your bookmarked notes and up to 200 recent notes, for the Note widget's picker, even when no Note widget is placed;
- excerpts of at most 100 characters: the entry of every journal day you wrote from last month to next month, and the note in each Note widget;
- counts, dates, your module switches and ticks waiting to be applied.

It never holds the text of a note beyond those excerpts, a reminder's note, an event's description, or your keys. The folder uses the same file protection as your vault, so it can't be read until you unlock the iPhone after a restart. iOS doesn't back it up. Signing out, revoking this device, or switching to another vault deletes it.

What you type in a Note widget's **Find** isn't in that folder: iOS keeps it with the widget's settings, and the app never reads it.

**Show Content in Widgets**, in **Settings → General**, controls the titles and excerpts. It is on by default. Turned off:

- The app removes every title, name and excerpt from the folder and writes none.
- Widgets show counts only. The Tasks widget shows how many tasks are open, Up Next writes "Event" or "Reminder" in place of each title, and Journal shows "Written today" instead of the entry.
- Notes widgets set to a folder or a tag say "Turn on Show Content in Widgets to see this folder" (or tag).
- The Note widget shows only its icon and "Note". A Note widget without a chosen note says "Turn on Show Content in Widgets to choose a note".
- The Live Activity's title reads "Event".

![The Up Next widget, medium, with Show Content in Widgets off: each title reads Event or Reminder](/iphone-widgets/up-next-medium-hidden.webp)

### On the Lock Screen

Lock Screen widgets show task and event titles while the iPhone is locked. To hide them there, turn off Lock Screen access for widgets in Settings, as Apple describes in [Control access to information on the Lock Screen](https://support.apple.com/guide/iphone/control-access-to-information-on-the-lock-screen-iph9a2a69136/ios). Turning off **Show Content in Widgets** removes them everywhere.

## How fresh a widget is

A widget shows what the app last wrote. The app writes:

- when the app opens your vault;
- when you leave the app;
- a few seconds after a sync brings changes from another device;
- when you change a setting that a widget shows, such as **Show Content in Widgets** or a module switch;
- when you change the accent color;
- at midnight, and when the time or the time zone changes;
- after a tick from a widget;
- when iOS grants Memry a background refresh.

The summary holds the next 7 days, so widgets move to the next day at midnight on their own, and Up Next and Month move to the next event as each one ends. After 7 days without the app, a widget says "Open Memry to update".

When you leave the app, Memry asks iOS for a background refresh, but only when the vault syncs with your account or the Calendar module is on. iOS decides when it runs, and it may run rarely or never, for example in Low Power Mode, with **Background App Refresh** off for Memry, or for an app you seldom open. During one, the app syncs, applies waiting ticks and rewrites the summary.

Events from Google, CalDAV and subscribed calendars are as fresh as the app's last sync of them. Events from your iPhone's own calendars are as fresh as the app's last write.

## Troubleshooting

**Memry is not in the widget gallery.** Open the app once after installing it, then look again. If you set the Memry app to **Require Face ID** in iOS, iOS removes its widgets and doesn't offer them. Turn that off to use widgets.

**A widget says "Open Memry".** The app has nothing for it yet. That happens after installing, after signing out or switching vaults, and after an update that changed what the widgets read. Open the app and leave it.

**A widget says "Open Memry to update".** The app hasn't run for more than 7 days. Open it.

**A widget says "Tasks is turned off"** (or another module). That module is off in the app's settings.

**A widget is blank or grey after a restart.** iOS shows a placeholder until you unlock the iPhone for the first time after a restart.

**A list is behind the app.** Open Memry and leave it, and the widget catches up. A change made on another device reaches the widget after the app syncs it.

**A task I checked is open again.** The app dropped the tick because the task changed after your tap, for example on another device. Check it again. A tick that is still waiting keeps the task shown as done until the app applies it.

## Related

- [Tasks on iPhone](/user-guide/tasks/on-iphone)
- [Journal on iPhone](/user-guide/journal/on-iphone)
- [Inbox on iPhone](/user-guide/inbox/on-iphone)
- [Settings](/user-guide/settings#widgets-on-iphone)
