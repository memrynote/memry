/* oxlint-disable typescript/no-explicit-any */

import type * as Y from 'yjs'
import { fetchLinkPreview, type UrlPreviewData } from '@/lib/url-metadata'
import { createLogger } from '@/lib/logger'
import { typingHoldOf } from '@/sync/typing-hold'

const log = createLogger('Hook:EditorSync')

/**
 * Each editor's previews by URL, so a change never refetches. Null while the
 * fetch is in flight, and for good once it failed.
 */
const linkPreviews = new WeakMap<object, Map<string, UrlPreviewData | null>>()

/**
 * Fill in the title, favicon and site name of every link mention missing them.
 *
 * The token on disk carries only the URL, so a mention built from markdown —
 * on load, by the core's seed, or by an edit fed in from outside the editor
 * (a restore, the file watcher, an agent write) — is a bare domain until this
 * runs. Running on open only left every such chip bare on a collaborative note
 * for good, which is how a page of mentions came to look like plain links
 * (#3871). So it runs on every change too, and asks for each URL once. A URL
 * already resolved is filled from memory: an outside edit or a restore that
 * rebuilds a chip bare would otherwise leave it bare until the note reopens
 * (#4475). The fill writes only attrs that differ, so it starts no change loop.
 *
 * The preview is written as the mention's attributes, on the node found again
 * when it arrives: content captured before the fetch would put back whatever
 * the block held then. Off the undo stack, because Cmd+Z must undo the user's
 * edit, not strip a chip. On a shared doc it is an attribute set, which merges
 * with the same write from another device rather than adding a node.
 *
 * `doc` is the note's shared doc, null on the markdown path: while the window holds typing for
 * an outside edit, the fill waits for the hold to end. Sent during the hold, the plugin would
 * refuse it as typing and replay it over the edit, as an undoable step that puts back a
 * mention the edit deleted. A fill from memory waits the same way.
 */
export function hydrateLinkMentions(
  editor: any,
  doc: Y.Doc | null,
  preScannedUrls?: Set<string> | null
): void {
  const state = editor?._tiptapEditor?.state
  if (!state?.doc || typeof editor.transact !== 'function') return

  let urls: Set<string>
  if (preScannedUrls) {
    if (preScannedUrls.size === 0) return
    urls = preScannedUrls
  } else {
    urls = new Set<string>()
    state.doc.descendants((node: any) => {
      if (node.type.name !== 'linkMention') return
      const { url, favicon, siteName, title } = node.attrs
      if (url && (!favicon || !siteName || !title)) urls.add(url)
    })
    if (urls.size === 0) return
  }

  let previews = linkPreviews.get(editor)
  if (!previews) {
    previews = new Map()
    linkPreviews.set(editor, previews)
  }

  for (const url of urls) {
    const known = previews.get(url)
    if (known === null) continue
    if (!known) previews.set(url, null)
    // A known preview still resolves on a microtask: inside a y-prosemirror
    // render the write would miss the Y.Doc (see `isYSyncRender`).
    const preview = known
      ? Promise.resolve(known)
      : fetchLinkPreview(url).then((fetched) => {
          previews.set(url, fetched)
          return fetched
        })
    preview
      .then((resolved) => applyLinkPreview(editor, doc, url, resolved))
      .catch((error: unknown) => log.warn('Link mention preview failed', error))
  }
}

async function applyLinkPreview(
  editor: any,
  doc: Y.Doc | null,
  url: string,
  preview: UrlPreviewData
): Promise<void> {
  if (editor?._tiptapEditor?.isDestroyed) return
  const hold = doc ? typingHoldOf(doc) : null
  if (hold?.held) {
    await hold.settled()
    await applyLinkPreview(editor, doc, url, preview)
    return
  }

  editor.transact((tr: any) => {
    tr.setMeta('addToHistory', false)
    tr.doc.descendants((node: any, pos: number) => {
      if (node.type.name !== 'linkMention' || node.attrs.url !== url) return
      const attrs = {
        ...node.attrs,
        domain: preview.domain || node.attrs.domain,
        title: preview.title || node.attrs.title,
        favicon: preview.favicon || node.attrs.favicon,
        siteName: preview.siteName || node.attrs.siteName
      }
      const changed = Object.keys(attrs).some((key) => attrs[key] !== node.attrs[key])
      if (changed) tr.setNodeMarkup(pos, undefined, attrs)
    })
  })
}
