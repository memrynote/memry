import { afterAll, beforeAll, expect, it, vi } from 'vitest'

// react-pdf's `pdfjs` export is `import * as pdfjs from 'pdfjs-dist'`; the real module stands in
// for it so the component layer stays out of the test.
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

beforeAll(async () => {
  // pdf.mjs builds a DOMMatrix at evaluation; jsdom has none. Loading a document never reads it.
  vi.stubGlobal('DOMMatrix', vi.fn())
  // jsdom has no Worker, so PDF.js runs its worker in this thread from `globalThis.pdfjsWorker`.
  // It loads while the native method exists, so the worker's own core-js shim installs nothing.
  vi.stubGlobal('pdfjsWorker', await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs'))
  // WebKit before Safari 17.4 / WebKitGTK 2.44 has no Promise.withResolvers.
  Reflect.deleteProperty(Promise, 'withResolvers')
})

afterAll(() => {
  vi.unstubAllGlobals()
  Object.defineProperty(Promise, 'withResolvers', {
    configurable: true,
    writable: true,
    value: nativeWithResolvers
  })
})

it('loads a PDF on an engine without Promise.withResolvers', async () => {
  await import('./pdfjs-worker')
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist')
  expect(GlobalWorkerOptions.workerSrc).toContain('pdfjs-dist/legacy/build/pdf.worker.min.mjs')

  const doc = await getDocument({ data: ONE_PAGE_PDF }).promise
  try {
    expect(doc.numPages).toBe(1)
  } finally {
    await doc.destroy()
  }
})
