import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'

import { annotationPdfBytes, PDF_QUOTE, TARGET_LINE } from './pdf-annotation-fixture.ts'

test('annotation fixture exercises selection, raster-only and non-trivial PDF coordinates', async () => {
  const bytes = annotationPdfBytes()
  const task = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    stopAtErrors: true
  })
  try {
    const document = await task.promise
    assert.equal(document.numPages, 14)
    const first = await document.getPage(1)
    // PDF.js can split individual words/spaces into different text items.
    const { items } = await first.getTextContent()
    const lineAt = (y) =>
      items
        .filter((item) => item.transform[5] === y)
        .map((item) => item.str)
        .join('')
    assert.equal(lineAt(430), `Before: ${PDF_QUOTE} past the gate.`)
    assert.equal(lineAt(406), TARGET_LINE)
    assert.equal(lineAt(382), 'First line crosses')
    assert.equal(lineAt(358), 'into the next line.')

    const scan = await document.getPage(2)
    assert.equal((await scan.getTextContent()).items.length, 0)
    assert.ok((await scan.getOperatorList()).fnArray.includes(OPS.paintImageXObject))

    const rotated = await document.getPage(3)
    assert.equal(rotated.rotate, 90)
    assert.deepEqual(rotated.view, [10, 20, 340, 465])
    const last = await document.getPage(14)
    const { items: end } = await last.getTextContent()
    assert.equal(end.map((item) => item.str).join(''), `Last: ${PDF_QUOTE} before dusk.`)
    assert.deepEqual(bytes, annotationPdfBytes())
  } finally {
    await task.destroy()
  }
})
