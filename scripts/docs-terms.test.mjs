import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { BANNED_TERMS, checkPage } from './docs-terms.mjs'

const scriptPath = fileURLToPath(new URL('./docs-terms.mjs', import.meta.url))
const opening = 'This section is for readers who still run the earlier desktop build.'

function terms(page, text) {
  return checkPage(page, text).map(({ line, term }) => `${line} ${term}`)
}

describe('docs terms', () => {
  for (const { term } of BANNED_TERMS) {
    it(`fails on ${term}`, () => {
      assert.deepEqual(terms('guide/example.md', `# Title\n\nUses ${term} here.\n`), [`3 ${term}`])
    })
  }

  it('matches Electron case-insensitively but not electronic', () => {
    assert.deepEqual(terms('index.md', 'the electron app\nELECTRON\nelectronic mail\n'), [
      '1 Electron',
      '2 Electron'
    ])
  })

  it('allows the inspector shortcuts outside the user pages', () => {
    assert.deepEqual(terms('contribute/desktop-tauri.md', 'Press Cmd+Opt+I or Ctrl+Shift+I.\n'), [])
    assert.deepEqual(terms('user-guide/x.md', 'Press Cmd+Opt+I.\n'), ['1 Cmd+Opt+I'])
  })

  it('passes .memry/core/data.db and fails bare data.db', () => {
    assert.deepEqual(
      terms('guide/x.md', '`<vault>/.memry/core/data.db` and `.memry/core/index.db`\n'),
      []
    )
    assert.deepEqual(terms('guide/x.md', '`<vault>/.memry/data.db`\nopen data.db\nindex.db\n'), [
      '1 data.db',
      '2 data.db',
      '3 index.db'
    ])
  })

  it('passes a link target that contains electron', () => {
    const text = [
      'See [the migration](/architecture/electron-migration) and [format](../contribute/electron-profile-format.md#keys "Profile").',
      '[ref]: /architecture/electron-migration',
      '<a href="/contribute/electron-profile-format">format</a>'
    ].join('\n')
    assert.deepEqual(terms('guide/x.md', text), [])
    assert.deepEqual(
      terms('guide/x.md', 'See [Electron notes](/architecture/electron-migration).\n'),
      ['1 Electron']
    )
  })

  it('ignores terms inside a legacy region with its opening sentence', () => {
    const text = `Intro\n<!-- legacy:start -->\n\n${opening}\nElectron kept data.db in userData.\n<!-- legacy:end -->\nTail\n`
    assert.deepEqual(terms('guide/install.md', text), [])
  })

  it('fails a legacy region without the opening sentence', () => {
    assert.deepEqual(
      terms('guide/install.md', '<!-- legacy:start -->\nElectron.\n<!-- legacy:end -->\n'),
      ['1 legacy region without opening sentence']
    )
    assert.deepEqual(terms('guide/install.md', '<!-- legacy:start -->\n\n<!-- legacy:end -->\n'), [
      '1 legacy region without opening sentence'
    ])
  })

  it('fails a legacy region in a page outside the allow list', () => {
    const text = `<!-- legacy:start -->\n${opening}\nElectron\n<!-- legacy:end -->\n`
    assert.deepEqual(terms('guide/first-run.md', text), ['1 legacy region outside allow list'])
  })

  it('fails unbalanced legacy markers', () => {
    assert.deepEqual(terms('guide/install.md', `<!-- legacy:start -->\n${opening}\nElectron\n`), [
      '1 legacy:start without legacy:end'
    ])
    assert.deepEqual(terms('guide/install.md', 'text\n<!-- legacy:end -->\nElectron\n'), [
      '2 legacy:end without legacy:start',
      '3 Electron'
    ])
  })

  describe('cli', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'docs-terms-'))
    after(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(path.join(root, 'scripts'))
    copyFileSync(scriptPath, path.join(root, 'scripts/docs-terms.mjs'))
    const docs = path.join(root, 'apps/docs/src')
    mkdirSync(path.join(docs, 'guide'), { recursive: true })
    writeFileSync(path.join(docs, 'clean.md'), 'Vault database: `.memry/core/data.db`.\n')
    writeFileSync(path.join(docs, 'guide/bad.md'), '# Bad\nBuilt with electron-builder.\n')

    function run(args) {
      return spawnSync(process.execPath, [path.join(root, 'scripts/docs-terms.mjs'), ...args], {
        cwd: root,
        encoding: 'utf8'
      })
    }

    it('scans apps/docs/src and prints file:line term', () => {
      const result = run([])
      assert.equal(result.status, 1)
      assert.equal(result.stdout, 'apps/docs/src/guide/bad.md:2 electron-builder\n')
    })

    it('scans only the pages given as arguments', () => {
      const result = run(['apps/docs/src/clean.md'])
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, '')
    })
  })
})
