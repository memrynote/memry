import type { ContentMessage } from '@/lib/messages'
import { createContentMessageHandler, type ContentExtractor } from '@/lib/content-handler'

function isContentExtractor(value: unknown): value is ContentExtractor {
  return (
    typeof value === 'object' &&
    value !== null &&
    'extractPage' in value &&
    typeof value.extractPage === 'function' &&
    'grabSelection' in value &&
    typeof value.grabSelection === 'function'
  )
}

async function loadContentExtractor(): Promise<ContentExtractor> {
  const url = browser.runtime.getURL('/content-extractor.js')
  // Dynamic import runs inside the content script's isolated world against the
  // extension's own packaged ESM bundle, bypassing the host page's CSP.
  const mod: unknown = await import(/* @vite-ignore */ url)
  const extractor = typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : null
  if (!isContentExtractor(extractor)) throw new Error('extractor-unavailable')
  return extractor
}

export default defineContentScript({
  // ponytail: declared on all web pages (standard clipper pattern); inert until messaged.
  matches: ['*://*/*'],
  main() {
    const handleMessage = createContentMessageHandler({
      loadExtractor: loadContentExtractor
    })
    // oxlint-disable-next-line typescript/no-misused-promises -- listener returns a Promise as the async sendResponse
    browser.runtime.onMessage.addListener((message: ContentMessage) => handleMessage(message))
  }
})
