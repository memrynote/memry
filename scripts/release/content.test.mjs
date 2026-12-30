import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { desktopCatalog, parseCatalog } from '../../release-content/catalog.mts'
import { updateContent } from './content.mjs'

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kraken-content-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  copyFileSync(
    new URL('../../release-content/published.json', import.meta.url),
    join(dir, 'published.json')
  )
  return {
    dir,
    rows: (file = 'published') =>
      parseCatalog(JSON.parse(readFileSync(join(dir, file + '.json'), 'utf8')))
  }
}

const notes = {
  title: 'Calendar search',
  groups: [{ category: 'new', items: [{ text: 'Find calendar events by name.' }] }]
}

test('only the matching desktop installer sees pending notes, then the public history records them once', (t) => {
  const { dir, rows } = sandbox(t)
  const original = rows()
  const tag = 'v2098-04-21.2'
  updateContent(dir, 'prepare-desktop', { tag, ...notes })
  const draft = rows('desktop')
  assert.equal(desktopCatalog(original, draft, '2098.421.2')[0].title, notes.title)
  assert.deepEqual(
    desktopCatalog(original, draft, '2098.421.1'),
    original.filter((row) => row.appVersion)
  )
  const proof = {
    tagName: tag,
    isDraft: false,
    isPrerelease: false,
    publishedAt: '2098-04-21T15:00:00Z'
  }
  for (const change of [{ isDraft: true }, { isPrerelease: true }, { tagName: 'v2098-04-21' }]) {
    assert.throws(
      () => updateContent(dir, 'record-desktop', { ...proof, ...change }),
      /staged public/
    )
  }
  assert.deepEqual(rows(), original)
  updateContent(dir, 'record-desktop', proof)
  updateContent(dir, 'record-desktop', proof)
  assert.equal(rows().length, original.length + 1)
  assert.equal(rows()[0].tag, tag)
  assert.equal(
    desktopCatalog(rows(), draft, '2098.421.2').length,
    desktopCatalog(original, draft, '2098.421.2').length
  )
})

test('VALID alone does not ship an iOS feature or mark its roadmap entry complete', (t) => {
  const { dir, rows } = sandbox(t)
  const original = rows()
  const build = { version: '2098.421.1', build: '99', sha: 'a'.repeat(40) }
  const input = {
    ...build,
    ...notes,
    shipped: [{ title: 'Example', caption: 'Search on iPhone.' }]
  }
  const proof = {
    ...build,
    date: '2098-04-21',
    processingState: 'VALID',
    externalBuildState: 'IN_BETA_TESTING'
  }
  for (const change of [
    { externalBuildState: 'READY_FOR_BETA_TESTING' },
    { build: '98' },
    { sha: 'b'.repeat(40) }
  ]) {
    assert.throws(
      () => updateContent(dir, 'record-ios', input, { ...proof, ...change }),
      /TestFlight/
    )
  }
  assert.deepEqual(rows(), original)
  updateContent(dir, 'record-ios', input, proof)
  assert.deepEqual(rows()[0].shipped, input.shipped)
  assert.equal(rows()[0].platforms[0].platform, 'ios')
  assert.deepEqual(desktopCatalog(rows(), [], ''), desktopCatalog(original, [], ''))
})
