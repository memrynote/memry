#!/usr/bin/env node
// Starts the bundled memry-ml-worker against the bundled pdfium and opens one PDF, speaking the
// worker's frames (crates/memry-ml-worker/src/frame.rs, op.rs). On macOS this runs the signed
// worker under the hardened runtime, so library validation must accept the signed pdfium dylib.
// Usage: node scripts/release/smoke-worker.mjs <payload-dir> <windows|macos|linux> <pdf>
import { spawn } from 'node:child_process'
import path from 'node:path'

import { MANIFEST } from './assert-payload.mjs'
import { isMain } from './is-main.mjs'

// Twins of crates/memry-ml-worker/src/op.rs and frame.rs `HEADER_LEN`; smoke-worker.test.mjs
// fails when one of them drifts, so a renumbered op breaks a PR instead of a release.
export const PDF_OPEN = 0x01
export const PDF_PAGE_TEXT = 0x02
export const SHUTDOWN = 0x0f
export const EMBED_LOAD = 0x10
export const EMBED_TEXT = 0x11
export const READY = 0x80
export const PDF_OPENED = 0x81
export const TEXT = 0x82
export const DONE = 0x84
export const EMBEDDED = 0x85
export const FAILED = 0xff
/** The op code and the request id, after the 4-byte length. */
export const HEADER_LEN = 5

export function frame(op, id, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(4 + HEADER_LEN)
  head.writeUInt32BE(HEADER_LEN + payload.length, 0)
  head.writeUInt8(op, 4)
  head.writeUInt32BE(id, 5)
  return Buffer.concat([head, payload])
}

export function u32s(...values) {
  const out = Buffer.alloc(4 * values.length)
  values.forEach((value, i) => out.writeUInt32BE(value, 4 * i))
  return out
}
export const str = (value) => Buffer.concat([u32s(Buffer.byteLength(value)), Buffer.from(value)])

/** The worker's answers, in order: `{ op, id, payload }`. Each request is built from the answers so far. */
export async function exchange(worker, args, requests) {
  // A worker that never answers is killed, so the job fails here instead of at its timeout.
  const child = spawn(worker, args, { stdio: ['pipe', 'pipe', 'inherit'], timeout: 120_000 })
  const exited = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', (code, signal) => resolve({ code, signal }))
  })
  const answers = []
  let buffered = Buffer.alloc(0)
  let next = 0
  child.stdout.on('data', (chunk) => {
    buffered = Buffer.concat([buffered, chunk])
    while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUInt32BE(0)) {
      const len = buffered.readUInt32BE(0)
      const answer = {
        op: buffered.readUInt8(4),
        id: buffered.readUInt32BE(5),
        payload: buffered.subarray(4 + HEADER_LEN, 4 + len)
      }
      buffered = buffered.subarray(4 + len)
      answers.push(answer)
      if (next < requests.length) child.stdin.write(requests[next++](answers))
      else child.stdin.end()
    }
  })
  const { code, signal } = await exited
  if (code !== 0) throw new Error(`the worker exited with ${code ?? signal}`)
  return answers
}

export function expectOp(answer, op, what) {
  if (answer?.op === op) return answer.payload
  const reason =
    answer?.op === FAILED
      ? answer.payload.subarray(4).toString()
      : `op 0x${answer?.op?.toString(16)}`
  throw new Error(`${what}: ${reason}`)
}

/** The document id in the worker's `PDF_OPENED` answer. */
const docOf = (answers) => answers[1].payload.readUInt32BE(0)

if (isMain(import.meta)) {
  const [root, platform, pdf] = process.argv.slice(2)
  const entry = MANIFEST.platforms[platform]
  if (!root || !entry || !pdf) {
    console.error('usage: smoke-worker.mjs <payload-dir> <windows|macos|linux> <pdf>')
    process.exit(2)
  }
  const suffix = platform === 'windows' ? '.exe' : ''
  const worker = path.resolve(root, entry.binDir, `memry-ml-worker${suffix}`)
  const pdfium = path.resolve(root, entry.resourceDir, 'pdfium')
  const answers = await exchange(
    worker,
    ['--pdfium-dir', pdfium],
    [
      () => frame(PDF_OPEN, 1, str(path.resolve(pdf))),
      (got) => frame(PDF_PAGE_TEXT, 2, u32s(docOf(got), 1)),
      () => frame(SHUTDOWN, 3)
    ]
  )
  expectOp(answers[0], READY, 'ready')
  const opened = expectOp(answers[1], PDF_OPENED, 'open the PDF')
  const text = expectOp(answers[2], TEXT, 'page 1 text')
  const pages = opened.readUInt32BE(4)
  const chars = text.readUInt32BE(0)
  if (pages < 1 || chars < 1) throw new Error(`opened ${pages} pages with ${chars} bytes of text`)
  console.log(
    `worker ok: ${worker} opened ${path.basename(pdf)} (${pages} pages, page 1 ${chars} bytes of text)`
  )
}
