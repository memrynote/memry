# Scanning on iPhone and iPad

Paper notes, receipts, whiteboards and printed pages hold text that search cannot find. Lens turns them into something Memry can search. It scans pages with the camera, reads their text on your device, and saves the result to a note, a journal day or the Inbox.

Lens has two tools:

- **Scan document** captures one or more pages and saves them as a searchable PDF, as images, as text, or as a PDF with its text below it.
- **Scan text** opens iOS's own camera text input, which types what the camera reads where you are typing.

Lens is in the iPhone and iPad app only. The desktop app has no Lens, but it opens the PDFs and images Lens saves, and it searches their text (see [Text in PDFs and images](/user-guide/search#text-in-pdfs-and-images)).

## Where to start a scan

| Where                                                                                                                | Scan document saves to                                                                          | Scan text puts its text                       |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------- |
| In a note or journal day: the paperclip in the keyboard toolbar, the **+** (Insert a block) panel, or the slash menu | The page you are editing                                                                        | At the cursor                                 |
| The edit menu at the cursor in a note or journal day                                                                 | Not offered                                                                                     | At the cursor                                 |
| Quick Capture                                                                                                        | Where the selected chip files: Inbox or Task to the Inbox, Note to a new note, Journal to today | Into the Quick Capture draft, unsent          |
| The Inbox composer's paperclip                                                                                       | The Inbox                                                                                       | Into the composer field, unsent               |
| The **+** menu in Notes                                                                                              | A new note in the folder you are viewing                                                        | Into a new note in the folder you are viewing |
| The **…** menu of a journal day                                                                                      | That day                                                                                        | At the end of that day                        |
| <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>D</kbd> on iPad with a keyboard                                                       | The Inbox, or a new note when the Inbox is turned off                                           | Not offered                                   |
| <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>T</kbd> on iPad with a keyboard                                                       | Not offered                                                                                     | Into a new note                               |

The table shows where a document scan starts. You can choose another destination before you save it (see [Choose where it goes](#choose-where-it-goes)).

From Quick Capture, a scan you cancel without saving takes you back to Quick Capture with your draft as you left it.

## Scan document

1. Start **Scan document** from one of the places above.
2. Scan the pages. The iOS document scanner finds the page edges and straightens each page.
3. Check the pages, the output mode and the destination in **Review scan**.
4. Tap **Save**.

A toast confirms where the scan went, such as "Saved as new note" or "Added to today's journal". When the scan went somewhere other than the page you are on, **View** opens it.

### Other ways to add pages

When the device has no document scanner, or no camera, Lens opens a **Capture or import** screen instead. Its choices are **Scan document**, **Take photo** and **Choose from Photos**. Choices that need missing hardware are turned off. **Choose from Photos** always works.

When camera access is off, Lens says so. If you turned it off, **Open Settings** takes you to the switch. If a device profile or Screen Time blocks the camera, there is no switch you can change, so Lens offers **Choose from Photos** only.

### Review the pages

**Review scan** shows the pages in a strip. Select a page to see it larger. From there you can move it earlier or later, or remove it.

The **+** button adds pages with **Scan more**, **Take photo** or **Choose photos**. **Retake all** removes every page and starts over. One scan holds up to 100 pages.

**Cancel** and **Retake all** ask before they discard pages or text you edited.

### Choose an output mode

**Save as** has four modes:

| Mode                                     | What it saves                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Searchable PDF**                       | One PDF of all the pages, with the recognized text as an invisible layer under each page. You can select and search that text in any PDF viewer. |
| **Image** (**Images** for several pages) | One JPEG per page.                                                                                                                               |
| **Text only (OCR)**                      | The recognized text as paragraphs, with no file.                                                                                                 |
| **Document + Text**                      | The searchable PDF, followed by the recognized text as paragraphs.                                                                               |

A document scan starts on **Searchable PDF**. Photos you take or choose start on **Image**.

The two modes with text show **Recognized text** below the pages. Lens reads each page as you add it. You can edit the text before you save. When you change the pages after you edit the text, Lens keeps your edits and offers **Update from pages** to replace them with the text of the current pages.

When a page has no text, Lens says "No text was found on this scan." The PDF and image modes still save the pages. **Text only (OCR)** needs text to save, so type some or pick another mode. When text recognition fails, **Retry text recognition** tries again, and the PDF and image modes still work.

### Choose where it goes

**Save to** lists the destinations:

- **Current Note** adds the scan after the block your cursor is in. It shows only when you started from a note or a journal day. One undo removes the scan.
- **New Note** creates a note. Lens fills in the title from the first line of recognized text. Change it in **Note title**, and pick the folder with **Folder**. Without recognized text, the title is "Untitled Scan".
- **Existing Note** opens a note picker with search. The scan goes at the end of the note.
- **Journal** adds the scan to the end of today's entry. **Pick date** chooses another day.
- **Inbox** saves the scan as an Inbox capture to file later.

**Journal** and **Inbox** show only when those sections are turned on.

In the Inbox, each mode saves differently:

- A searchable PDF becomes one capture.
- Images become one capture per page.
- Text only becomes a text capture.
- Document + Text becomes a PDF capture with the recognized text as its content.

If a save fails, Lens shows why and keeps the pages in **Review scan** so you can try again. When a file fails to upload, Lens removes the files from that scan it already uploaded, and discards a note or journal day it created for the scan.

## Scan text

Scan text uses iOS's own camera text input. It reads printed or handwritten text through the live camera and types it where your cursor is, without taking a photo.

1. Start **Scan text** from one of the places in the table. The camera opens over the keyboard.
2. Point the camera at the text. The text the camera reads shows at the cursor as a preview.
3. Tap **Insert** to keep it, or close the camera to discard it.

Nothing is saved until you tap **Insert**. When you close the camera, switch apps, or move the cursor while the camera is open, the page stays as it was.

In a note or a journal day, one line goes in at the cursor. Several lines start at the cursor in an empty line, and go after the line when it holds text. Each line becomes its own paragraph, as plain text: a line that starts with `-` or `#` is not turned into a list or a heading. One undo removes all of it, and anything you typed before the scan stays.

The Notes **+** menu and <kbd>⇧</kbd>+<kbd>⌘</kbd>+<kbd>T</kbd> make a new note and open the camera in it. A journal day's **…** menu opens the camera at the end of that day. On a day with no entry, opening the camera starts the day's entry with an empty line. If you close the camera without tapping **Insert**, the empty line goes away, but the day keeps an empty entry. In Quick Capture and the Inbox composer, the text goes into the field, unsent, so you can edit it first. The Inbox composer joins the lines into one.

### When Scan text is not offered

Scan text needs a camera that supports Live Text, and camera access turned on. On a device without one, such as the iOS Simulator, and when camera access is off or blocked by a device profile or Screen Time, **Scan text** does not show anywhere. iOS offers it only at a cursor, so it also hides while text is selected. A journal day's **…** menu shows it only once that day's text is on your iPhone or iPad. When the day's text has not downloaded yet, wait for it or download it, then try again. To read text from a photo instead, use **Scan document** with **Choose from Photos** and **Text only (OCR)**.

## Text in attachments you already have

A photo or PDF already in a note has text Lens can read.

- Touch and hold the attachment, then choose **Extract text below**. Memry reads the text and adds it as paragraphs right after the attachment. One undo removes them.
- Choose **Copy text** to put the text on the clipboard instead.

Memry reads the first 30 pages of a PDF. While it works, the attachment shows "Reading text". It shows "No text found" when there is none. **Extract text below** appears only where you can edit the page. An image inside a table cell or a line of text offers **Copy text** only.

### Live Text on images

On a device that supports Live Text, you can select the text in an image inside a note, as you would in Photos. Touch and hold a word to select it and copy it. Touch and hold elsewhere on the image for the attachment menu.

## Search scans offline

Memry finds the words inside the PDFs and images in your notes, journal days and Inbox captures. A match brings up the note, the day or the capture in [search](/user-guide/search#on-iphone).

- The app reads attachments in the background, at low priority, and only while it is open. It pauses when you leave the app and continues where it stopped.
- A PDF page that already has a text layer, such as a Lens searchable PDF, is read from that layer. Other pages, photos and screenshots go through on-device text recognition.
- A file is read only once it is downloaded to the device. An attachment that has not synced to this device yet becomes searchable after it arrives.
- The first pages of a long PDF are searchable before the rest are read.
- A file whose contents change is read again. A file that could not be read is tried again a day later, or after an app update.

The text lives in the search index on this device and does not sync. Each device reads its own copy of the files. All of it works offline.

## Privacy

- Text recognition runs on the device with Apple's Vision framework. No page, photo or recognized text goes to a server to be read.
- Lens holds pages in memory until you save. Nothing is written or uploaded before you tap **Save**.
- What you save syncs like any note, journal entry or Inbox capture, end-to-end encrypted (see [Cryptography](/architecture/cryptography)). The server stores only ciphertext.
- Recognized text for search stays in the index on the device and never syncs.
- When **Share Anonymous Usage Metrics** in **Settings > General** is on, Lens records the capture source, output mode, destination type, page count, outcome and duration of each scan. Its events have no field for recognized text, titles, file names or note IDs. Turning the setting off sends nothing. See [Observability & Telemetry](/architecture/observability).
