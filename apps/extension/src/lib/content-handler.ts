import type { ContentMessage, ExtractResponse, PageMetrics } from './messages'

export interface ContentExtractor {
  extractPage(doc: Document, url: string): ExtractResponse
  grabSelection(win: Window, doc: Document, url: string): ExtractResponse
}

export type ContentMessageResponse = ExtractResponse | PageMetrics | { ok: true }

export function readPageMetrics(win: Window, doc: Document): PageMetrics {
  return {
    scrollHeight: doc.documentElement.scrollHeight,
    innerHeight: win.innerHeight,
    innerWidth: win.innerWidth,
    dpr: win.devicePixelRatio || 1,
    scrollY: win.scrollY
  }
}

export function createContentMessageHandler(opts: {
  loadExtractor: () => Promise<ContentExtractor>
  win?: Window
  doc?: Document
}): (message: ContentMessage) => Promise<ContentMessageResponse> {
  let cached: Promise<ContentExtractor> | null = null

  const getExtractor = (): Promise<ContentExtractor> => {
    if (!cached) {
      cached = opts.loadExtractor().catch((err: unknown) => {
        // Clear failed load so a later clip attempt can retry.
        cached = null
        throw err
      })
    }
    return cached
  }

  return async (message: ContentMessage): Promise<ContentMessageResponse> => {
    const win = opts.win ?? window
    const doc = opts.doc ?? document
    switch (message.type) {
      case 'EXTRACT':
        try {
          const extractor = await getExtractor()
          return extractor.extractPage(doc, win.location.href)
        } catch (err) {
          return { ok: false, error: String(err) }
        }
      case 'GRAB_SELECTION':
        try {
          const extractor = await getExtractor()
          return extractor.grabSelection(win, doc, win.location.href)
        } catch (err) {
          return { ok: false, error: String(err) }
        }
      case 'GET_PAGE_METRICS':
        return readPageMetrics(win, doc)
      case 'SCROLL_TO':
        win.scrollTo(0, message.y)
        return { ok: true }
      default:
        return { ok: false, error: 'unknown-message' }
    }
  }
}
