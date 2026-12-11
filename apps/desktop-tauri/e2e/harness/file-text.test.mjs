import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { fileTextSkipReason, pdfWorkerSkipReason } from './file-text.ts'

// The checkout's pdfium, which the e2e legs place before this step and a local run fetches with
// `node scripts/fetch-pdfium.mjs`. The worker is a stand-in file next to a stand-in binary.
const PDFIUM_DIR = fileURLToPath(new URL('../../src-tauri/resources/pdfium', import.meta.url))
const pdfium =
  existsSync(PDFIUM_DIR) && readdirSync(PDFIUM_DIR).some((name) => /pdfium/i.test(name))
const ENV = ['MEMRY_E2E_BINARY', 'MEMRY_E2E_PDF_WORKER', 'MEMRY_E2E_FILE_TEXT']

function appDir(t, { worker }) {
  const dir = mkdtempSync(join(tmpdir(), 'memry-file-text-'))
  const saved = Object.fromEntries(ENV.map((key) => [key, process.env[key]]))
  for (const key of ENV) delete process.env[key]
  process.env.MEMRY_E2E_BINARY = join(dir, 'memrynote')
  const name = process.platform === 'win32' ? 'memry-ml-worker.exe' : 'memry-ml-worker'
  if (worker) writeFileSync(join(dir, name), '')
  t.after(() => {
    for (const key of ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    rmSync(dir, { recursive: true, force: true })
  })
}

test(
  'a pdf-only leg runs the PDF specs and skips the OCR ones',
  { skip: !pdfium && 'no pdfium in the checkout' },
  (t) => {
    appDir(t, { worker: true })
    process.env.MEMRY_E2E_PDF_WORKER = '1'
    assert.equal(pdfWorkerSkipReason(), null)
    assert.match(fileTextSkipReason() ?? '', /MEMRY_E2E_FILE_TEXT is unset/)
  }
)

test('an OCR leg runs both', { skip: !pdfium && 'no pdfium in the checkout' }, (t) => {
  appDir(t, { worker: true })
  process.env.MEMRY_E2E_FILE_TEXT = '1'
  assert.equal(pdfWorkerSkipReason(), null)
  assert.equal(fileTextSkipReason(), null)
})

test('a leg that promises the worker and lacks it fails instead of skipping', (t) => {
  appDir(t, { worker: false })
  process.env.MEMRY_E2E_PDF_WORKER = '1'
  assert.throws(() => pdfWorkerSkipReason(), /memry-ml-worker or pdfium is missing/)
  delete process.env.MEMRY_E2E_PDF_WORKER
  process.env.MEMRY_E2E_FILE_TEXT = '1'
  assert.throws(() => pdfWorkerSkipReason(), /memry-ml-worker or pdfium is missing/)
  assert.throws(() => fileTextSkipReason(), /memry-ml-worker or pdfium is missing/)
})

test('a run with no worker and no promise skips both', (t) => {
  appDir(t, { worker: false })
  assert.match(pdfWorkerSkipReason() ?? '', /no memry-ml-worker sidecar or pdfium/)
  assert.match(fileTextSkipReason() ?? '', /MEMRY_E2E_FILE_TEXT is unset/)
})
