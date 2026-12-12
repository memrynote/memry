#!/usr/bin/env node
// Regenerates this OS's entry of `e2e/fixtures/export-pdf-baselines.json` (Step 34, #3551): what
// Electron's PDF export makes of the five `fixtures/export-pdf` notes at A4, Letter and Legal,
// measured with the Tauri e2e build's `e2e_pdf_inspect`, so the Tauri fidelity spec compares
// against the app it replaces. Baselines are per OS (`platforms.<process.platform>`), because the
// export's font stack resolves to each OS's own fonts; the other OSes' entries are kept. Only
// measurements are written, no PDFs.
//
//   node e2e/scripts/export-pdf-baselines.mjs \
//     --electron <checkout of main, `apps/desktop` built with `electron-vite build`> \
//     --tauri <e2e build of feat/tauri-v2, memry-ml-worker and resources/pdfium beside it>
//
// Electron and the Tauri app run sandboxed: a throwaway vault, userData and temp dir under one
// `mkdtemp` directory, removed at the end, and an `e2e-<uuid>` keychain suffix whose items are
// purged. Electron shows a window; claim the host UI first.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { arch, platform, release, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const FIXTURES = fileURLToPath(new URL('../fixtures/export-pdf', import.meta.url))
const OUTPUT = fileURLToPath(new URL('../fixtures/export-pdf-baselines.json', import.meta.url))
const NOTES = ['headings', 'code', 'table', 'image', 'long']
const SIZES = ['A4', 'Letter', 'Legal']
/** `KEYCHAIN_ENTRIES` of `packages/contracts/src/crypto.ts`, suffixed with `MEMRY_DEVICE`. */
const KEYCHAIN_ACCOUNTS = [
  'master-key',
  'device-signing-key',
  'access-token',
  'refresh-token',
  'setup-token'
]

const { values } = parseArgs({
  options: { electron: { type: 'string' }, tauri: { type: 'string' } }
})
if (!values.electron || !values.tauri) {
  console.error('usage: export-pdf-baselines.mjs --electron <main checkout> --tauri <e2e binary>')
  process.exit(2)
}
const electronCheckout = resolve(values.electron)
const tauriBinary = resolve(values.tauri)

const git = (cwd, ...args) =>
  spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).stdout.trim()

const round = (value, digits) => Number(value.toFixed(digits))

async function poll(what, check, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check().catch(() => undefined)
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 250))
  }
}

/** Exports every note at every size from Electron's `notes:export-pdf` into `pdfDir`. */
async function exportFromElectron(root, pdfDir) {
  const desktop = join(electronCheckout, 'apps/desktop')
  const require = createRequire(join(desktop, 'package.json'))
  const { _electron } = require('@playwright/test')
  const vault = join(root, 'vault')
  for (const dir of ['.memry', 'notes', 'journal']) mkdirSync(join(vault, dir), { recursive: true })
  for (const name of readdirSync(FIXTURES)) {
    copyFileSync(join(FIXTURES, name), join(vault, 'notes', name))
  }
  const userData = join(root, 'electron-user-data')
  const device = `e2e-${randomUUID()}-A`
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    TEST_VAULT_PATH: vault,
    MEMRY_TEST_LOG_DIR: join(userData, 'logs'),
    MEMRY_DEVICE: device,
    TMPDIR: join(root, 'tmp')
  }
  delete env.ELECTRON_RUN_AS_NODE
  mkdirSync(env.TMPDIR, { recursive: true })
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: [`--user-data-dir=${userData}`, join(desktop, 'out/main/index.js')],
    env
  })
  try {
    const page = await app.firstWindow({ timeout: 60_000 })
    const versions = await app.evaluate(() => ({
      electron: process.versions.electron,
      chromium: process.versions.chrome
    }))
    await poll('the vault', () =>
      page.evaluate(async () => (await window.api.vault.getStatus())?.isOpen)
    )
    const ids = {}
    for (const note of NOTES) {
      ids[note] = await poll(`notes/${note}.md`, () =>
        page.evaluate(
          async (path) => (await window.api.notes.getByPath(path))?.id,
          `notes/${note}.md`
        )
      )
    }
    for (const note of NOTES) {
      for (const pageSize of SIZES) {
        const target = join(pdfDir, `${note}-${pageSize}.pdf`)
        // The handler always asks through the save dialog (#7292 retired `outputPath`), so the
        // dialog answers with the target, as the Electron e2e specs do.
        await app.evaluate(({ dialog }, filePath) => {
          dialog.showSaveDialog = async () => ({ canceled: false, filePath })
        }, target)
        const result = await page.evaluate((input) => window.api.notes.exportPdf(input), {
          noteId: ids[note],
          includeMetadata: true,
          pageSize
        })
        if (!result.success) throw new Error(`${note} ${pageSize}: ${result.error}`)
      }
    }
    return versions
  } finally {
    await app.close().catch(() => app.process()?.kill('SIGKILL'))
    if (platform() === 'darwin') {
      for (const account of KEYCHAIN_ACCOUNTS) {
        spawnSync(
          'security',
          ['delete-generic-password', '-s', 'com.memry.sync', '-a', `${account}-${device}`],
          {
            stdio: 'ignore'
          }
        )
      }
    }
  }
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}

async function webdriver(port, method, path, body, timeoutMs = 10_000) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const { value } = await response.json()
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`)
  return value
}

// `invokeTest` of `e2e/harness/invoke-test.ts`.
const INVOKE = `
  const [name, args, done] = arguments;
  window.__TAURI__.core.invoke(name, args).then(
    (value) => done({ ok: true, value }),
    (failure) => done({ ok: false, failure })
  );
`

/** Reads every PDF in `pdfDir` through the Tauri e2e build's `e2e_pdf_inspect`. */
async function inspectWithTauri(root, pdfDir) {
  const port = await freePort()
  const temp = join(root, 'tauri-tmp')
  mkdirSync(temp, { recursive: true })
  const child = spawn(tauriBinary, [], {
    env: { ...process.env, MEMRY_E2E: '1', TAURI_WEBDRIVER_PORT: String(port), TMPDIR: temp },
    stdio: 'ignore'
  })
  try {
    await poll(
      'the Tauri WebDriver',
      async () => (await webdriver(port, 'GET', '/status')).ready,
      120_000
    )
    const { sessionId } = await webdriver(
      port,
      'POST',
      '/session',
      { capabilities: { alwaysMatch: { browserName: 'tauri' } } },
      60_000
    )
    await webdriver(port, 'POST', `/session/${sessionId}/timeouts`, { script: 120_000 })
    await poll(
      'window.__TAURI__',
      () =>
        webdriver(port, 'POST', `/session/${sessionId}/execute/sync`, {
          script: 'return Boolean(window.__TAURI__)',
          args: []
        }),
      180_000
    )
    const inspected = {}
    for (const note of NOTES) {
      for (const pageSize of SIZES) {
        const outcome = await webdriver(
          port,
          'POST',
          `/session/${sessionId}/execute/async`,
          {
            script: INVOKE,
            args: ['e2e_pdf_inspect', { path: join(pdfDir, `${note}-${pageSize}.pdf`) }]
          },
          120_000
        )
        if (!outcome.ok) throw new Error(`${note} ${pageSize}: ${JSON.stringify(outcome.failure)}`)
        inspected[`${note}-${pageSize}`] = outcome.value
      }
    }
    return inspected
  } finally {
    child.kill('SIGKILL')
  }
}

const lines = (text) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

/** The measurements the fidelity spec compares: no page text beyond the first and last line. */
function measure({ pages }) {
  const inked = pages.filter((p) => p.ink !== null)
  const first = inked[0]
  const last = inked.at(-1)
  return {
    pageCount: pages.length,
    pageSize: { widthPt: round(pages[0].widthPt, 2), heightPt: round(pages[0].heightPt, 2) },
    blankPages: pages.flatMap((p, i) => (p.ink === null ? [i + 1] : [])),
    firstLine: { text: lines(first.text)[0] ?? '', topPt: round(first.ink.top, 1) },
    lastLine: { text: lines(last.text).at(-1) ?? '', bottomPt: round(last.ink.bottom, 1) },
    pages: pages.map((p) => ({
      widthPt: round(p.widthPt, 2),
      heightPt: round(p.heightPt, 2),
      // A fixed side order: the inspection's keys arrive in no stable order.
      ink:
        p.ink === null
          ? null
          : {
              left: round(p.ink.left, 1),
              top: round(p.ink.top, 1),
              right: round(p.ink.right, 1),
              bottom: round(p.ink.bottom, 1)
            },
      tintedRatio: round(p.tintedRatio, 4),
      saturatedRatio: round(p.saturatedRatio, 4)
    }))
  }
}

const root = mkdtempSync(join(tmpdir(), 'memry-pdf-baselines-'))
try {
  const pdfDir = join(root, 'pdf')
  mkdirSync(pdfDir)
  const versions = await exportFromElectron(root, pdfDir)
  const inspected = await inspectWithTauri(root, pdfDir)
  const notes = {}
  for (const note of NOTES) {
    notes[note] = {}
    for (const pageSize of SIZES) notes[note][pageSize] = measure(inspected[`${note}-${pageSize}`])
  }
  const baselines = {
    source: {
      electronCommit: git(electronCheckout, 'rev-parse', 'HEAD'),
      electron: versions.electron,
      chromium: versions.chromium,
      machine: `${platform()}-${arch()} ${release()}`,
      measuredWith: 'e2e_pdf_inspect (72 DPI renders, pdfium)',
      regenerate:
        'node apps/desktop-tauri/e2e/scripts/export-pdf-baselines.mjs --electron <main checkout> --tauri <e2e build>'
    },
    export: {
      handler: 'notes:export-pdf',
      includeMetadata: true,
      marginsIn: 0.5,
      printBackground: true
    },
    notes
  }
  const file = existsSync(OUTPUT)
    ? JSON.parse(readFileSync(OUTPUT, 'utf8'))
    : { default: platform(), platforms: {} }
  file.platforms[platform()] = baselines
  writeFileSync(OUTPUT, `${JSON.stringify(file, null, 2)}\n`)
  console.log(`wrote ${OUTPUT}`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
