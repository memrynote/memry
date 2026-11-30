import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = join(dirname(fileURLToPath(import.meta.url)), 'list-renderer-ports.mjs')
const electron = 'apps/desktop/src/renderer/src'
const tauri = 'apps/desktop-tauri/src/renderer/src'

const lines = (...values) => values.map((value) => `${value}\n`).join('')

// main: three Electron renderer commits and one outside the renderer.
// feat: ported the first, diverged on the file the third touches, then merged main.
function buildFixtureRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'renderer-ports-test-'))
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  const write = (path, content) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), content)
  }
  const commit = (message, files) => {
    for (const [path, content] of Object.entries(files)) write(path, content)
    git('add', ...Object.keys(files))
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  const initial = {
    'title.ts': lines('export const title = "Notes"', 'export const size = 1'),
    'menu.ts': lines('export const items = ["a", "b"]', 'export const open = false'),
    'search.ts': lines('export const limit = 10', 'export const fuzzy = true')
  }

  git('init', '-q', '-b', 'feat')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  git('config', 'commit.gpgsign', 'false')
  const base = {}
  for (const [file, content] of Object.entries(initial)) {
    base[`${electron}/${file}`] = content
    base[`${tauri}/${file}`] = content
  }
  commit('chore: copy the renderer', base)

  git('switch', '-q', '-c', 'main')
  const titleFix = lines('export const title = "My notes"', 'export const size = 1')
  const shas = {
    title: commit('fix(desktop): rename the title | header', {
      [`${electron}/title.ts`]: titleFix
    }),
    menu: commit('feat(desktop): add a menu item', {
      [`${electron}/menu.ts`]: lines(
        'export const items = ["a", "b", "c"]',
        'export const open = false'
      )
    }),
    readme: commit('docs: readme', { 'README.md': 'readme\n' }),
    search: commit('fix(desktop): raise the search limit', {
      [`${electron}/search.ts`]: lines('export const limit = 50', 'export const fuzzy = true'),
      [`${electron}/title.ts`]: lines('export const title = "My notes"', 'export const size = 2')
    })
  }

  git('switch', '-q', 'feat')
  commit('fix(desktop): port the title rename', { [`${tauri}/title.ts`]: titleFix })
  commit('feat(desktop): search through the core', {
    [`${tauri}/search.ts`]: lines(
      'export const limit = commands.limit()',
      'export const fuzzy = true'
    )
  })
  git('merge', '-q', '--no-ff', '--no-edit', 'main')
  shas.merge = git('rev-parse', 'HEAD')
  shas.beforeMerge = git('rev-parse', 'HEAD^1')

  git('switch', '-q', 'main')
  git('rm', '-q', '-r', 'apps/desktop-tauri')
  git('commit', '-q', '-m', 'chore: main has no Tauri renderer')
  shas.noTauri = git('rev-parse', 'HEAD')
  git('switch', '-q', 'feat')
  return { repo, shas }
}

function run(repo, ...args) {
  return spawnSync('node', [script, ...args], { cwd: repo, encoding: 'utf8' })
}

describe('list-renderer-ports', () => {
  let fixture
  before(() => {
    fixture = buildFixtureRepo()
  })
  after(() => {
    rmSync(fixture.repo, { recursive: true, force: true })
  })

  it('classifies each renderer commit of a merge as ported, missing or needs-review', () => {
    const { repo, shas } = fixture
    const result = run(repo, shas.merge, '--against', shas.beforeMerge)

    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.stdout.trim().split('\n'), [
      '| sha | subject | files | status |',
      '|---|---|---|---|',
      `| \`${shas.title.slice(0, 10)}\` | fix(desktop): rename the title \\| header | src/title.ts | ported |`,
      `| \`${shas.menu.slice(0, 10)}\` | feat(desktop): add a menu item | src/menu.ts | missing |`,
      `| \`${shas.search.slice(0, 10)}\` | fix(desktop): raise the search limit | src/search.ts (needs-review), src/title.ts (missing) | needs-review |`
    ])
  })

  it('takes a range and checks against HEAD by default', () => {
    const { repo, shas } = fixture
    const result = run(repo, `${shas.beforeMerge}..main`)

    assert.equal(result.status, 0, result.stderr)
    const statuses = result.stdout
      .trim()
      .split('\n')
      .slice(2)
      .map((row) => row.split(' | ').at(-1))
    assert.deepEqual(statuses, ['ported |', 'missing |', 'needs-review |'])
  })

  it('rejects an --against tree without the Tauri renderer', () => {
    const { repo, shas } = fixture
    const result = run(repo, shas.merge, '--against', shas.noTauri)

    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /has no apps\/desktop-tauri\/src\/renderer/)
  })

  it('rejects a single sha that is not a merge', () => {
    const { repo, shas } = fixture
    const result = run(repo, shas.menu)

    assert.equal(result.status, 1)
    assert.match(result.stderr, /is not a merge commit/)
  })
})
