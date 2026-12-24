import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'

const script = fileURLToPath(new URL('./markdown-fuzz-seeds.mjs', import.meta.url))
const targets = ['convert_roundtrip', 'frontmatter_split', 'replace_body']
// Seven stress shapes for each of n = 90, 300, 1000.
const stressShapes = 21

describe('markdown-fuzz-seeds', () => {
  it('seeds the corpora when the repo path holds a space', (t) => {
    const tmp = mkdtempSync(join(tmpdir(), 'fuzz-seeds-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))
    const root = join(tmp, 'a b')
    mkdirSync(join(root, 'scripts'), { recursive: true })
    copyFileSync(script, join(root, 'scripts/markdown-fuzz-seeds.mjs'))

    const vectors = join(root, 'packages/contracts/test-vectors/markdown-convert')
    mkdirSync(vectors, { recursive: true })
    const vector = (...bodies) =>
      JSON.stringify({ cases: bodies.map((markdown) => ({ input: { markdown } })) })
    writeFileSync(join(vectors, 'seed-doc.json'), vector('# one'))
    writeFileSync(join(vectors, 'grammar-corpus.json'), vector('*two*', '# one'))
    writeFileSync(join(vectors, 'seed-corpus.json'), vector())
    writeFileSync(join(vectors, 'memry-parse.json'), vector())

    const result = spawnSync(process.execPath, [join(root, 'scripts/markdown-fuzz-seeds.mjs')], {
      cwd: tmp,
      encoding: 'utf8'
    })
    assert.equal(result.status, 0, result.stderr)
    const bodies = 2 + stressShapes
    assert.equal(result.stdout, `seeded ${bodies} bodies into 3 corpora\n`)

    const corpus = join(root, 'crates/memry-core/fuzz/corpus')
    assert.deepEqual(readdirSync(corpus).toSorted(), targets)
    for (const target of targets) assert.equal(readdirSync(join(corpus, target)).length, bodies)
  })
})
