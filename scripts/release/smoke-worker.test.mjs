// smoke-worker.mjs runs only in release and rehearsal jobs, so its copy of the worker's op codes
// and frame header could drift from the Rust worker and fail only during a release. This pins
// each copy to its Rust twin on every Tauri PR.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  DONE,
  EMBED_LOAD,
  EMBED_TEXT,
  EMBEDDED,
  FAILED,
  frame,
  HEADER_LEN,
  PDF_OPEN,
  PDF_OPENED,
  PDF_PAGE_TEXT,
  READY,
  SHUTDOWN,
  str,
  TEXT
} from './smoke-worker.mjs'

const workerSrc = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../crates/memry-ml-worker/src'
)
const rust = (file) => readFileSync(path.join(workerSrc, file), 'utf8')

/** Every `const NAME: u8 = 0x..;` in op.rs and op/response.rs, by name. */
function rustOps() {
  const ops = {}
  for (const file of ['op.rs', 'op/response.rs']) {
    for (const [, name, hex] of rust(file).matchAll(
      /^\s*(?:pub(?:\([a-z]+\))?\s+)?const\s+([A-Z_]+):\s*u8\s*=\s*0x([0-9a-fA-F]+);/gm
    )) {
      ops[name] = Number.parseInt(hex, 16)
    }
  }
  return ops
}

describe('smoke-worker', () => {
  it('uses the op codes of crates/memry-ml-worker/src/op.rs', () => {
    const ops = rustOps()
    const js = {
      PDF_OPEN,
      PDF_PAGE_TEXT,
      SHUTDOWN,
      EMBED_LOAD,
      EMBED_TEXT,
      READY,
      PDF_OPENED,
      TEXT,
      DONE,
      EMBEDDED,
      FAILED
    }
    for (const [name, value] of Object.entries(js)) {
      assert.equal(
        value,
        ops[name],
        `${name} is 0x${value.toString(16)} here, op.rs has 0x${ops[name]?.toString(16)}`
      )
    }
  })

  it('uses the HEADER_LEN of crates/memry-ml-worker/src/frame.rs', () => {
    const match = rust('frame.rs').match(/const\s+HEADER_LEN:\s*u32\s*=\s*(\d+);/)
    assert.ok(match, 'frame.rs declares HEADER_LEN')
    assert.equal(HEADER_LEN, Number(match[1]))
  })

  it('frames a request as length, op, id, then the payload', () => {
    assert.equal(
      frame(PDF_OPEN, 1, str('a.pdf')).toString('hex'),
      [
        '0000000e', // 14 bytes follow: op, id, then the payload
        '01', // PDF_OPEN
        '00000001', // request id
        '00000005', // the path's byte length
        Buffer.from('a.pdf').toString('hex')
      ].join('')
    )
  })
})
