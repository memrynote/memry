import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { binaryPath } from './app-process.ts'

const PDFIUM_DIR = fileURLToPath(new URL('../../src-tauri/resources/pdfium', import.meta.url))

function workerAndPdfium(): boolean {
  const worker = join(
    dirname(binaryPath()),
    process.platform === 'win32' ? 'memry-ml-worker.exe' : 'memry-ml-worker'
  )
  return (
    existsSync(worker) &&
    existsSync(PDFIUM_DIR) &&
    readdirSync(PDFIUM_DIR).some((name) => /pdfium/i.test(name) && !name.endsWith('.md'))
  )
}

/**
 * Throws unless the app under test can read a PDF: the `memry-ml-worker` sidecar sits next to the
 * binary (`WorkerPaths::new`) and pdfium is in the checkout's resources, where a debug build
 * looks. `pnpm build:e2e` builds neither. Every e2e leg of `desktop-tauri-ci.yml` builds both and
 * sets `MEMRY_E2E_PDF_WORKER=1`, and a missing worker or pdfium fails the spec there. Any other
 * run (a local `pnpm test:e2e`) skips it. Returns the skip reason, or null when the spec runs.
 */
export function pdfWorkerSkipReason(): string | null {
  if (workerAndPdfium()) return null
  if (process.env.MEMRY_E2E_PDF_WORKER === '1' || process.env.MEMRY_E2E_FILE_TEXT === '1') {
    throw new Error(
      'MEMRY_E2E_PDF_WORKER=1 or MEMRY_E2E_FILE_TEXT=1, but memry-ml-worker or pdfium is missing: the CI leg did not build them'
    )
  }
  return 'the e2e build has no memry-ml-worker sidecar or pdfium (the CI e2e legs build them)'
}

/**
 * As [`pdfWorkerSkipReason`], for a spec that also needs OCR. Whether the worker was built with
 * `ocr` cannot be seen from its file, so only a run that sets `MEMRY_E2E_FILE_TEXT=1` (the
 * windows-arm64 leg, which builds `pdf,ocr`; a VM run of its artifact sets it by hand) runs the
 * spec, and a missing worker or pdfium fails it there. Every other run skips it, including the
 * legs whose worker reads PDFs only.
 */
export function fileTextSkipReason(): string | null {
  if (process.env.MEMRY_E2E_FILE_TEXT !== '1') {
    return 'MEMRY_E2E_FILE_TEXT is unset: this run has no memry-ml-worker built with `ocr`'
  }
  if (workerAndPdfium()) return null
  throw new Error(
    'MEMRY_E2E_FILE_TEXT=1 but memry-ml-worker or pdfium is missing: the CI leg did not build them'
  )
}
