# Settings Reference

Every panel in memrynote Settings, in one searchable page. Open with <kbd>Cmd</kbd>+<kbd>,</kbd> or the Settings gear at the foot of the rail.

Settings opens inside the window, not over it: the workspace shows the selected page, and the sidebar panel swaps its vault tree for the settings list. Leave with the back arrow beside the **Settings** title, <kbd>Esc</kbd>, the gear again, or any page on the rail. Your tabs, open notes, and sidebar tree are exactly as you left them. If the sidebar was collapsed, it opens for the visit and collapses again on the way out.

The settings sidebar lists **Account** on its own, then three groups:

- **Workspace** — General, Appearance, Editor (with Templates below it), Shortcuts
- **Features** — Modules (on/off toggles; Journal, Tasks, Inbox and Calendar open as sub-pages with a back link, and <kbd>Esc</kbd> steps back), AI & Agents (Models, Agents, and Connect tabs, including Command Line)
- **Data** — Tags & Properties, Vault & Data, Import

### Searching settings

The search field at the top of the sidebar finds a setting by name, section, or description. While a query is typed the sidebar shows the matches, each with its location (for example _General › Language & region_). The first match opens immediately, scrolls into view, and is highlighted in the accent color.

- <kbd>↑</kbd> / <kbd>↓</kbd> move to another match and highlight it
- <kbd>Enter</kbd> focuses the highlighted setting's control
- <kbd>Esc</kbd> clears the search; a second <kbd>Esc</kbd> leaves Settings

Matching ignores case and punctuation, so `up-date` finds **Updates**.

<!-- screenshot: settings page with the settings list in the sidebar -->

---

## Account

### Identity

The signed-in email and current subscription plan. Read-only — sign in or out from the security group below.

### Sync

A toggle to enable or pause cloud sync, plus a status indicator and the time of the last successful sync.

On the free plan sync stays local-only, so the status shows **Local only** and this group swaps the
toggle for an upgrade card with an **Unlock Sync** button that opens the plan picker in your
browser.

**Auto-download attachments** is on by default: images, PDFs and other files from your other devices
download in the background as notes sync. Turn it off to save disk space and bandwidth. Then a file
downloads only when you open the note that holds it, or the file itself. The note shows
**Downloading this note's files…** while it waits. If a download fails, the note says why and
offers **Try again**. A file page shows the error with a retry button. Sync must be running for a
file to download. A note or file you open before sync runs, such as one restored at launch, downloads
its files on its own once sync starts. An open note also downloads a file that sync adds to it.
A file the sync server does not have yet is checked again when you open it the
next day, and a file the server no longer has shows that message with no retry button. To get
such a file back, add it again from a device that still has it.
Known limits: while the device is offline the message stays until it is back online,
and opening a journal day does not download its files.

When some notes have changes the server has not stored yet, the group adds **Notes with unsent
changes**. Expand it to see each note, why it is listed (**Text**, **Details**, **File not merged
yet**, or **Refused by the server**) and how long its changes have waited. See
[Has a note reached the server?](/user-guide/sync/conflict-health#has-a-note-reached-the-server).

### Billing

Shows the current sync plan, activation state, storage limit, max file size, synced vault limit, and
version-history window. **Upgrade** (labelled **Unlock Sync** on the free plan) opens the plan
picker at `memrynote.com/account/sync` in your browser — no separate web login needed — where you
choose a plan (Plus, Pro, or Believer) and billing frequency (monthly or yearly) before continuing
to Paddle checkout. When the payment goes through, the success page's **Open Memrynote** link
(`memry://billing/complete`) brings Memry to the front on Settings > Account; Memry checks the plan
with the sync server and starts sync without a restart. **Refresh status** asks the sync server to reconcile the latest Paddle transaction, and
**Manage billing** opens Paddle's hosted customer portal when the account has a Paddle customer id.
If Memry has no billing account for you yet, it says so; right after paying, choose **Refresh status**
and try again.

On an active monthly plan, Billing also offers **Switch to yearly**. The first click prices the
switch and shows the exact amount due today; the second confirms it. You do not cancel first and
you are not charged twice — Memry moves your existing subscription onto the yearly price and Paddle
credits the unused part of the current month against it. Plan changes that cost less (yearly back to
monthly, or Pro down to Plus) take effect at your next renewal instead of refunding today. Believer
is a one-time purchase, so it is not part of the switch flow.

If checkout succeeds before the webhook finishes, Billing shows **Activation pending**. Use
**Refresh status** after a moment, or contact the billing support email shown in the panel for
refunds, chargebacks, or manual help.

### Storage

The **Storage** figure at the top of the Account page shows how much synced storage your account
uses, as used of your plan's limit (for example `1.2 GB of 10 GB used`), above a thin bar split into
notes, attachments, CRDT data, and other. Hover a segment to see its category and size. The totals
come from the sync server and cover the encrypted data of every synced vault in your account, not
the size of the vault folder on this device. On the free plan the figure shows a dash. **Refresh
status** under Billing reloads it. [Vault → Storage Usage](#storage-usage) shows the same totals
with a legend and a refresh button.

### Devices

A list of devices that have been linked to your account. Rename or revoke from the device row menu.

### Security

- **Sign Out** — clears the session (with a confirmation dialog)

No setting shows your recovery phrase again. memrynote shows it only during setup, until you
confirm you saved it, so save it then.

The Account page footer links to the memrynote GitHub repository and issue tracker for starring the
project or sending product feedback.

---

## General

### Startup

**Launch at Login** auto-starts memrynote when you log in. Turning it on or off registers or removes one login item, and an item an older version of memrynote created is replaced, never duplicated:

- On **macOS** it is a login item you can see under System Settings → General → Login Items.
- On **Windows** it is one value named `MemryNote` under the current user's `Run` key.
- On **Linux** it is a `MemryNote.desktop` file in `~/.config/autostart`. Other files in that folder are left alone.

### Updates

The first row shows where updates stand, such as **Up to date · checked 2 min. ago** or **Version v2026-11-01 ready to install**, with one button for the next step: **Check now**, **Download Update** or **Restart to Install**. Two switches follow:

- **Automatically check for updates** — on by default. memrynote checks 10 seconds after its window opens, then every 4 hours.
- **Automatically download updates** — off by default. Turn it on and a release found by a check downloads in the background.

When an update waits on you, one more row says so in the same words as the gear: **Update available** with **Download**, **Update ready** with **Restart now**, or **Update failed**.

An update never takes the window. When one waits on you, the Settings gear at the foot of the rail gets a dot, and its label reads **Update available** or **Update ready**. Clicking the gear then opens a small panel instead of Settings. The panel shows the new version, the version you run, up to three lines of the release notes and **All changes**, which opens the full notes on GitHub in your browser. Its buttons depend on the state:

- **Download** and **Not now**, when the update is available but not downloaded.
- **Restart now** — quit and install immediately. The window shows **Installing v2026-11-01** while memrynote closes, then the installer replaces the app and opens the new version. Your tabs, scroll position, and cursor come back where they were.
- **On next quit** — close the panel and carry on. The update installs, without reopening memrynote, the next time you quit on your own. memrynote does not ask again, and there is no toast or reminder.

**Open settings** at the bottom of the panel opens Settings as the gear does otherwise. A **⋯** menu in the same panel holds the rarer choices: skip this version, turn off automatic updates, or copy your version details for a bug report.

A download you started shows a row with a progress line above the gear. One that memrynote started on its own stays silent.

After the restart, the new version's release notes open as one extra read-only tab in the background. Nothing you had open is replaced or taken over — close the tab and you are exactly where you left off. It is never saved to your vault or synced, so it does not come back after the next restart.

On macOS the app's Dock icon disappears while the installer swaps the app. If you open memrynote during those seconds, a small window says **Installing update…** and **Open MemryNote again in a moment**, then closes by itself. Open it again once the install is done.

If an install fails, memrynote opens on the version you already had and shows **MemryNote couldn't finish installing** with the version. Your vault is never involved — an update replaces the app, not your notes — so you keep working as before. The dialog offers **Download manually**, **Try again** and **Copy details**. Close it and an **Update failed** row with **Details** stays above the gear until an update installs. A check that fails because you are offline only puts its error in the first row of this section, with no dialog and no red row, and memrynote checks again 4 hours later or when you press **Check now**.

You can also run a check from the menu bar without opening Settings: **MemryNote → Check for Updates…** on macOS, **Help → Check for Updates…** on Windows and Linux. The result is reported as a toast. A copy of memrynote that the installer did not set up, such as a development build or the Linux `.deb` package, does not update itself: Settings shows **Available in packaged releases**, and the menu check says so in its toast. To update a `.deb` install, install the new `.deb` from the release page.

### Language & Region

- **Language** — UI locale dropdown, 32 languages
- **Text recognition** — the languages OCR reads in scanned PDFs, photos and screenshots, so search finds their words. English is built in and works offline. The other languages download once from Memry's server and stay on this device. While a language downloads the row shows its progress, and when a download fails it shows the reason and a **Retry** button. See [Text in PDFs and images](/user-guide/search#text-in-pdfs-and-images).
- **Clock Format** — 12-hour or 24-hour. Every time the app shows follows it, including reminder and snooze presets ("Tomorrow at 09:00"), task due times, calendar events, and version history.
- **Date Format** — how calendar dates display throughout the app (`MM/DD/YYYY`, `DD/MM/YYYY`, `YYYY-MM-DD`, or `DD.MM.YYYY`). This preference is per device and isn't synced.

On a brand-new install the app picks its starting language from your operating system, mapping
regional variants onto the closest supported locale (`de-AT` → German, `pt-BR` → Portuguese,
`zh-Hans` → Simplified Chinese) and falling back to English for anything unsupported. The detected
language is saved straight away, so it is a one-time guess you can override in this dropdown.
An existing install is never re-detected — if you already have a vault, your current language stays
put across updates.

Changing the language takes effect immediately, including the native application menu. A language
change made on another device applies as soon as it syncs, without a restart.

Dates, times, weekday and month names follow the selected language rather than the operating
system, so a Japanese interface shows Japanese weekdays even on an English system. Arabic and
Hebrew switch the interface to right-to-left.

The desktop app loads the active language bundle at startup and fetches another locale when the
language setting changes. English fallback messages remain available for errors before the selected
locale has finished loading.

### Tab Behavior

- **Open Pages in a New Tab** — off by default. Opening a page reuses the current tab instead of adding one, so browsing (or creating) a run of pages leaves a single tab behind; turn it on and every page you open gets its own tab. It was on by default in earlier versions: upgrading moves you to the new default once, unless you had turned the setting on or off yourself, in which case your choice is kept. It covers every sidebar row — notes, folders, projects, canvases, tags, bookmarks, and the top-level sections — plus new-note/new-canvas creation and following wiki links or backlinks inside a note. A pinned tab is never replaced — the page opens beside it — and explicit gestures always open a new tab whatever this is set to: **Open in New Tab** / **Open to the Side** from a row's context menu, middle-click (opens in the background), and ⌘/Ctrl-click on a section. Since the same release, **Open in New Tab** also works on the singleton sections (Home, Inbox, Journal, Calendar, Tasks, Graph): it opens a genuine second copy. The setting syncs across your devices.
- **Restore Session** — reopen the previous session's tabs on launch
- **Tab Close Button** — always visible, hover only, or active tab only

### Window Behavior

**Minimize to Tray** is off by default. Turn it on and closing the main window hides it to the system tray instead of closing it; memrynote keeps running and syncing. Click the tray icon to bring the window back, or use **Show memrynote** in the tray menu. The same menu has **Quit**, which exits for real.

Platform differences:

- On **Windows** the window leaves the taskbar while it is hidden. Left-click the tray icon to restore it, right-click for the menu.
- On **macOS** the icon appears in the menu bar. The app also stays in the Dock, so ⌘-Tab and the Dock icon still reach it. Left-click the menu bar icon to restore the window, right-click for the menu.
- On **Linux** the icon appears in the system tray if your desktop provides one. Use its menu, since click handling varies between desktops. A session with no system tray leaves the setting without effect and the window closes as usual, so the app can never end up hidden with no way to bring it back.

The setting syncs across your devices.

### System Notifications

memrynote shows reminders and a few alerts as system notifications. Clicking one brings the main window forward.

- On **macOS** the system asks for permission the first time. If you said no, turn **MemryNote** on in System Settings → Notifications.
- On **Windows** the name and icon on the notification come from the app's Start Menu shortcut, which the installer creates. A copy of the program run without that shortcut shows no notification, or one headed by a raw identifier instead of MemryNote.
- On **Linux** a notification service has to be running (a desktop shell such as GNOME or KDE Plasma provides one, and so do `xfce4-notifyd` and `dunst`). Without one nothing is shown. Some services, such as the XFCE one, show the click as a small button on the notification instead of making the whole notification clickable.

**Send test** in the reminder settings fires one right away to check all of this.

### Sticky

How the [Sticky](/user-guide/sticky) opens. **New stickies send as** picks the kind a blank sticky starts on (the last one you used, or always Note, Task or Journal). **Tuck to** picks the screen edge for the drafts tab. The sticky follows your theme and accent color from [Appearance](#appearance). These settings stay on this device.

### File Creation

**Create in Selected Folder** routes new notes into whichever folder is currently selected in the sidebar.

**Default Location for New Notes** names the folder an unplaced new note goes to — a note created
with no folder in mind, such as from a quick capture. Leave it empty to use the vault root.
Notes sent from the [Sticky](/user-guide/sticky) always go to the `Sticky` folder instead.

It only affects where a new note is written. It is not a root:

- The sidebar keeps showing your whole vault. A folder named here appears as an ordinary folder
  alongside the others; nothing is hidden or re-parented.
- Creating a note inside a folder puts it in that folder, not inside the default one.
- Every folder stays browsable. Folder View, moves, drag-and-drop, and folder paths on the sync
  wire are all relative to the vault root regardless of this setting.

Wherever the note lands, the sidebar opens that folder and scrolls the new note into view — see
[Creating a Note](/user-guide/notes/editing#creating-a-note).

### Privacy

**Telemetry** opts in or out of anonymous usage analytics. On by default in the installed app, so
turn it off here if you don't want it. The same switch also stops redacted warning and error log
lines from being sent. Only enum-like event metadata is sent — never note content, search text,
tag names, or file paths.

**Automatically Send Error Reports** controls what happens when an error screen appears. On by
default: Memry sends a redacted diagnostic report (technical logs only, never note content) in the
background. Turn it off to be asked each time instead — the error screen then shows a **Send
diagnostic report** button that opens the consent dialog first.

### Widgets on iPhone

**Show Content in Widgets**, in **Settings → General** on iPhone and iPad, is on by default. Turned
off, Memry stores no titles or excerpts outside your vault for its widgets, the widgets show counts
only, and the Live Activity reads "Event" with its times. It is kept on the device. See
[Widgets on iPhone](/user-guide/iphone-widgets#what-widgets-store-outside-the-vault).

---

## Send Feedback

The speech-bubble button at the foot of the rail, above Settings, opens a feedback dialog. The
message is required; everything else is optional. Submissions are emailed to the team, and the
dialog lists exactly what is sent so nothing is collected out of sight:

- **Your message**, exactly as written
- **Your email**, only if you add it — when you are signed in your account email is used
  automatically. It is set as the Reply-To on the email so the team can reply to you, and is used
  for nothing else. Leave it out and the feedback arrives anonymously.
- **App version and operating system**
- **Your plan** (free, Plus, Pro or Believer) when you are signed in. The plan is read from your
  account on the server rather than sent by the app; signed-out feedback carries no plan.

Note content, titles, tags and file paths are never included.

The team's email also shows the account email and user id (read from your sign-in on the server,
not sent by the app), and the time the feedback arrived, in UTC.

### On iPhone and iPad

The iPhone app sends feedback through the same form. Open **Settings → General → Send feedback**
or **Settings → About → Send feedback**. While a vault is setting up for the first time, the
**Send feedback** button under the progress bar opens the same form.

On top of what the desktop dialog sends, the iPhone form adds the app build number, the iOS version
and the device model (such as `iPhone17,3`), and offers one more item:

- **Diagnostic logs**, only when you turn on **Attach diagnostic logs**. It is off every time the
  form opens. **Preview logs** shows the exact text that would be attached. The log is the app's
  own record of what it did over recent launches: event names, counts, durations, HTTP status
  codes and error codes. It never holds note text, titles, keys, tokens or your recovery phrase,
  because the app's logger only accepts fixed messages and numbers. The phone keeps at most about
  400 KB of it and drops the oldest lines first. The logs arrive as a text file attached to the
  team's email.

---

## Join the iPhone Beta

The iPhone app is in beta on TestFlight. Enter your email and Apple sends you a TestFlight invite.
Use the email of the Apple ID on your iPhone. You can join from three places:

- A one-time announcement that opens on launch. Close it and it does not come back.
- The **iPhone beta is live** card at the bottom of the Settings sidebar, on every settings page.
  After you join it shows where the invite went, and **Send again** lets you use another address.
- **Join TestFlight** in the Help and feedback menu at the foot of the rail.

What is sent when you join:

- **Your email**, to add you to the TestFlight group and to the iPhone beta mailing list for launch
  news. You can unsubscribe from the list at any time.
- **App version and operating system**, and which of the three places you joined from.
- **An anonymous install ID**, only while usage analytics is on. The server stores a one-way hash
  of it next to your email on the mailing list, and analytics records that this install joined.
  Analytics never receives your email.

Once Apple's email arrives, install TestFlight from the App Store, open the invite on your iPhone,
and sign in to memrynote on the phone.

---

## Templates

### Built-in Templates

memrynote-provided templates. Read-only; duplicate to make an editable copy.

### My Templates

Custom templates you've made. Edit, duplicate, or delete from each row's ⋯ menu.

Clicking a row — built-in or custom — opens it in the [template editor](/user-guide/templates) tab and closes Settings. The **New Template** button in the header opens an empty one.

---

## Editor

### Layout

**Width** sets the default writing column for every note and journal page — **Normal** (a comfortable reading column) or **Full width** (edge to edge). Individual notes can override this from the note's ⋮ menu (**Full width**), and the Journal has its own **Full width** toggle in its ⋮ menu — both override the global default.

### Toolbar

**Sticky / Floating** controls whether the formatting toolbar stays pinned to the top or floats above selections.

### Spelling

**Check Spelling** underlines misspelled words in notes and journals. It is **off by default**; turn it on to see squiggles as you write. Correcting a flagged word happens from the editor's context menu — see [Spell Check](/user-guide/notes/editing#spell-check).

### Attachments

**Show new PDFs as** sets how a PDF you add to a note first appears: **Embedded** (the inline viewer, the default) or **File name** (a link). It only sets the starting point. The `/pdf` picker offers the choice each time, and any PDF can be switched from its `⋯` menu. The setting syncs to your other devices; a device on an older version of memrynote ignores it. See [Showing a PDF as a Link](/user-guide/notes/attachments#showing-a-pdf-as-a-link).

### Checklists

**Turn checklist items into tasks** is **on by default**: a checklist item you type, or one a note opens with, becomes a task. Turn it off to keep every checklist item a plain checkbox. You can still make one a task by right-clicking its checkbox or with **Turn into > Task** from the block menu, and a checkbox indented under a task still becomes its subtask. Turning it off changes no task you already have. The setting syncs to your other devices; a device on an older version of memrynote keeps turning checkboxes into tasks. See [Keeping a Checkbox a Checkbox](/user-guide/tasks/capturing#keeping-a-checkbox-a-checkbox).

**Turn checklist items in agent writes into tasks** is **off by default**: a checkbox line an AI agent writes into a note, journal entry or template stays a plain checkbox, and so does one in a template the agent applies, an inbox item it turns into a note or a file it imports, and agents create tasks with their task tools. Turn it on and the agent's checklist items become tasks: the note and journal tools convert them as they write and list each task they created in the reply. A write through `vault_desktop_write` leaves its checklist items for the editor to convert when the note opens, so its reply does not list them. Checkbox lines that were in the note before the agent's edit are left as they were. The setting syncs to your other devices. See [Checkboxes in agent writes](/user-guide/ai/agent-mcp#checkboxes-in-agent-writes).

---

## Journal

### Location & Format

**Journal Folder** is where daily notes are stored. **Date Format** sets their filename; **Preview** shows today's resulting path, and the info icon next to the field lists the tokens with today's date rendered through each. Supported tokens:

| Token          | Output              |
| -------------- | ------------------- |
| `YYYY` / `YY`  | `2026` / `26`       |
| `MMMM` / `MMM` | `September` / `Sep` |
| `MM` / `M`     | `09` / `9`          |
| `DD` / `D`     | `05` / `5`          |
| `dddd` / `ddd` | `Saturday` / `Sat`  |

Everything else is kept as-is, so `YYYY-MM-DD dddd` gives `2026-09-26 Saturday.md`. A `/` starts a subfolder: `YYYY/MMMM/YYYY-MM-DD` files each day under its year and month, as `2026/September/2026-09-26.md` inside the journal folder. When a field appears more than once, every copy has to agree, so `2026/August/2026-09-26.md` is a regular note. Weekday and month names are always English, whatever the app language, so filenames keep matching after a language change. A file only counts as a journal entry if its name matches the format; one whose weekday doesn't match its date (`2026-09-26 Friday.md`) stays a regular note. Changing the format renames the existing entries in the journal folder to match, so `2026-09-25.md` becomes `2026-09-25 Friday.md` and stays in your Journal. Only the filename changes: contents and sync are untouched, and other devices keep their own format. A file is never overwritten: if its new name is already taken it keeps its old name and shows up as a regular note. A format that leaves out the year, month or day renames nothing. Wiki links that point at an entry by its old filename are not rewritten. Switching between a flat format and one with subfolders moves the entries between folders the same way, and folders left empty by the move are removed.

**Show in sidebar** lists the journal folder, its subfolders and its entries in the notes tree. It's off by default, which keeps the journal folder out of the tree as before. A journal entry in the tree opens its day in the Journal and has no template, icon or bookmark actions. Moving an entry out of the journal folder, renaming it off the date format, or moving a date-named note into the folder asks first: the entry stops (or starts) being a journal entry, and on your other devices the old item is deleted and a new one appears in its place. Deleting a folder that holds the journal folder warns that every entry in it goes too.

The journal setting follows the folder. Renaming or moving the journal folder (or a folder above it) in the sidebar updates **Journal Folder** to the new place, and so does a rename in Finder, Explorer or another app, as long as the old folder is gone and the entries kept their paths inside it. Entries keep their identity and nothing is re-synced.

### Default Template

Pick the template seeded into new journal entries.

### Sidebar Visibility

Show or hide journal sidebar panes:

- **Show Schedule** — calendar / events for the date
- **Show Tasks** — tasks due that day

### Footer

**Show Stats Footer** displays writing statistics (word, character, and entry counts).

---

## Tasks

### Defaults

- **Default Project** — which project new tasks are assigned to
- **Default Sort Order** — manual, due date, priority, or created date
- **Default View** — which scope the Tasks page opens on (All, Today, Tomorrow, or Next 7 days). Defaults to All.

### Subtasks

**Subtasks inside subtasks** — on by default: a subtask can have subtasks of its own, at any depth. Turn it off to keep subtasks one level deep. It applies to this device only. Devices running an older version of memrynote show only the first level of subtasks until they update; nothing is lost, the deeper tasks reappear once they do. See [Subtasks at any depth](/user-guide/tasks/subtasks-recurrence#subtasks-at-any-depth).

### Inbox

**Stale Inbox Days** — number of days a task can sit in the inbox before being flagged stale (1–90).

**Images** — how an image lands in a note you file it to. _Embed in the note_ keeps it inside the note and out of the sidebar; _File in the sidebar_ moves the file into the folder you pick and links to it. **Ask every time** turns the prompt in the filing panel back on after you have answered it once. See [Processing the Inbox](/user-guide/inbox/triage#filing-an-image-into-a-note).

---

## Calendar

### Google Calendar

Link a Google account to show external events alongside vault events on the [Calendar](/user-guide/calendar). Status and source pickers appear here.

**Add account** links a second (or third) Google account. Each account is listed with its own calendars and its own Disconnect. Tick the calendars you want in memrynote — unticking one [removes its events](/user-guide/calendar#multiple-accounts-and-calendars).

**Show memrynote events in Google Calendar** controls sync direction. Leave it on for two-way sync, or turn it off for [one-way (inbound only)](/user-guide/calendar#sync-direction) — Google events still appear in memrynote, but memrynote events are not pushed to Google.

### Subscribed Calendars

Paste a calendar's shared link (ICS or `webcal://`) and press **Subscribe** to add it to the [Calendar](/user-guide/calendar#subscribed-calendars) as a read-only calendar. A plain `http://` link gets a warning that it travels unencrypted. **Where do I find the link?** lists the steps for Proton, iCloud, Outlook, Fastmail, Notion Calendar, and public schedules. Each subscription shows its host, when it last updated, and why the last update failed, with **Rename**, **Refresh**, and **Remove** buttons; the dot in front of its name sets its color.

Once you have a subscription, **Let AI read these events** decides whether the AI assistant can read your subscribed calendars. It is separate from the Google switch: allowing Google does not allow subscribed calendars. See [AI access per calendar service](/user-guide/calendar#ai-access-is-asked-per-calendar-service).

### This Mac (macOS)

On a Mac, **This Mac** shows the calendars the built-in Calendar app already has, read-only and without signing in. **Allow calendar access** is the only thing that shows the macOS permission question. Calendars are grouped by the account Calendar files them under; tick the ones you want. If access was denied or later turned off, the section says why, with **Open System Settings** and **Check again**. These calendars stay on this Mac and never sync. See [macOS Calendar](/user-guide/calendar#macos-calendar-this-mac). Windows and Linux don't list this section.

### Other Calendar Services

Settings → Calendar has one section per calendar service memrynote supports on your operating system. A service that does not exist on your system is not listed at all. Each section shows only what that service can do:

- A service memrynote can only read shows a **Read-only** badge and has no switch for writing memrynote events to it.
- A service without instant change notifications says how often memrynote checks it for changes.
- A service that allows several accounts lists them, each with its own **Disconnect**, and has **Add account**.
- **Let AI read these events** is asked per service, as described above.

### Week Start

**Week Start** — Sunday or Monday. Sets the first day of the week everywhere in memrynote: the Calendar month, year, and mini views, the sidebar mini-calendar, task date pickers, task week filters, and relative date labels.

### Day Cell Click Behavior

- **Default Day Cell Click** — clicking a date opens the journal entry or the calendar view
- **Calendar Page Override** — same behavior, overridable for the calendar page specifically

### Live Activity on iPhone

**Live Activity for the next event**, in the iPhone Calendar tab's menu under **Calendar settings**,
is off by default. On, your next timed event today shows on the Lock Screen and in the Dynamic
Island. **Starts** sets the lead time: 5, 15 or 30 minutes before the event. Both are kept on the
device, and iPad doesn't show them. See [The Live Activity](/user-guide/iphone-widgets#the-live-activity).

### What syncs between your devices

These calendar settings follow you to your other devices, including the iPhone app: **Week Start**, **Show notes on calendar**, the default calendar for new events, each service's **Show memrynote events in …** switch, **Let AI read these events**, and whether Google's first-run calendar picker was answered. A change on one device shows on the others after their next sync.

These stay on the device where you set them: **Day Cell Click Behavior**, This Mac / This iPhone calendars, which date properties show on the calendar, and every sign-in. Google, CalDAV, and subscribed-calendar credentials never leave the device, so a second device signs in to the same account itself.

---

## Features

On/off toggles for the optional parts of memrynote: Home, Inbox, Journal, Tasks, Calendar, Graph and Canvas. Turning a module off hides it from the rail, the shortcuts and the command palette; its data stays in the vault. The toggles sync, so a module you turn off on one device is off on your other devices too. First-run setup asks for the same choices in its **Modules** step.

- **Canvas** — enables the spatial canvas surface and its sidebar section. On by default. See [Canvas Overview](./canvas/overview.md).

---

## Appearance

### Color Mode

System (follow OS), Light, or Dark, shown as small window previews painted in the current theme and colors.

### Theme

**Memrynote** is the built-in theme, white in light mode. **Warm**, at the bottom of the list, is the paper-toned light palette that used to be the Warm color mode; both share the same dark mode. **Memrynote themes** lists fifteen well-known editor themes: Ayu, Catppuccin, Dracula, Everforest, GitHub, Gruvbox, Kanagawa, Material, Monokai, Night Owl, Nord, One, Rosé Pine, Solarized, and Tokyo Night. Each has a light and a dark variant, and the color mode picks between them.

Updating from a version without themes keeps the look you had: a vault on the Warm or System mode opens on the Warm theme, and one on White or Dark opens on Memrynote.

Picking a theme takes its whole look: background and text overrides are cleared and the accent goes back to the theme's. The two buttons next to the picker copy the current look to the clipboard as JSON and import one from it, so a look can be shared as text.

### Accent, Background, Foreground

- **Accent:** a theme's own accent (**Theme**), one of eight presets (indigo, amber, emerald, red, violet, cyan, pink, orange), or any `#RRGGBB` typed into the field (**Custom**). Orange is the default for the Memrynote palette.
- **Background** and **Foreground** override the theme's canvas and text color. They apply to the mode on screen and are stored per mode: light (Warm and White share it) and dark. A dark background picked at night therefore never ends up under a light theme's text when the OS switches to light. The reset arrow goes back to the theme's color.

All of these sync to your other devices. A device on an older version keeps the Memrynote palette.

### Font

The interface font family, described under Typography below.

### Advanced

Collapsed by default; **Reset to default** puts every option in it back.

- **Font size** and **Zoom**, described below.
- **Reduce motion:** System follows the OS setting; On turns animations off regardless of it.
- **Use pointer cursors:** show a hand cursor over every button and menu item, not only links.
- **Font smoothing:** grayscale anti-aliasing, which makes text thinner on macOS.

Reduce motion, pointer cursors, and font smoothing are per-device, like zoom, and do not sync.

### Typography

- **Font Size** — A `−` / `+` stepper from 12px to 24px in 1px steps, default 16px, with the current size shown between the two buttons. Sets the base interface size; the whole app and note editor text scale with it, live on every step. The reset button next to the stepper puts it back to 16px. It is a stepper rather than a slider for the same reason Zoom is, below: resizing the text reflows the settings page under the pointer. Older versions of the app offered Small / Medium / Large only; those land on 14px, 16px and 20px respectively, and a device still on an older version follows your choice to the nearest of the three.
- **Font Family** — One searchable picker with two sections. **Built-in** holds the fonts memrynote ships with: System, Sans-Serif, Serif, Monospace, Gelasio, Geist and Inter. **Installed on this computer** lists every font family found on your machine, on macOS, Windows and Linux alike. Every row is drawn in the font it names, so you can see a typeface before you pick it, and the closed row previews your current choice the same way.

  The list is capped to a readable height and scrolls, so a machine with hundreds of families stays navigable. Type in the search box to narrow it. Picking a font applies it to the interface immediately, including note titles and note text.

  Like the rest of Appearance, this setting syncs to your other devices. A font that only one device has installed still falls back gracefully on the others: that device keeps rendering its own family instead, and the picker marks the row as not installed. If memrynote cannot read your installed fonts at all, the built-in presets stay available and the picker says so.

  Custom Font used to be a separate text field where you typed a font name. It is gone; the name you had saved is preserved and appears as your selection in the picker.

### Zoom

**Zoom Level** — A `−` / `+` stepper running from 50% to 200% in 10% steps, default 100%, with the current level shown between the two buttons. It scales the entire interface, not just text: icons, spacing, images and note content all grow and shrink together. The reset button next to the stepper puts it back to 100%.

It is a stepper rather than a slider on purpose. Zooming rescales the settings page itself, so a slider track would shift out from under the pointer mid-drag and the value would be almost impossible to land on.

`Cmd/Ctrl` `+` and `Cmd/Ctrl` `-` step the zoom, and `Cmd/Ctrl` `0` returns to 100%, including while you are typing in a note. The View menu carries the same three commands. All of them update the reading in Settings, because they change the same saved value.

Zoom is the one Appearance setting that does **not** sync to your other devices, and that is deliberate: it compensates for the physical screen you are looking at, so a 27-inch desktop and a 13-inch laptop each keep their own level. It persists across restarts on the device where you set it.

---

## Keyboard Shortcuts

### Global Capture

Set a system-wide hotkey that opens quick capture from any app. No extra system permission is needed, including Accessibility on macOS.

Until you set one, the built-in hotkey `Cmd`/`Ctrl` + `Shift` + `Space` opens quick capture. memrynote releases it once your own hotkey registers.

On **Linux with a Wayland session** the desktop gives apps no way to register a system-wide hotkey, so Global Capture cannot be set there: every combination is refused with "can't be used as a global shortcut", and nothing else changes. Under X11 the hotkey works as on the other systems. To check which session you have, run `echo $XDG_SESSION_TYPE`.

If another app already holds the combination you press, the Global Capture row says so, nothing is saved, and your previous hotkey keeps working. The row also tells you when another app holds the built-in hotkey at launch, or when a saved hotkey cannot be used as a global shortcut. macOS does not report conflicts with other apps, so on a Mac a conflicting hotkey can register and still fire in the other app.

### Sticky Shortcut

Set a system-wide hotkey that opens the [Sticky](/user-guide/sticky) from any app while memrynote is running and a vault is open. It starts as `Cmd`/`Ctrl` + `Shift` + `M`; clear it with the trash button to turn it off.

As with Global Capture, if another app already holds the combination you press, the Sticky row says so, nothing is saved, and your previous hotkey keeps working.

### Shortcut List

Searchable, grouped by category (Navigation, Tabs, Editor, View). Click any row to capture a new binding; it takes effect immediately, without a restart. Custom bindings show a badge.

Editor rows (Bold, Italic, Underline) are read-only — those keys are handled by the note editor itself.

### Reset All

Appears only if you've customized shortcuts. Restores defaults.

For the full default list see [Keyboard Shortcuts](/user-guide/keyboard-shortcuts).

---

## AI

### Enable

A master toggle for AI features. Off by default — memrynote never reaches out to AI services until you turn this on.
When off, memrynote also hides AI entry points in the app: inline editor AI, Agent Chat in the right
sidebar, AI tag/folder/note suggestions, voice recording/transcription controls, and
quick-capture voice capture.

### Voice Transcription

- **Provider** — local TinyASR (private) or OpenAI Whisper API
- **Voice transcription** — choose a language pack to download. TinyASR detects the language from installed packs.
- **Spoken language** — optional language hint for OpenAI
- **OpenAI API Key** — password field, only shown for the OpenAI provider

### Embedding Model

- Status: not downloaded, downloaded, loading, or loaded. The model unloads from memory a short while after the last embedding, so a downloaded model reads **Downloaded** until it is used again
- Dimensions and current embedding count
- **Download & Load Model** button before the first download, **Load Model** once the model is on disk
- **Rebuild Index** — re-embed all notes; shows progress

### AI Inline

Inline editor AI menu (grammar, tone, length, custom prompt).

- **Enable** — toggle on/off
- **Provider** — Ollama (local), OpenAI, Anthropic, Google Gemini, or Custom (OpenAI-compatible)
- **Model** — presets per provider; Custom takes a typed model ID with suggestions from the endpoint
- **API Key** — required for OpenAI / Anthropic / Google Gemini, optional for Custom
- **Base URL** — defaults to `http://localhost:11434/v1` for Ollama; required for Custom
- **Test Connection** — verifies URL + key

### Agent Permissions

Agent Chat backend and permission settings are now collapsed inside the AI Assistant page. These are
machine-local and are not synced between devices.

- **Default Access** — starts each new Agent turn in **Vault only** or **Computer access**
- **Confirm Actions** — **Ask before changes** is the default: every vault write pauses and shows
  what it would change before it lands. **Always allow** accepts writes without a preview.
  [Locked](/user-guide/notes/read-only-locks) notes and folders stay read-only in both modes: the
  agent gets a refusal it can report, and nothing is written
- **Always allowed** — tools you granted a standing approval for in this vault, each with a
  **Revoke**. Grants are made from an approval card and never cover deletes. Note and journal
  edits always ask, so an older grant for them is listed as ignored
- **Clear agent memory** — after a confirmation, deletes what agents saved about this vault in its
  agent folder, including Claude Code's project memory for that folder. Notes and chat history stay
- **Preset** — Ollama, LM Studio, llama.cpp, or Custom
- **Base URL** — OpenAI-compatible endpoint, such as `http://localhost:11434/v1`
- **Model** — choose from `/v1/models` when available or type a model manually
- **API Key** — optional, stored in the OS keychain
- **Thinking** — **Default** or **Off**; Off asks DeepSeek-style models to skip thinking. Hidden for
  the Ollama preset
- **Test Connection** — checks the endpoint and selected model
- **Probe Tools** — verifies tool-call emission and tool-result continuation before vault tools are enabled, and forces a fresh check when the cached verdict is stale

The Agent Chat prompt bar can override access for one turn and can enable web search when the active
backend supports it. Vault-only turns keep the CLI backend constrained to memrynote tools; computer
access turns grant broader local CLI access for that turn.

The built-in model connection always runs with vault tools only. Computer access and web search
apply to the CLI backends (Claude, Codex, Antigravity); with a local or custom model selected, both
show as unavailable in the prompt bar and the saved default is left as it is.

Loopback endpoints are treated as local. Custom non-loopback endpoints require an explicit
not-fully-local acknowledgement because prompts and tool results are sent to that server.

### Agent MCP

Local MCP server controls are also collapsed inside AI Assistant for external desktop AI clients.

- **Server URL** — localhost endpoint, ending in `/mcp`, copied into an MCP client
- **Bearer Token** — per-launch in-memory token copied as an authorization header
- **Rotate Token** — immediately invalidates the previous token
- **Registered Tools** — count of exposed vault tools
- **Client config** — copies a ready-to-paste setup with the current URL and token filled in:
  **Claude Desktop** copies the `claude_desktop_config.json` entry that bridges through
  `mcp-remote`, and **Claude Code** copies the `claude mcp add` command. See
  [Agent Backends](/user-guide/ai/agent-backends#read-through-the-mcp-server).

The URL and token change when memrynote restarts, switches vault, or rotates the token, so copy the
config again and restart the client after any of those.

Agent Chat backends use this same server for vault tools. Read tools do not prompt. Create, update
and delete tools require active Agent Chat context and, by default, pause for inline approval with a
preview of the change. Setting **Confirm Actions** to **Always allow** accepts them automatically
and shows them as collapsed tool rows instead; a write to a locked note or folder is still refused.
Plain external clients can use read tools, but
context-free writes are denied. See [Agent MCP Server](/user-guide/ai/agent-mcp).

---

## Vault

### Storage Usage

Total usage vs. quota with a stacked bar by category (notes, attachments, CRDT, other). Refresh recomputes.

### Vaults in your account

Every vault synced to your account, with its local path or an "not on this device" hint, and a **Delete** button that removes the synced copy from Memry's servers without touching the files on disk. The vault you currently have open is marked and cannot be deleted.

If the vault open on this device is **not** one of them, the section says so at the top. That vault is refused by sync — on a paid plan every attempt fails with the vault limit, because the extra vault has no slot. This usually happens when a second computer signs in and opens a new folder instead of the account's vault. The warning offers the way back: **Open account vault** when that vault already exists on this device, or **Download account vault** when it lives only in the cloud. Raising your plan's vault limit is the alternative if you genuinely want both vaults synced.

### Location

The vault path on disk. **Reveal** opens it in Finder / Explorer.

### Activity

A record of what happened to files that entered or left the vault without going through the editor: files you put in or removed from the vault folder, what each import brought in, and anything Memry skipped or could not handle. See [Vault Activity](./import.md#vault-activity) for what is recorded.

- **Keep for** — 7, 30 (default), or 90 days. Older entries are dropped.
- **All / Skipped and failed** — switch between every entry and only the ones that need a look.
- **Show log file** — reveals `.memry/activity.jsonl`, the same entries as plain JSON lines.
- **Clear** — removes every entry after a confirmation. Your files are not touched.

The log is kept on this device only and is never synced.

---

## Tags

A tag manager listing every tag with its usage count. Rename, recolor, or delete tags globally — changes propagate across all notes.

---

## Properties

A property manager for custom note fields. Supported types:

- Text
- Number (where applicable)
- Date
- Select (single-pick, with colored options)
- Multi-select
- Checkbox
- Status (for project workflows)

Every property your notes use is listed with its type and the number of notes that use it. Open a
property to see those notes and jump to one. A warning marks a property where some notes hold a
value that does not match its type, such as `rating: good` under a Number property, and the list
names those notes.

Create, rename, recolor, and reorder property options. Select, Multi-select, and Status properties
can be deleted here. Other types cannot: their values live in each note's frontmatter, and a
note that still uses one would bring it straight back.

---

## Storage Keys & Contracts

Settings persist via Zod schemas in `packages/contracts/settings-schemas.ts`. Notable keys:

- General: `theme`, `fontSize`, `fontFamily`, `accentColor`, `colorTheme`, `useThemeAccent`, `backgroundLight`, `foregroundLight`, `backgroundDark`, `foregroundDark`, `reduceMotion`, `pointerCursors`, `fontSmoothing`, `startOnBoot`, `language`, `clockFormat`, `dateFormat`, `createInSelectedFolder`, `openPagesInNewTab`
- Editor: `width`, `toolbarMode`, `spellCheck`, `convertChecklistsToTasks`, `convertAgentChecklistsToTasks`
- Tasks: `defaultProjectId`, `defaultSortOrder`, `staleInboxDays`
- Calendar: `dayCellClickBehavior`, `calendarPageClickOverride`, `weekStartDay`
- AI: `enabled`, `provider`, `model`
- Voice Transcription: `provider`, `memoNameMode`, `language`
- Keyboard Shortcuts: `overrides` (keybinding map), `globalCapture`
