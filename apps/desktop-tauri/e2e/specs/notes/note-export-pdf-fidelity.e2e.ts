// PDF export fidelity against Electron (Step 34, #3551). The five `fixtures/export-pdf` notes,
// copied into the vault as Electron's baseline run copied them (the note title is the file name),
// are exported at A4, Letter and Legal with the header on (the Export dialog's default) and read
// back through `e2e_pdf_inspect`. Each export is held to what Electron's `printToPDF` made of the
// same note on the same OS, or on macOS where no baseline of the OS exists
// (`fixtures/export-pdf-baselines.json`):
//
// - page count within 1 of Electron's;
// - page size the ISO or US size within 1 pt (Electron's Chromium rounds A4 to 595.92 x 842.88,
//   Tauri prints the ISO size, so sizes are not compared with the baseline);
// - no blank page, page 1 included;
// - every side of every page clear of the 36 pt (0.5 in) margin, within 4 pt; the left and top
//   ink within 4 pt of the range Electron's pages span. The right and bottom ink follow where lines
//   and pages break, so only the margin holds them. The table page's left ink is held to the
//   margin instead of Electron's 67 pt: Electron shrinks the overflowing page, centres the capped
//   body in it and cuts the table's last column off at the right margin (#7470); Tauri prints the
//   table whole (`shell/pdf::print_styles`), so a cut table shows here as a left ink far in;
// - the code and table notes at least half Electron's light-grey background, the image note at
//   least half Electron's colour, and no colour on the notes without an image;
// - every cell of the table's last column in the text (pdfium on macOS also reads glyphs cut off
//   at the page edge, so there the left ink above is what catches a cut table);
// - the title on page 1 and Electron's last line on the last page.
//
// Every mismatch of a note is collected before the test fails, and each leg's measurements are
// written next to the renders (`test-results/e2e/pdf-renders/fidelity-<platform>/<note>.json`).
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { arch, platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  EXPORT_FIXTURE_NOTES,
  type ExportFixtureNote,
  PAGE_SIZES,
  type PageSize,
  SIZES,
  exportFixture,
  exportPdfTo
} from '../../harness/export-pdf'
import { pdfWorkerSkipReason } from '../../harness/file-text'
import { PDF_RENDER_ROOT, type PdfPageInspection, pdfInspect } from '../../harness/pdf-inspect'
import { getNoteByPath, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { pollUntil } from '../../harness/wait'

const BASELINE_PATH = fileURLToPath(
  new URL('../../fixtures/export-pdf-baselines.json', import.meta.url)
)

/** The page margin of the export (`marginsIn` 0.5), in points. */
const MARGIN_PT = 36
/** How far a measured margin may stray, in points. */
const MARGIN_TOLERANCE_PT = 4
const SIZE_TOLERANCE_PT = 1
/** The most colour a note without an image may show (Electron: 0 on every such page). */
const NO_COLOUR_CEILING = 0.001

const MEASUREMENTS = join(PDF_RENDER_ROOT, `fidelity-${platform()}-${arch()}`)

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Checks independent of Electron's measurements. */
function printProblems(
  note: ExportFixtureNote,
  size: PageSize,
  pages: PdfPageInspection[]
): string[] {
  const out: string[] = []
  const at = `${note} ${size}`
  const [width, height] = SIZES[size]
  for (const [index, page] of pages.entries()) {
    const where = `${at} page ${index + 1}`
    if (
      Math.abs(page.widthPt - width) > SIZE_TOLERANCE_PT ||
      Math.abs(page.heightPt - height) > SIZE_TOLERANCE_PT
    ) {
      out.push(`${where}: ${page.widthPt} x ${page.heightPt} pt, not ${width} x ${height}`)
    }
    if (page.ink === null) {
      out.push(`${where}: blank`)
      continue
    }
    for (const side of ['left', 'top', 'right', 'bottom'] as const) {
      if (page.ink[side] < MARGIN_PT - MARGIN_TOLERANCE_PT) {
        out.push(`${where}: ink ${page.ink[side]} pt from the ${side} edge, inside the margin`)
      }
    }
  }
  const saturated = Math.max(...pages.map((page) => page.saturatedRatio))
  if (note !== 'image' && saturated > NO_COLOUR_CEILING) {
    out.push(`${at}: colour ${saturated} on a note without an image`)
  }
  if (note === 'table') {
    const text = oneLine(pages.map((p) => p.text).join(' '))
    for (const cell of ['Lastcolumn', ...Array.from({ length: 12 }, (_, i) => `LASTCELL${i}`)]) {
      if (!text.includes(cell)) out.push(`${at}: the table's last column lost "${cell}"`)
    }
  }
  return out
}

/** Copies the fixture note into the vault's `notes/` and answers its id once the vault lists it. */
async function seedFixture(
  page: Page,
  vaultPath: string,
  note: ExportFixtureNote
): Promise<string> {
  const files = note === 'image' ? ['image.md', 'image.png'] : [`${note}.md`]
  for (const file of files) copyFileSync(exportFixture(file), join(vaultPath, 'notes', file))
  // `getNoteByPath` answers null until the watcher has indexed the file; pollUntil stops on a
  // value other than undefined or false.
  const seeded = await pollUntil(
    async () => (await getNoteByPath(page, `notes/${note}.md`)) ?? undefined,
    { timeoutMs: 30_000 }
  )
  if (!seeded) throw new Error(`notes/${note}.md is not listed`)
  return seeded.id
}

for (const note of EXPORT_FIXTURE_NOTES) {
  test(`the ${note} note prints as Electron printed it`, async ({ app, page, testVaultPath }) => {
    const unavailable = pdfWorkerSkipReason()
    test.skip(unavailable !== null, unavailable ?? '')
    test.slow()
    await vaultOpen(page)
    const noteId = await seedFixture(page, testVaultPath, note)
    const dir = mkdtempSync(join(tmpdir(), 'memry-export-fidelity-'))
    const problems: string[] = []
    const measured: Record<string, unknown> = {}
    try {
      for (const size of PAGE_SIZES) {
        const out = join(dir, `${note}-${size}.pdf`)
        const result = await exportPdfTo(
          app,
          page,
          { noteId, includeMetadata: true, pageSize: size },
          out
        )
        expect(result).toEqual({ success: true, path: out })
        const renders = `fidelity-${platform()}-${arch()}-${note}-${size}`
        rmSync(join(PDF_RENDER_ROOT, renders), { recursive: true, force: true })
        const { pages, mismatches } = await pdfInspect(app, out, renders, {
          path: BASELINE_PATH,
          note,
          size
        })
        measured[size] = pages.map(({ text, ...rest }) => ({
          ...rest,
          textStart: oneLine(text).slice(0, 80)
        }))
        if (!mismatches) throw new Error('PDF worker returned no Electron comparison')
        problems.push(...mismatches, ...printProblems(note, size, pages))
      }
    } finally {
      mkdirSync(MEASUREMENTS, { recursive: true })
      writeFileSync(join(MEASUREMENTS, `${note}.json`), JSON.stringify(measured, null, 2))
      rmSync(dir, { recursive: true, force: true })
    }
    expect(problems).toEqual([])
  })
}
