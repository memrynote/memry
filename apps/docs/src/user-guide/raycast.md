# Raycast

Save a thought without switching to MemryNote. For example, capture a packing reminder in Raycast, then turn it into a task when you sort your inbox.

## Install and check your vault

1. On macOS, install [MemryNote](https://memrynote.com/download/desktop) **2026.1215.0 or newer**. Use the Tauri build, not Electron. Open MemryNote and create or open a vault.
2. In the Raycast Store, search for **MemryNote** and select **Install** when the listing is available.
3. If you use several vaults, check **Raycast Settings > Extensions > MemryNote > Vault** before capturing anything. Select the folder that contains `.memry`. If you leave **Vault** blank, Raycast uses the default in **MemryNote Settings > Command Line** or your only vault.
4. Find **Capture to Inbox** in Raycast. Press Tab, type `Pack a headlamp`, and press Return. After **Captured to Inbox** appears, open **Triage Inbox** to check the result.

Leave **CLI Path** blank for automatic setup. Raycast looks for the installed app, preferring Tauri over Electron. It uses the app's built-in [command line](/user-guide/cli). You don't need to install the terminal command.

If Raycast can't find the app, it checks for `memrynote` in `/usr/local/bin`, `/opt/homebrew/bin`, then `~/.local/bin`. If you set **CLI Path**, Raycast uses only that app or command. Choose a trusted copy.

## Capture and sort

- **Capture to Inbox**: Enter `https://example.org/trails` to save a link. A single HTTP or HTTPS URL becomes a link. Other input stays text. Leave the argument blank to capture selected text.
- **Capture Browser Tab**: Open a trail map in your browser and run the command to save its URL. Install the [Raycast browser extension](https://www.raycast.com/browser-extension) first. With several windows, Raycast uses the first active web tab it finds.
- **Triage Inbox**: Select **Pack a headlamp**, press Command-K, and choose **Convert to Task**. You can also file items, convert them to notes, snooze them, or archive them.

## Find and write notes

- **Create Note**: Enter `Trail plan` as the title, add `hiking, weekend` under **Tags**, and write a packing list in Markdown. **Default Folder** uses your app setting.
- **Search MemryNote**: Select **Trail plan** under **Recent Notes** and choose **Show Preview**. Search covers notes, journal entries, tasks, and inbox items. Leave the search blank for up to 30 recent notes. A query can contain up to 500 characters and returns up to 50 matches. New notes may not appear in search until MemryNote indexes them. Check **Recent Notes** instead.

## Plan your day

- **Create Task**: Enter `Charge headlamp`, set **Due Date** to today, and choose a priority and project.
- **Show Tasks**: Select **Charge headlamp** and choose **Complete Task**. The list shows overdue tasks, tasks due today, and upcoming tasks. Tasks without a due date don't appear. Use **Undo** on the completion notification to restore a task. For a repeating task, Undo also removes the next occurrence if completion created one. MemryNote can refuse Undo if someone edited or linked to that occurrence.
- **Create Event**: Schedule `Meet at trailhead` for tomorrow at 9 AM. Add a location. If you set an end time, choose one after the start.
- **Show Agenda**: Find `Meet at trailhead` under **Tomorrow**. The agenda covers seven days starting today. Use **Edit Event** to change the location if the event allows edits.
- **Show Today in Menu Bar**: Enable this command in Raycast and click the menu bar item before you leave. Check the count of overdue tasks and tasks due today. The menu lists up to ten tasks, overdue first, and shows today's next or ongoing timed event. Raycast schedules a refresh every ten minutes.

## Write in your journal

- **Append to Journal**: Enter `Reached the summit at noon` or run the command with text selected. **Added to Journal** confirms the new line in today's entry. MemryNote creates the entry if needed.
- **Open Journal**: Choose **Previous Day**, then **Append to Entry** to add a detail to yesterday's entry. **Go to Today** returns to the current local day.

## When to open MemryNote

Raycast writes to the local vault. A running copy of MemryNote shows a change the next time it fetches that data. Reopen the calendar to see new events. Task lists refresh after you change a task in the app or restart it. If the inbox or a link preview looks stale, restart MemryNote.

Use **Open in MemryNote** to edit existing note or journal text. Raycast can append text but can't replace those bodies. Refresh connected calendars in MemryNote. Raycast reads the last synced data and doesn't contact the calendar provider.

## Troubleshooting

| Message                                            | What to do                                                                                                                     |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **MemryNote is not installed**                     | Install the Mac app. If the message names **CLI Path**, correct or clear it.                                                   |
| **Update MemryNote to 2026.1215.0 or newer**       | Install the current Tauri build. Check whether **CLI Path** selects an older copy.                                             |
| **Open MemryNote and create or open a vault**      | No vault is registered. Create or open one in the app.                                                                         |
| **The Vault preference is not a MemryNote vault**  | Select the folder containing `.memry`, not `.memry` itself. Or clear **Vault** to use the default.                             |
| **Choose a vault**                                 | You have several vaults but no default. Set **Vault** in Raycast or choose a default in **MemryNote Settings > Command Line**. |
| **The Raycast browser extension is not available** | Install the browser extension or paste the URL into **Capture to Inbox**.                                                      |
| **Vault changed or unavailable. Entry not saved.** | Check the selected vault. Reopen **Open Journal** and confirm the day before appending.                                        |
