import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { filterSpecs } from './changed-specs.mjs'

const here = dirname(fileURLToPath(import.meta.url))

test('changed-specs keeps only spec files', () => {
  assert.deepEqual(
    filterSpecs([
      'e2e/specs/shell/startup.e2e.ts',
      'e2e/specs/shell/notes.md',
      'e2e/harness/test.ts',
      ''
    ]),
    ['e2e/specs/shell/startup.e2e.ts']
  )
})

// The e2e model leg downloads what e2e/models.lock pins; the app then checks the same files against
// its own pins, so a lock that drifted from them would fail the leg only after a ~700 MB download.
test('models.lock pins the files the app pins', () => {
  const crates = join(here, '../../../../crates')
  const rust = (path) => readFileSync(join(crates, path), 'utf8')
  const str = (source, name) => source.match(new RegExp(`const ${name}: &str = "([^"]+)"`))[1]
  const files = rust('memry-ml/src/files.rs')
  const embedding = new Map(
    [
      ...files.matchAll(
        /ModelFile \{\s*path: "([^"]+)",\s*size: ([\d_]+),\s*sha256: "([0-9a-f]{64})",\s*\}/g
      )
    ].map(([, path, size, sha256]) => [path, `${sha256} ${size.replaceAll('_', '')}`])
  )
  const voice = rust('memry-desktop/src/services/voice/model.rs')
  const voiceSize = voice.match(/const SIZE: u64 = ([\d_]+);/)[1].replaceAll('_', '')
  const expected = [
    ...['tokenizer.json', 'onnx/model_q4.onnx', 'onnx/model_q4.onnx_data'].map(
      (path) =>
        `${embedding.get(path)} ${str(files, 'MODEL_REPO')} ${str(files, 'MODEL_REVISION')} ${path}`
    ),
    `${str(voice, 'SHA256')} ${voiceSize} ${str(voice, 'REPO')} ${str(voice, 'REVISION')} ${str(voice, 'FILE')}`
  ]
  const lock = readFileSync(join(here, '../models.lock'), 'utf8')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
  assert.deepEqual(lock, expected)
})
