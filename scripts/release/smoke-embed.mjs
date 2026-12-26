#!/usr/bin/env node
// Starts a memry-ml-worker built with the `embed` feature, loads the embedding model from the
// cache dir (the transformers.js layout, `<cache>/<repo>/<file>`) and embeds one string, speaking
// the worker's frames through smoke-worker.mjs. A worker built without `embed` fails the load.
// Usage: node scripts/release/smoke-embed.mjs <worker> <pdfium-dir> <model-cache>
import path from 'node:path'

import { isMain } from './is-main.mjs'
import {
  DONE,
  EMBED_LOAD,
  EMBED_TEXT,
  EMBEDDED,
  exchange,
  expectOp,
  frame,
  READY,
  SHUTDOWN,
  str
} from './smoke-worker.mjs'

/** crates/memry-ml-worker/src/op.rs `EMBEDDING_DIMENSION`. */
const DIMENSION = 256

if (isMain(import.meta)) {
  const [worker, pdfium, cache] = process.argv.slice(2)
  if (!worker || !pdfium || !cache) {
    console.error('usage: smoke-embed.mjs <worker> <pdfium-dir> <model-cache>')
    process.exit(2)
  }
  const answers = await exchange(
    path.resolve(worker),
    ['--pdfium-dir', path.resolve(pdfium), '--model-cache', path.resolve(cache)],
    [
      () => frame(EMBED_LOAD, 1),
      () => frame(EMBED_TEXT, 2, str('the quick brown fox jumps over the lazy dog')),
      () => frame(SHUTDOWN, 3)
    ]
  )
  expectOp(answers[0], READY, 'ready')
  expectOp(answers[1], DONE, 'load the embedding model')
  const embedded = expectOp(answers[2], EMBEDDED, 'embed one string')
  const values = Array.from({ length: embedded.length / 4 }, (_, i) => embedded.readFloatBE(4 * i))
  const norm = Math.hypot(...values)
  if (values.length !== DIMENSION || !values.every(Number.isFinite) || !(norm > 0)) {
    throw new Error(`embedded ${values.length} values with norm ${norm}`)
  }
  console.log(`worker embeds: ${worker} returned ${values.length} values, norm ${norm.toFixed(4)}`)
}
