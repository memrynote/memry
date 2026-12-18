import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import assert from 'node:assert/strict'
const [source, root] = process.argv.slice(2)
const read = (p) => readFileSync(resolve(source, p), 'utf8')
for (const [file, name] of [
  ['seed-data/date', 'date'],
  ['seed-data/bulk-notes', 'bulk'],
  ['seed-vault/file-writer', 'writer']
]) {
  const js = stripTypeScriptTypes(read('apps/desktop/scripts/' + file + '.ts'))
  writeFileSync(resolve(root, name + '.mjs'), js.replace("from './date'", "from './date.mjs'"), {
    flag: 'wx'
  })
}
const { generateBulkVault } = await import(pathToFileURL(resolve(root, 'bulk.mjs')))
const { writeNoteFiles } = await import(pathToFileURL(resolve(root, 'writer.mjs')))
const expected = JSON.parse(read('crates/xtask/tests/golden/bulk-notes.json')).cases.find(
  (c) => c.seed === 42 && c.count === 1000 && c.first === 1000
)
const vault = resolve(root, 'bench-vault')
mkdirSync(vault)
for (const dir of ['.memry', 'notes', 'journal', 'attachments']) mkdirSync(resolve(vault, dir))
writeFileSync(
  resolve(vault, '.memry/config.json'),
  JSON.stringify(
    {
      version: 1,
      title: 'memrynote Benchmark Vault',
      excludePatterns: ['.git', 'node_modules', '.DS_Store']
    },
    null,
    2
  )
)
const { notes } = generateBulkVault(1000, 42)
assert.equal(notes.length, 1000)
assert.equal(new Set(notes.map((n) => n.path)).size, 1000)
assert.equal(
  writeNoteFiles(
    vault,
    notes.map((n) => n.file)
  ),
  1000
)
for (const [i, n] of notes.entries()) {
  const digest = createHash('sha256')
    .update(readFileSync(resolve(vault, n.path)))
    .digest('hex')
  assert.ok(expected.files[i] === digest + '  ' + n.path)
}
