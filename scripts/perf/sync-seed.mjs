import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'

// Only the golden Markdown bytes cross into the private seed. Never follow a
// link, walk a caller's tree, or copy its profile, database or device identity.
export function seedNotes(source) {
  if (!lstatSync(source).isDirectory()) throw new Error('expected a seed1k directory')
  const golden = JSON.parse(
    readFileSync(
      new URL('../../crates/xtask/tests/golden/bulk-notes.json', import.meta.url),
      'utf8'
    )
  )
  const notes = new Map()
  const { files } = golden.cases.find((c) => c.seed === 42 && c.count === 1000 && c.first === 1000)
  for (const line of files) {
    const relative = line.slice(66)
    let file = source
    for (const part of relative.split('/')) {
      file = path.join(file, part)
      if (!existsSync(file) || lstatSync(file).isSymbolicLink())
        throw new Error('expected the seed1k corpus without links')
    }
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)
      throw new Error('unsafe seed1k file')
    const bytes = readFileSync(file)
    if (createHash('sha256').update(bytes).digest('hex') !== line.slice(0, 64))
      throw new Error('not the seed1k corpus')
    notes.set(relative, bytes)
  }
  if (notes.size !== 1000) throw new Error('incomplete seed1k manifest')
  return notes
}
