# Processing the Inbox

You process the inbox from the item list and the detail panel beside it. There is no separate triage mode or card view: the inbox has three views, **Inbox**, **Archived**, and **Insights** (see [Filters & Views](/user-guide/inbox/filters)), and you work through items in the **Inbox** view.

For each item you decide one of these:

- **File** it as a note in a folder.
- **Convert** it to a task, an event, or a reminder.
- **Snooze** it until later.
- **Archive** it when you are done with it.

<!-- screenshot: inbox list with the detail panel open -->

## The List

The **Inbox** view lists pending items, grouped under **Today**, **Yesterday**, and **Older**. Each row shows the type, the title, and the capture time, plus the site for links, clips, and social posts.

Hover a row to show its quick actions:

| Action      | Result                                                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Snooze**  | Pick a time from the snooze menu. The item leaves the list until then. See [Snooze & Archive](/user-guide/inbox/snooze-archive). |
| **Archive** | The item leaves the active inbox. It stays searchable and appears in the **Archived** view.                                      |

Click a row to open it in the detail panel. Click the same row again, or press <kbd>Esc</kbd>, to close the panel.

## The Detail Panel

The panel shows the item's type and capture date, an editable title, and the item's content: the link preview, the article text, the image, the PDF, the voice memo with its transcription, or the post.

Below the content, **Convert to** chooses what the item becomes: **Note**, **Task**, **Event**, or **Reminder**. The rest of the panel follows that choice. The footer has **Archive** on the start side and the action for the current choice on the end side.

Images, PDFs, videos, and clips can only become a note, so the panel hides **Convert to** for them and goes straight to filing. Voice memos convert using their transcription, so they keep all four choices.

### Filing as a Note

With **Note** selected, the panel shows the filing fields:

- **File to**: the folder the note goes in. Search for a folder, or type a new name and pick **Create "…"**. With [AI](/user-guide/settings#ai) turned on, suggested folders appear first; press <kbd>1</kbd> to <kbd>5</kbd> to pick one.
- **Tags** for the new note.
- **Link to note**: link the item to one or more existing notes, or create a new one (see [Creating the Note You File Into](#creating-the-note-you-file-into)).

Press **File** (or <kbd>Cmd</kbd>+<kbd>Enter</kbd> on macOS, <kbd>Ctrl</kbd>+<kbd>Enter</kbd> on Windows and Linux). The item leaves the inbox, and the note or file appears in the sidebar as soon as it is filed.

### Filing an Image Into a Note

When you file an image and link it to one or more notes, you choose the shape it takes:

| Choice                  | What happens                                                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Embed in the note**   | The image becomes an attachment of the note and renders inside it. It does **not** appear in the sidebar — it lives with the note, not as a file in your folder tree, so there is no folder to pick and the **File to** row goes away. |
| **File in the sidebar** | The image file moves into the folder you pick and shows up in the sidebar. The note gets a link to it; clicking that link opens the image in its own tab.                                                                              |

The two destinations are independent: the image can go in `Travel` while the note that links it sits under a project.

Link the same image to several notes and there is still only **one** image on disk, owned by the first note in the list. The other notes point at that copy — so deleting the first note breaks the image in the others. If you want independent copies, file the image separately for each note.

Very large images, and formats the attachment store does not accept, cannot be embedded. Filing still succeeds: memrynote tells you it could not embed and files the image as a linked file instead.

You are asked once. Tick **Don't ask again** and every later image uses the same choice, which you can change any time under **Settings → Inbox → Images**.

### Creating the Note You File Into

The note picker in the filing panel finds existing notes _and_ makes new ones. Type a name that does not match anything and pick **Create "…"** — nothing is written yet. The note is created when you press **File**, in the folder you selected, and the item lands in it.

Because creation waits for the filing, a name you type and then remove leaves nothing behind in your vault.

### Converting to a Task, Event, or Reminder

Task, Event, and Reminder show a small form. Fill it in and press the button in the footer:

- **Task** (**Add task**): project (the **Inbox** project by default), due date, due time, priority, and an optional reminder.
- **Event** (**Add event**): date, start and end time or **All day**, and location. The item body becomes the event description.
- **Reminder** (**Set reminder**): the time to be reminded. memrynote creates a note from the item and reminds you about it. The time must be in the future.

The item leaves the inbox once the conversion succeeds.

## Renaming an Item

Images, PDFs, and voice memos arrive named after the file you captured — `scan_final_v3.pdf` becomes a row titled "scan_final_v3". You can rename them two ways:

- **Right-click the row** and choose **Rename**. Enter commits, Escape reverts.
- **Open the item** and edit the title at the top of the detail panel. Enter or clicking away commits, Escape reverts.

Clearing the title entirely reverts to the previous name rather than saving a blank one. Renames sync across your devices like any other edit.

Reminders and notes have no Rename entry: a reminder's row shows the title of whatever it points at, and a note's title comes from its first line — edit the note body instead.

The name you choose is also **the filename the item gets when you file it**. Rename a PDF to "Q3 Invoice" and filing it into a folder writes `Q3 Invoice.pdf` to your vault. Characters a filesystem can't take (`/`, `:`, `*`, and friends) are stripped, and if a file of that name already exists, memrynote appends a number rather than overwriting it.

While an item is still in the inbox, its stored file keeps the name it was captured under. That name is internal — filing is what applies your title.

## Working on Many Items

Hover a row and tick its checkbox, or press <kbd>X</kbd> on the focused row, to select it. <kbd>Shift</kbd>-click a checkbox to select a range, and <kbd>Cmd</kbd>+<kbd>A</kbd> (<kbd>Ctrl</kbd>+<kbd>A</kbd> on Windows and Linux) selects every item in the list.

With items selected, a bar at the bottom of the inbox offers **File**, **Tag**, **Snooze**, and **Archive** for all of them. **Archive** asks for confirmation first. Press <kbd>Esc</kbd> to clear the selection.

## Keyboard Shortcuts

These work in the **Inbox** view when the detail panel is closed and no text field has focus:

| Action                             | Shortcut                                                    |
| ---------------------------------- | ----------------------------------------------------------- |
| Move focus down / up               | <kbd>↓</kbd> / <kbd>↑</kbd>, or <kbd>J</kbd> / <kbd>K</kbd> |
| Jump to the first / last item      | <kbd>Home</kbd> / <kbd>End</kbd>                            |
| Move focus 10 items                | <kbd>Page Down</kbd> / <kbd>Page Up</kbd>                   |
| Open the focused item in the panel | <kbd>Space</kbd>                                            |
| Archive the focused item           | <kbd>Delete</kbd> or <kbd>Backspace</kbd>                   |
| Quick file the focused item        | <kbd>F</kbd> or <kbd>.</kbd>                                |
| Open the focused item's source URL | <kbd>O</kbd>                                                |
| Select the focused item            | <kbd>X</kbd>                                                |
| Select every item                  | <kbd>Cmd</kbd>+<kbd>A</kbd> / <kbd>Ctrl</kbd>+<kbd>A</kbd>  |
| Clear the selection                | <kbd>Esc</kbd>                                              |
| Refresh the list                   | <kbd>R</kbd>                                                |

Archiving or quick filing the focused item moves focus to the next one, so you can work down the list without the mouse.

**Quick file** opens a folder search on the row itself. Type to filter, then press <kbd>1</kbd> to <kbd>5</kbd> to pick one of the first five folders, or use <kbd>↓</kbd> / <kbd>↑</kbd> and <kbd>Enter</kbd>. The item is filed as a note in that folder. <kbd>Esc</kbd> cancels.

In the detail panel:

| Action                        | Shortcut                                                           |
| ----------------------------- | ------------------------------------------------------------------ |
| File (with **Note** selected) | <kbd>Cmd</kbd>+<kbd>Enter</kbd> / <kbd>Ctrl</kbd>+<kbd>Enter</kbd> |
| Pick a suggested folder       | <kbd>1</kbd> to <kbd>5</kbd>                                       |
| Close the panel               | <kbd>Esc</kbd>                                                     |

## Decisions Across Devices

Filing, converting, archiving, and snoozing **sync across your devices**, like the item itself. File a web clip on your laptop and it leaves the inbox on your desktop too, once both have synced — you only process an item once.

If a device is offline when you file, the decision is queued and pushes on its next sync. Until then that device's inbox is simply behind; nothing is lost.

Items you filed on an older version of Memry are repaired automatically: the first time each device starts up and syncs after updating, it sends any filing decision that never reached your other devices. You do not need to re-file anything.

Whatever a decision creates syncs the same way — a note, a task, an event, a reminder, or the file itself. File an item into a folder on your laptop and the note lands in that folder on your desktop too, with its text, tags, and properties. File an image, PDF, voice memo, or video and the file is uploaded and downloaded onto your other devices, not just listed there.

One limit worth knowing: tags you add to an image, PDF, voice memo, or video while filing it stay on the device that filed it. A file has no text to carry them in. Tags on notes, tasks, and events sync normally.

Notes created by filing on an older version of Memry are repaired the same way as the filing decisions themselves: the next time that device starts up and syncs, it sends them. They arrive in the folder you originally chose. Nothing was lost in the meantime — the note has been on the device that filed it all along.

## What Processing Doesn't Do

memrynote never files, converts, or archives an item on its own. The choice is always yours. With AI turned on, folder suggestions come from a model that runs on your device; they only rank folders for you to pick from.

## See Also

- [Capturing to Inbox](/user-guide/inbox/capturing)
- [Filters & Views](/user-guide/inbox/filters)
- [Snooze & Archive](/user-guide/inbox/snooze-archive)
