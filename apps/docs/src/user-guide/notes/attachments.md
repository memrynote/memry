# Attachments

Drop files onto a note to attach them. PDFs preview inline, audio and video files render with
playback controls, HTML files run inline, and other file types appear as download blocks.

<!-- screenshot: PDF preview block inside a note -->

## Adding Files

Three ways:

- **Drag from your OS file manager** — drop a file onto the editor at the position you want it. The file is **copied** into the vault attachments directory (`<vault>/attachments/`), so the original on your filesystem can be moved or deleted without breaking the note.
- **Drag from the sidebar** — drag a file item (PDF, image, audio, …) from the left sidebar onto a note. This **embeds it by reference** using the item's own vault path, so no second copy is made.
- **Slash menu** — `/image`, `/media`, `/pdf`, `/html` and `/file` all open the same attachment picker, narrowed to the kind you asked for.

### The attachment picker

Every attachment command opens one picker, and it offers both routes in one
list:

- **Upload from your computer** — the first row. Opens your system's file dialog,
  filtered to the kind the command named, and **copies** the file into the vault.
- **A file the vault already has** — every attachment in the vault, with the note
  each one is stored under. Picking one embeds it **by reference**, so the same
  PDF can sit in two notes without a second copy.

Type to search both the file names and the notes they belong to; `↑` / `↓` move,
`↵` inserts, `esc` closes.

For `/pdf`, a **Show as** switch at the bottom of the picker chooses **Embedded** (the inline viewer) or **Link** (the file name alone). It starts on your default from [Settings > Editor](/user-guide/settings#attachments). A PDF you drop onto a note (from your file manager, another app or the sidebar) or paste from the clipboard lands with that default and opens a small **Show as** menu at the block, like the one a pasted link gets. Pick **Link** or **Embedded** with the mouse or `↑` / `↓` and `↵`; `esc`, a click elsewhere or typing on keeps the default.

While you drag over a note, a line marks where the file will land, and dropping inserts it exactly there. The line follows the cursor once per frame instead of on every pointer event, so dragging over a long note stays smooth.

A file with no bytes is not attached. MemryNote says "This file is empty, so it was not attached" and writes nothing to the vault. On Windows this can happen when you paste an image: if the clipboard cannot be read at that moment, for example while another app still holds it, the paste arrives as an image with no bytes. Copy the image again and paste it.

When a file you paste or drop can't be attached, for example because it is empty, too large or of a type MemryNote doesn't take, a notification says why and the note stays as it was. The block the file would have filled is taken out again rather than left behind as an empty image that reads "Loading...".

### Copying blocks between notes and vaults

Copy an image, file, PDF, audio or video block and paste it into another note, and it keeps showing its file. Within one vault the pasted block points at the same file, wherever the two notes sit, and nothing is duplicated. Pasted into a note in another vault, the file is copied into that note's attachments folder, so it loads there and syncs with that vault. If the file is gone from the vault it was copied from, or can't be copied, a notification says so and the block is left out of the paste.

## File Block

Each attachment renders as a block with:

- The file name
- File size
- Type icon
- A download button
- A `⋯` menu with the file's actions (below)

### Finding the Original File

Every attachment block — the file card, the audio player, and the inline PDF preview — carries the same menu. Open it from the `⋯` button that appears on hover, or by right-clicking the block:

- **Reveal in Finder** — show the stored file in your OS file manager. On Windows the item reads **Show in Explorer**, on Linux **Show in file manager**; this guide calls it **Reveal in Finder** throughout.
- **Open in default app** — hand the file to whatever your OS opens that type with
- **Copy path** — put the file's absolute on-disk path on the clipboard
- **Rename…** — give the file a better name, on disk and on your other devices

The menu's header shows the **original filename** and the name the file is **stored as** on disk. Attachments are saved under `<vault>/attachments/<note-id>/` with a short random prefix (`k3f9x2-report.pdf`), so this menu is the way to find or forward the original file without hunting through the vault by hand.

If the file hasn't synced to this device yet, the menu still shows both names, but the actions stay disabled until the download lands.

Image blocks get the same menu too: hovering the image floats the `⋯` button over its top corner, and a right-click on the image opens the menu directly.

### Showing a PDF as a Link

Twenty embedded PDFs make a long note. A PDF block can instead show just its file name, with the type icon and the `⋯` menu beside it. Click the name to open the file in your default app.

Switch a PDF between the two from its `⋯` menu or right-click menu: **Show as link** turns the viewer into the file name, and **Show embedded** turns it back. The choice is saved in the note's Markdown as a `"display":"link"` entry in the PDF's `<!-- file:{…} -->` line, so it syncs and survives a round trip. An embedded PDF has no `display` entry, so notes written by older versions open exactly as before. A device on an older version of MemryNote ignores the entry and shows the viewer.

### Renaming an Attachment

Files arrive with the name whatever produced them chose — `scan_0031.pdf`, `IMG_4471.png`. **Rename…** in the block menu fixes that for good: type a new name and MemryNote renames the file **on disk**, updates the block, and carries the rename to your other devices.

Two things stay as they are, on purpose:

- **The extension.** A `.pdf` stays a `.pdf`, so the block keeps rendering it as one. The dialog shows the extension next to the field rather than letting you edit it.
- **The 6-character prefix.** `k3f9x2-scan.pdf` becomes `k3f9x2-invoice.pdf`. That prefix is what keeps two files with the same name apart, and what lets every other device recognise the file it already has as the one that was renamed.

If the name you type is already taken inside that note's attachments folder, the file gets a `-2` (then `-3`, …) rather than overwriting anything.

**Across devices**, nothing is re-uploaded — only the note travels. Each device renames its own copy of the file when the note's change arrives, so the file ends up with the same name everywhere, and the embed keeps working the whole time. A device that has not downloaded the file yet renames it as soon as it does. A device running an older build keeps showing the file correctly through the self-heal described below; it just keeps the old name on its own disk until it updates.

A file renamed **outside** the app is a different case and is left alone — see below.

### The Attachments Panel

The note menu (`⋯` in the note toolbar) has an **Attachments…** entry that lists every file stored under the note's own attachments folder in one place — no hunting block by block. Each row shows the **original filename** (when a block in the note still references the file), the name it is **stored as** on disk, and its size, with **Reveal in Finder** and **Open in default app** buttons per row.

A row without an original name is a file no block references anymore — still safe in the folder, just not embedded in the note.

### Renamed on Disk? It Heals Itself

The attachments folder is yours to look at, and files in it sometimes get renamed from outside the app — a cleanup in Finder, another tool touching the vault. That used to break the block forever, since nothing watches that folder.

Now a missing file **heals at load time**: MemryNote looks for the renamed file inside the same note's attachments folder — a file that kept its 6-character prefix, or kept its name and lost the prefix — and serves it when the match is unambiguous. The note itself is never rewritten, so the repair is safe across synced devices; each device resolves against its own disk.

If there is no safe match (the file is gone, or two candidates look equally likely), the block shows a card naming **the exact filename it expected**, so you can restore the name by hand. Renaming the file back — or to anything that keeps its prefix — fixes the block on the next load.

A rename you make in Finder is never undone by MemryNote: it repairs the link, not your file. Only a **Rename…** from the block menu changes a name on disk, and only that rename travels between devices.

## PDF Inline Preview

PDFs render inline as a clean scrolling preview — no viewer chrome — so a note reads as a document with its source embedded. The embed opens one page tall and **scrolls through the whole document**: keep scrolling inside it to read past the first page. A small `3 / 12` page indicator appears while you hover, so you can tell where you are. Only the pages near the embed's viewport are drawn, so a long PDF in a note stays as light as a short one.

Open the file page (double-click the sidebar item) for the full multi-page viewer with zoom and find-in-page.

### The viewer toolbar

Everything the viewer offers sits in a single bar across the top — the file's name and its project chips at the start, the reading controls in the middle, and the file's actions at the end. There is no separate header above it.

**Jumping to a page.** The `12 / 340` readout is editable: click the page number, type the one you want, and press Enter. In a long document that beats scrolling the thumbnail rail. A number outside the document is treated as a typo — the field goes back to the page you were on rather than dropping you at the last page.

**Fit and zoom.** The viewer opens **fitted to the width of its pane**, so a document is readable straight away rather than at a fixed 100%. It keeps fitting as you resize the window or toggle the thumbnail sidebar — until you set a zoom yourself with the `−` / `+` buttons, after which your zoom is kept and restored with the tab. Fitting measures the real page, so A4 and landscape pages fit correctly too.

**View options** (the sliders button) holds the rest:

- **Fit to width** / **Fit to height** — pick which way the page fills the pane. Choosing either hands the zoom back to the viewer, so it starts refitting again.
- **Single page**, **Two-page (odd)**, **Two-page (even)** — read one page at a time or as a spread. Odd-start spreads run 1-2, 3-4; even-start leaves page 1 on its own like a book cover. Paging moves a whole spread at a time, and a page you jump to snaps to the spread that holds it.
- **Adapt to theme** — invert PDF pages while the app is in a dark theme, so a white document stops glaring. Off by default, since it turns coloured charts and photographs into negatives. This one is a preference rather than a per-file setting: it applies to every PDF you open, and syncs with your other settings.

Fit mode, page layout, zoom, rotation and the page you were on are remembered **per file tab**, so reopening a document puts you back where you were.

**File actions.** The `⋯` menu at the end of the bar carries **Add to project**, **Open in default app** and **Reveal in Finder**.

The viewer also has a thumbnail sidebar for jumping between pages. It draws only the thumbnails currently scrolled into view, so a several-hundred-page PDF opens without rendering every page up front. In a two-page spread both visible pages are highlighted in the rail.

Images, audio and video still open under the usual file header — only the PDF viewer folds it into its toolbar.

The embed's controls sit on the preview itself. The resize corners are faintly visible at rest; hovering the preview, or clicking to select it, brings out the full set:

- **Resize** — drag either bottom corner. Width scales the whole embed like an image; dragging upward shortens it, so less of the document shows at a time — the rest is still there to scroll to. The embed can be widened up to the note column.
- **Align** — the top-right toolbar aligns the embed **left**, **center**, or **right** within the note column.

Size, crop, and alignment are **saved with the note** and restored when you reopen it. The page you scrolled to is not — an embed always reopens at its first page.

## Audio Attachments

Audio files render as inline audio blocks with playback controls. Filed voice memos keep their
transcript with the audio file, so opening the file page shows the player and transcript together.

The progress bar follows playback continuously, and only the scrubber and the time readout update
as the track plays — so leaving a long recording running in a background tab costs nothing beyond
the audio itself. Copying the transcript shows a checkmark for a couple of seconds; closing the
file page before it clears cancels it cleanly.

## Video Attachments

Video files render as an inline player with the standard playback controls — press play in the note
rather than downloading the file and opening it elsewhere.

Three formats are accepted: **`.mp4`**, **`.webm`** and **`.mov`**. These are the ones Memry can
play back directly. Anything else — `.avi`, `.mkv`, `.wmv` and the rest — is refused when you pick
it, with a message naming the formats that do work. The refusal happens at pick time on purpose: a
file that attached and then would not play is worse than one that never attached.

Attachments are capped at **100 MB**, video included. A file over the cap is refused when you pick
it, and the message names both the file's size and the limit.

The player only loads what it needs to show the first frame and the duration, and fetches the rest
as you watch, so a note with several videos opens as quickly as any other note, and seeking does
not wait for the whole file.

## HTML Attachments

An `.html` or `.htm` file renders as a live page inside the note. Its scripts run, and it can
reach the web, so a chart, a report or a small tool saved as one HTML file works in the note the
way it does in a browser. Add one with `/html`, the attachment picker, or by dropping the file
onto the note.

The page runs **sandboxed**, so it cannot read your notes, your other attachments or the app
itself. Things to know:

- **One self-contained file.** The page can load from `https://` addresses, such as scripts and
  fonts from a CDN. It cannot load files that sit next to it on disk. Stylesheets, scripts and
  images must be inline in the file or come from the web.
- **No saved state.** The sandbox gives the page no storage, so a page that relies on
  `localStorage` or cookies starts fresh every time.
- **Links open in your browser.** Clicking a link inside the page opens it in your default
  browser and leaves the embed where it was. Pop-up dialogs such as `alert()` are blocked.
- **Size and alignment.** The embed opens as wide as the note column and 480 px tall. Resize it like
  a PDF embed: drag either bottom corner to change the width and height together. You can also
  focus a corner and use `←` / `→` for width and `↑` / `↓` for height. The toolbar that appears on
  hover aligns it **left**, **center** or **right**. Size and alignment are saved with the note.
  An embed dragged all the way to the column edge keeps following the column when the window is
  resized.

On a device running an older version of Memry, the same block shows as a plain file card with a
download button.

## Image Attachments

Images render as image blocks (not file blocks). Double-click for the lightbox.

An image written inside a line of text or a heading, such as `Caption ![photo](photo.png)` or
`## [![logo](logo.png)](https://example.com)`, opens as its own image block right after that line.
The text stays where it was. A link around the image stays in the line, labelled with the image's
alt text, so the target is kept. Notes imported from OneNote often use this shape. A note you do
not edit keeps its file exactly as written.

**Resizing.** Hover the image, or click to select it, and drag any corner or the grip on either
side. The height follows the width, so the picture keeps its proportions. The grips
stay up while the image is selected. This works the same for an image nested under a bullet, and an
image never grows past its column, so a picture in an indented list stays inside the list.

A width you set is saved into the note file as a suffix on the image's name, `![photo|320](...)`,
the same convention Obsidian uses, so it survives syncing and reopening. Images at the default width
are written exactly as before. An older version of Memry shows the picture at its default size and
keeps the suffix when it saves, so the width is still there when you open the note in a newer
version.

**Cropping.** Right-click the image, or hover it and open the **⋯** menu, and choose **Crop…**.
Drag over the picture to pick the part the note shows, drag the rectangle to move it, then click
**Crop**. **Show whole image** removes the crop. Cropping never changes the attachment: the full
picture stays on disk, and the note only shows part of it. The crop is saved as a suffix on the
image's name before the width, `![photo|crop=10,5,80,60|320](...)`, in percent of the picture
(left, top, width, height). An older version of Memry, or another app, shows the whole picture and
keeps the suffix when it saves.

### Zooming and Panning

Opening an image as a file page gives you the full viewer: zoom in and out, reset to fit, and rotate
in 90° steps. Above 100% the image can be panned — drag it with the mouse and it tracks the cursor
one-for-one.

A pan keeps following your pointer even when it leaves the viewer or the app window, and ends
wherever you release the button, so you can drag a zoomed image right to its edge in one motion.
Zooming back out to 100% recenters the image.

The scroll wheel and the toolbar buttons zoom in different increments, but they agree on what
100% means: whenever the toolbar reads 100%, the image is recentred and the drag-to-pan hint is
gone, no matter which mix of wheel and buttons you took to get there.

### Viewing an Image Larger

Double-click an image in a note, or right-click it and choose **View larger**, to open it in a
viewer on top of the note. Scroll or use the **+** and **−** buttons to zoom, drag to pan, and
double-click the image or press the reset button to return to 100%. Press **Esc** or click the
empty area around the image to close it. The viewer never changes the image or its size in the note.

### Images From Another App's Vault

Vaults written by Obsidian, Capacities and similar apps keep media in a shared
folder and reference it from notes with a relative path:

```markdown
![photo](../Images/Media/photo.png)
```

MemryNote resolves those paths against the note's own folder, so the images show
up as normal image blocks. Nothing is copied or rewritten — the markdown on disk
keeps its relative path, so the vault stays readable by the app that wrote it.

A vault that keeps its media in one shared `attachments/` folder at the vault
root links it the same way from every folder, as `attachments/images/photo.png`.
For a note in a subfolder, MemryNote first looks for that path beside the note.
When nothing is there, it shows the file from the vault's own `attachments/`
folder. A file beside the note always wins. Sync uploads the same file the note
shows.

A path that points outside the vault is left alone rather than resolved, and so
are absolute paths (including Windows `\\server\share` style ones) and `http(s)`
URLs. If an image shows up broken, check that the referenced file actually sits
where the path points, relative to the note, or for an `attachments/` path, in
the vault's own `attachments/` folder.

### One File, Several Notes

An attachment is stored once, under the note it was first added to
(`<vault>/attachments/<note-id>/`), and it stays there. When a second note embeds
it through the attachment picker, that note simply points at the same file —
nothing is copied, nothing is uploaded again, and the two embeds stay
independent blocks you can resize, align or remove separately.

A few consequences worth knowing:

- **Removing the embed from one note leaves the other alone.** A file is only
  deleted from disk once no note references it any more; while a second note
  still does, the bytes stay.
- **Moving either note is fine.** The reference is recomputed against the note's
  new folder, so it keeps naming the same file.
- **Sync carries one blob.** The note that stores the file syncs it; on the other
  device both embeds resolve against that single copy.
- **Renaming is done from the owning note.** The rename action is only offered
  for files stored under the note you are in. If the owner renames a file, a
  borrowing note's embed self-heals by prefix on the next load.
- **Files you already duplicated stay duplicated.** Memry never collapses two
  existing copies of the same file behind your back.

## Removing or Replacing

Click the file block menu to:

- **Delete** — removes the block from the note; the underlying file stays in the attachments dir until garbage collection, and is never removed while another note still references it
- **Replace** — swap the bound file without re-creating the block

## Storage

Attachments live in `<vault>/attachments/`. A file is stored as its 6-character prefix plus its name, with the name shortened to 150 bytes so long Chinese, Japanese, or emoji names still fit the file system's 255-byte limit. The block keeps showing the full original name. Attachments are encrypted on sync — see [Cryptography](/architecture/cryptography).

[Settings → Vault](/user-guide/settings#vault) shows how much synced storage your account uses, as used of your plan's limit (for example `1.2 GB of 10 GB used`). The total covers the encrypted data the sync server holds for every synced vault in your account. A stacked bar and its legend split that data into four categories:

- **Notes**: synced note and journal items
- **Attachments**: synced attachment files
- **CRDT**: the edit state of note and journal bodies that devices merge
- **Other**: every other synced item, such as tasks, projects, and settings

The totals come from the server, so files that exist only on this device, the search index, and caches never count. The refresh button fetches the latest totals.

The bar appears only when you are signed in to an account on a paid plan. When you are signed out or on the free plan, the section shows **Sign in to view storage usage** instead.

### File Size Limits vs. Counted Storage

Your plan's per-file size limit applies to the **original file size**. Encryption overhead never counts against it, so a file that is exactly at your plan's limit still uploads.

Synced storage usage counts the **encrypted** size, which is a few bytes larger per chunk than the original (each chunk carries a nonce and an authentication tag). For a typical file this is a difference of tens of bytes.

If a file is over your plan's per-file limit, MemryNote tells you before it spends time encrypting it, and names the limit it hit. Freeing storage does not help in that case — the file itself is too big, so you need a plan with a larger per-file limit.

### When an Attachment Doesn't Sync

If an attachment can't be uploaded, you get a notification naming the file. The file is never lost: it stays in `<vault>/attachments/` and the note keeps working on this device. Only the synced copy is missing, so other devices won't see it until the upload succeeds.

A file that can never upload is not retried: an empty file, or an image, PDF, audio or video file that holds text instead of what its name says. MemryNote remembers the file and does not try it again until it changes, so a file you fix or replace uploads on the next pass. A media file that holds text is reported once, with the reason. An empty file is skipped without a notification.

When the upload fails because you're offline or the server is unreachable, MemryNote keeps retrying rather than giving up — being offline for a day is normal, and the queued upload is never discarded. Each retry waits a little longer than the last (one second, then two, four, and so on up to a minute) so a long offline stretch doesn't burn battery re-encrypting the file over and over. As soon as the network comes back, the wait is abandoned and everything queued is retried straight away.

### Catching Up an Attachment That Was Never Offered

A note whose attachments were never handed to the server at all — because they were added while a build could not queue them — is picked up on the next start. MemryNote looks for notes that sync but have no attachment on the server, and queues the files sitting in their `<vault>/attachments/` folder. It also queues any file elsewhere in the vault that the note's body embeds, such as an imported note pointing at `images/photo.png` next to it, so pictures and PDFs that were never saved through the editor still reach your other devices. That covers `![]()` embeds, file blocks, `<img>` and `<figure>` HTML, and an image `cover:`. A vault that keeps its pictures in one shared folder, such as `attachments/images/`, works too: a note in a subfolder that links `attachments/images/photo.png` with nothing at that path beside it gets the file from the vault's own `attachments/` folder. The note is never rewritten, and each note that links a shared file uploads it as one of its own attachments. Links to the web and paths outside the vault are ignored, as is a file in the vault that is a symlink to a file outside it, and so is an embedded image, PDF, audio or video file that is a note of its own in the sidebar once that note has uploaded its file or is about to: the file syncs with that note, so it is not uploaded a second time. Nothing is re-uploaded that already made it: MemryNote remembers the files it uploaded and downloaded, and before it uploads a file from elsewhere in the vault it checks whether the note already has the same bytes on the server. That happens when the same file reached a second device another way, such as through iCloud or Dropbox. The file is then tied to the copy already there, so your storage is never spent on a second copy. Local-only notes are never included.

On your other devices, a file the note embeds from elsewhere in the vault, such as `sources/report.csv`, is put at that same path, so the link works there too. If something already sits at that path, or the path leads out of the vault, the file stays in the note's `<vault>/attachments/` folder instead, and the note is never rewritten. Images, PDFs, audio and video are notes of their own in the sidebar, so they reach that path through their own sync.

You do not have to do anything for this. Open the app on the device that has the files, leave it connected, and the notes catch up on their own — a broken image or a PDF that would not load on your other devices starts working once the upload lands.

On the receiving device you do not have to reopen anything either. A note that is already on screen when one of its attachments arrives shows it as soon as the file lands — the image fills in and a PDF that could not load renders itself. Previously that took a full restart of the app: closing and reopening the note was not enough, because the editor never came down.

## Garbage Collection

Files that are no longer referenced by any note are pruned during periodic vacuum. You don't need to clean them up manually.

Deleting a note keeps its attachments synced for 30 days, so a note put back from the trash in that time still shows them on every device. After 30 days, the device you deleted the note on releases the synced copies that no other note or canvas still uses, once it has synced with your other devices and sync isn't paused, and they stop counting against your storage quota. The files in your vault's `attachments/` folder stay where they are; a note put back after that uploads them again. The same happens when an edit made on another device brings the note back after the 30 days: that device uploads the attachments it still has again, so the note shows them everywhere.

## Sync Behavior

Attachment payloads sync as encrypted R2 blobs (the same path as note bodies). Large files don't block notes — sync interleaves uploads and prioritizes metadata.

### Transfer Progress

Transfers report progress as a whole percentage, updating only when that percentage changes rather than on every chunk — a large file moves through the same 0–100% either way, without flooding the interface.

Several attachments can upload and download at once, and each one tracks its own progress. One transfer finishing never stops another that is still running from reporting.

Every transfer ends, and the progress bar on the attachment ends with it. A transfer that succeeds clears its bar; a transfer that fails shows it briefly as failed and then clears too. So a bar that stays on an attachment means the transfer is genuinely still going — including a transfer that is only waiting for the network, which can sit quiet for a long time on a bad connection without being abandoned. If a transfer fails you still get the notification described in [When an attachment doesn't sync](#when-an-attachment-doesn-t-sync); the bar clearing is not a sign it worked.
