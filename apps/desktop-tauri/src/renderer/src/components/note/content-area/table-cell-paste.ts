/* oxlint-disable typescript/no-explicit-any */

import type { BlockNoteEditor } from '@blocknote/core'
import { hidesOsFiles } from '@/lib/drop-stage'
import { normalizeAppleConvertedSpaces } from './normalize-apple-converted-spaces'
import { filterPasteColors } from './paste-colors'
import { pasteWithNoteMarkdown } from './paste-markdown'
import { insertUrlAsLink, readBareUrl } from './paste-url-link'

/**
 * BlockNote reads `text/plain` off the clipboard as markdown. Everywhere else
 * that is what people want, but a table cell holds inline content only: text
 * that merely *looks* like a markdown table (`| a | b |`) is parsed into a real
 * table, and prosemirror-tables then splices that table's cells over the row
 * the cursor sits in — the cell's own text is gone and columns appear that
 * nobody asked for. The user has to retype the row.
 *
 * So inside a cell, plain text stays plain text. Richer clipboard flavours are
 * untouched: `blocknote/html` (a cell or cell range copied inside the app) and
 * `text/html` are picked ahead of `text/plain` by the default handler and both
 * still paste as structure.
 *
 * See issue #1641.
 */

// The two node names BlockNote gives a table cell — a header cell is its own
// node type, not a `tableCell` with a flag.
const TABLE_CELL_NODES = new Set(['tableCell', 'tableHeader'])

export function isSelectionInTableCell(editor: BlockNoteEditor<any, any, any>): boolean {
  try {
    return editor.transact((tr) => {
      const { $from } = tr.selection
      for (let depth = $from.depth; depth > 0; depth--) {
        if (TABLE_CELL_NODES.has($from.node(depth).type.name)) return true
      }
      return false
    })
  } catch {
    // No editor view yet (or a selection shape without a resolved position) —
    // let the default handler decide.
    return false
  }
}

interface PasteContext {
  editor: BlockNoteEditor<any, any, any>
  event: ClipboardEvent
  defaultPasteHandler: (options?: {
    prioritizeMarkdownOverHTML?: boolean
    plainTextAsMarkdown?: boolean
  }) => boolean | undefined
  /** The open note's vault path, so a pasted `![[image]]` resolves relative to it. */
  resolveNotePath?: () => Promise<string | undefined>
  /** The open note's id, so blocks pasted from another note bring their attachments. */
  getNoteId?: () => string | undefined
  /** Pastes the files a Linux file manager copied, which WebKitGTK hides from the page. */
  pasteOsFiles?: () => void
}

/**
 * Text copied on Windows, and from some web copy buttons, ends its lines with
 * `\r\n`. BlockNote's markdown parser splits on `\n` only, so every line keeps
 * a trailing `\r` and lists, numbered lists, and code fences stop matching:
 * the note shows `- item` and ```` ``` ```` as literal text. The clipboard of a
 * paste event is read-only, so its reads are normalized for this one event.
 * Normalize WebKit spaces and filter colors before BlockNote reserializes
 * external HTML and turns its colors into marks and cell props.
 */
function normalizeClipboardReads(clipboard: DataTransfer): void {
  const getData = clipboard.getData.bind(clipboard)
  clipboard.getData = (format: string) => {
    const data = getData(format)
    if (format === 'text/html') return filterPasteColors(normalizeAppleConvertedSpaces(data))
    return format === 'text/plain' || format === 'text/markdown'
      ? data.replace(/\r\n?/g, '\n')
      : data
  }
}

/** Zero-width joiners and BOMs survive `trim()`; Google Docs emits both. */
const INVISIBLE = new RegExp('[\\s\\u200B-\\u200D\\uFEFF]', 'g')

/**
 * The `<img>` elements of a clipboard or drag HTML fragment that holds images
 * and no text, or null when it holds text or no image.
 */
export function imagesInImageOnlyHtml(html: string): HTMLImageElement[] | null {
  if (!html.trim()) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  // Word and Google Docs ship a stylesheet inside the fragment; its rules are
  // `textContent` and would read as "there is text here" forever.
  doc.querySelectorAll('style, script, title').forEach((element) => element.remove())
  const images = Array.from(doc.querySelectorAll('img'))
  if (images.length === 0) return null
  return (doc.body.textContent ?? '').replace(INVISIBLE, '') === '' ? images : null
}

/**
 * A browser's Copy Image puts the picture on the clipboard twice: as an image
 * file, and as `text/html` holding an `<img>` that points back at the web.
 * BlockNote reads `text/html` ahead of files, so the note got a link to the
 * page's URL instead of the picture, and a `blob:`, expired or cookie-bound URL
 * showed nothing at all (#7199). When the HTML holds one image and no text, the
 * paste reads the file. HTML with text (a page section, an Excel range, which
 * also carries a picture of itself) still pastes as HTML, and so does HTML
 * with several images.
 */
function readImageFileOverImageOnlyHtml(clipboard: DataTransfer): void {
  if (!Array.from(clipboard.files).some((file) => file.type.startsWith('image/'))) return
  if (imagesInImageOnlyHtml(clipboard.getData('text/html'))?.length !== 1) return
  // BlockNote picks the flavour from `types`, so only the file is left to pick.
  Object.defineProperty(clipboard, 'types', { value: ['Files'] })
}

export function handleEditorPaste({
  editor,
  event,
  defaultPasteHandler,
  resolveNotePath,
  getNoteId,
  pasteOsFiles
}: PasteContext): boolean | undefined {
  const clipboard = event?.clipboardData
  if (clipboard && pasteOsFiles && hidesOsFiles(clipboard)) {
    event.preventDefault()
    pasteOsFiles()
    return true
  }
  if (clipboard) {
    normalizeClipboardReads(clipboard)
    readImageFileOverImageOnlyHtml(clipboard)
  }

  // A clipboard holding nothing but a URL becomes an inline link, wherever the
  // cursor is. The default handler would read it as markdown and replace the
  // block, dropping a list item's bullet or number. See `paste-url-link.ts`.
  // A clipboard carrying files is an attachment paste even when its text
  // flavour happens to read as a URL — leave those to the default handler.
  const url = clipboard?.files?.length ? null : readBareUrl(clipboard?.getData('text/plain'))
  if (url && insertUrlAsLink(editor, url)) {
    event.preventDefault()
    return true
  }

  if (!isSelectionInTableCell(editor)) {
    return pasteWithNoteMarkdown(
      editor,
      defaultPasteHandler,
      resolveNotePath,
      clipboard,
      getNoteId?.()
    )
  }

  // Both flags gate a markdown reading of `text/plain`: the first sniffs the
  // text for markdown syntax, the second is the fallback when `text/plain` is
  // the only flavour on the clipboard. Turning off just one still leaves the
  // other reading a pasted `| a | b |` as a table.
  return defaultPasteHandler({
    prioritizeMarkdownOverHTML: false,
    plainTextAsMarkdown: false
  })
}
