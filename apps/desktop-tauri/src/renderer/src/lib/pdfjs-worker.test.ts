import { afterAll, beforeAll, expect, it, vi } from 'vitest'

// react-pdf's `pdfjs` export is `import * as pdfjs from 'pdfjs-dist'`; the real module, through the
// pdfjsLegacy() alias, stands in for it so the component layer stays out of the test.
vi.mock('react-pdf', async () => ({ pdfjs: await import('pdfjs-dist') }))

/** A one-page PDF; PDF.js rebuilds the missing xref table. */
const ONE_PAGE_PDF = new TextEncoder().encode(
  [
    '%PDF-1.4',
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj',
    'trailer<</Root 1 0 R>>',
    '%%EOF'
  ].join('\n')
)

const nativeWithResolvers = Promise.withResolvers
const nativeUrlParse = URL.parse

beforeAll(async () => {
  // pdf.mjs builds a DOMMatrix at evaluation; jsdom has none. Loading a document never reads it.
  vi.stubGlobal('DOMMatrix', vi.fn())
  // jsdom has no Worker, so PDF.js runs its worker in this thread from `globalThis.pdfjsWorker`.
  // It loads while the native methods exist, so the worker's own core-js shims install nothing.
  vi.stubGlobal('pdfjsWorker', await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs'))
  // WebKit before Safari 17.4 / WebKitGTK 2.44 has neither; URL.parse needs Safari 18 / 2.46.
  Reflect.deleteProperty(Promise, 'withResolvers')
  Reflect.deleteProperty(URL, 'parse')
})

afterAll(() => {
  vi.unstubAllGlobals()
  const restore = { configurable: true, writable: true }
  Object.defineProperty(Promise, 'withResolvers', { ...restore, value: nativeWithResolvers })
  Object.defineProperty(URL, 'parse', { ...restore, value: nativeUrlParse })
})

it('loads a PDF on an engine without Promise.withResolvers or URL.parse', async () => {
  await import('./pdfjs-worker')
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist')
  expect(GlobalWorkerOptions.workerSrc).toContain('pdfjs-dist/legacy/build/pdf.worker.min.mjs')
  // The main build calls URL.parse for every `{ url }` load (react-pdf passes the block's URL);
  // Node's pdf.js path skips it, so check the install the browser path relies on.
  expect(URL.parse('a.pdf', 'memry-file://local/v/')?.href).toBe('memry-file://local/v/a.pdf')

  const doc = await getDocument({ data: ONE_PAGE_PDF }).promise
  try {
    expect(doc.numPages).toBe(1)
  } finally {
    await doc.destroy()
  }
})
