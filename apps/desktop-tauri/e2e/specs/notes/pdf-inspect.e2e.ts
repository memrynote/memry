// `e2e_pdf_inspect` round trip (Step 34, #3551): the app's own PDF worker (the `memry-ml-worker`
// sidecar, pdfium) reads a known PDF back as page sizes, text, ink margins and 72 DPI renders, the
// measurements the export fidelity specs assert on. Runs where the e2e build has the worker and
// pdfium (`fileTextSkipReason`).
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { appReady } from '../../harness/app-ready'
import { fileTextSkipReason } from '../../harness/file-text'
import { PDF_RENDER_ROOT, pdfInspect } from '../../harness/pdf-inspect'
import { test, expect } from '../../harness/test'

const fixture = (name: string): string =>
  fileURLToPath(
    new URL(`../../../../../crates/memry-ml-worker/tests/fixtures/${name}`, import.meta.url)
  )

/** Width and height from a PNG's IHDR. */
function pngSize(path: string): [number, number] {
  const png = readFileSync(path)
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

test('a PDF reads back as page sizes, text, ink margins and renders', async ({ app, page }) => {
  const unavailable = fileTextSkipReason()
  test.skip(unavailable !== null, unavailable ?? '')
  await appReady(page)
  const renders = join(PDF_RENDER_ROOT, 'pdf-inspect-two-pages')
  rmSync(renders, { recursive: true, force: true })

  const { pages } = await pdfInspect(app, fixture('two-pages.pdf'), 'pdf-inspect-two-pages')

  expect(pages.map((p) => [p.widthPt, p.heightPt])).toEqual([
    [612, 792],
    [792, 612]
  ])
  expect(pages[0].text).toContain('Alpha harbor lantern')
  expect(pages[1].text).toContain('Beta orchard compass')
  for (const [index, inspected] of pages.entries()) {
    const ink = inspected.ink
    expect(ink).not.toBeNull()
    if (ink === null) continue
    for (const margin of [ink.left, ink.top, ink.right, ink.bottom]) {
      expect(margin).toBeGreaterThan(0)
    }
    expect(ink.left + ink.right).toBeLessThan(inspected.widthPt)
    expect(ink.top + ink.bottom).toBeLessThan(inspected.heightPt)
    expect(inspected.tintedRatio).toBeGreaterThanOrEqual(0)
    expect(inspected.saturatedRatio).toBeLessThan(1)
    const render = join(renders, `page-${index + 1}.png`)
    expect(existsSync(render)).toBe(true)
    expect(pngSize(render)).toEqual([inspected.widthPt, inspected.heightPt])
  }
})

test('a file that is not a PDF fails the inspection', async ({ app, page }) => {
  const unavailable = fileTextSkipReason()
  test.skip(unavailable !== null, unavailable ?? '')
  await appReady(page)
  const outcome = await pdfInspect(app, fixture('corrupt.pdf')).then(
    () => 'resolved',
    (error: unknown) => String(error)
  )
  expect(outcome).toMatch(/pdf_inspect.*could not be opened/)
})
