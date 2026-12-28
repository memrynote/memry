---
tags:
  - notes-101
level: Intermediate
summary: 'Highlight PDFs, draw area clips, attach comments, cite passages in notes, and place cards on a canvas'
---
Every highlight on a PDF is an addressable object stored beside your vault — the PDF file itself is never modified. Open **paper-note-taking-gestures.pdf** in **Research / Papers** to see all five highlight colors, comments, the right-side **Highlights** inspector, **Source Note** view, and **Find** (`⌘F`).

## Highlight text or draw an area

Select text in any standalone PDF or embedded `/pdf` block to pick one of five colors (**Yellow**, **Green**, **Blue**, **Rose**, **Lavender**) and optionally attach a comment. On figures, tables, or scanned PDFs with no text layer, switch to the **Area highlight** tool and drag a box — Memry crops a live thumbnail from the page.

Try the embedded PDF in [[06 Images, files and media]] or the scanned memo in [[In Event of Moon Disaster]].

## Short inline citations

Type `[[` and search by quote, comment, or PDF filename — or choose **Add to note** from any highlight — to insert a compact citation like [[memry://pdf-highlight/pdfhl_02firstOrder|paper-note-taking-gestures · p. 2]]. Hover it to preview the passage, click it to jump to the exact page with a highlight flash (then click **Back** to return here), or convert it into a full linked block in one click.

## Linked highlight blocks

A linked highlight block stays connected to the canonical highlight: recoloring the highlight in the PDF updates every block and card automatically, and deleting this block never touches the highlight in the PDF.

```memry-pdf-highlight
{"v":1,"uri":"memry://pdf-highlight/pdfhl_02firstOrder","includeComment":true,"fallbackPage":2,"fallbackFilename":"paper-note-taking-gestures.pdf","fallbackSourceKind":"file_note","fallbackSourceId":"note_5SXk9Qj26E1K","fallbackOwnerNoteId":null}
```

Area highlights work the same way — here is `Fig. 4(b)` clipped from page 8 of the gestures paper:

```memry-pdf-highlight
{"v":1,"uri":"memry://pdf-highlight/pdfhl_04fig4Area00","includeComment":true,"fallbackPage":8,"fallbackFilename":"paper-note-taking-gestures.pdf","fallbackSourceKind":"file_note","fallbackSourceId":"note_5SXk9Qj26E1K","fallbackOwnerNoteId":null}
```

Scanned PDFs with no text layer work too — here is the opening of William Safire's memo from [[In Event of Moon Disaster]]:

```memry-pdf-highlight
{"v":1,"uri":"memry://pdf-highlight/pdfhl_07safireArea","includeComment":true,"fallbackPage":1,"fallbackFilename":"scan-safire-moon-disaster-memo-1969.pdf","fallbackSourceKind":"attachment","fallbackSourceId":"attachments/note_NubUPj3qckiw/file_oQ626dLG0TLi-scan-safire-moon-disaster-memo-1969.pdf","fallbackOwnerNoteId":"note_NubUPj3qckiw"}
```

## Used in, search, canvas, and privacy

- **Used in backlinks:** Open `paper-note-taking-gestures.pdf` and inspect the green page-2 highlight to see every note ([[Note-taking gestures (paper)]], this lesson) and canvas (**Aurora launch map**) referencing it.
- **Global search (`⌘K`):** Search for *first-order object* or *permanent* to jump straight to a highlighted passage or comment.
- **Spatial canvas:** Open **Aurora launch map** or **Space race essay board** to see linked text and cropped area highlight cards. Expand any card to **Full-page context** in place, or jump to the PDF and return with your zoom and selection intact.
- **Delete with Undo & Keep local:** Deleting a referenced highlight shows every referencing note and canvas first and supports one-step **Undo**. Mark a sensitive PDF **Keep local** to keep its highlights off sync.
