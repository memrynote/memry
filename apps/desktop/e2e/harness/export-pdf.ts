// PDF export as the export specs drive it (Step 34, #3551): `notes_export_pdf` with the save
// dialog answered from the e2e dialog queue, and the fixture notes Electron's baselines were
// measured on (`fixtures/export-pdf`, `fixtures/export-pdf-baselines.json`).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { invokeTest } from './invoke-test'
import type { Page } from './pw-compat/page'
import type { TauriApp } from './tauri-lifecycle'
import { invoke } from './vault-commands'

/** `ExportNoteInput` of `commands/export.rs`. */
export interface ExportInput {
  noteId: string
  includeMetadata?: boolean
  pageSize?: PageSize
}

export interface ExportResult {
  success: boolean
  path?: string
  code?: 'cancelled' | 'not_found' | 'failed'
  error?: string
}

/** The ISO and US page sizes Tauri prints, in points. */
export const SIZES = {
  A4: [595.28, 841.89],
  Letter: [612, 792],
  Legal: [612, 1008]
} as const

export type PageSize = keyof typeof SIZES

export const PAGE_SIZES = Object.keys(SIZES) as PageSize[]

/** The five notes of `fixtures/export-pdf`, each a `<name>.md`; `image.md` embeds `image.png`. */
export const EXPORT_FIXTURE_NOTES = ['headings', 'code', 'table', 'image', 'long'] as const

export type ExportFixtureNote = (typeof EXPORT_FIXTURE_NOTES)[number]

/** A file of `fixtures/export-pdf`. */
export const exportFixture = (name: string): string =>
  fileURLToPath(new URL(`../fixtures/export-pdf/${name}`, import.meta.url))

export const readExportFixture = (name: string): string => readFileSync(exportFixture(name), 'utf8')

export const exportPdf = (page: Page, input: ExportInput) =>
  invoke<ExportResult>(page, 'notes_export_pdf', { input })

/** The export with the save dialog answering `out`. */
export async function exportPdfTo(
  app: TauriApp,
  page: Page,
  input: ExportInput,
  out: string
): Promise<ExportResult> {
  await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'SaveFile', paths: [out] })
  return exportPdf(page, input)
}
