import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { buildChecklist, PLATFORMS } from './build-checklist.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'build-checklist-'))
after(() => rmSync(root, { recursive: true, force: true }))

function guideDir(pages) {
  const dir = mkdtempSync(path.join(root, 'guide-'))
  for (const [file, text] of Object.entries(pages)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), text)
  }
  return dir
}

// Every per-OS id appears in some step issue; the build refuses a marking that lost its row.
const perOsIssue = `## Parity rows\n\n${[...PLATFORMS.keys()]
  .filter((id) => id.startsWith('inv'))
  .map((id) => `- \`${id}\` Row ${id}`)
  .join('\n')}\n\n## Work\n`
const pages = { 'menu-bar.md': '# Menu Bar\n', 'notes/editing.md': '# Editing\n' }

function lines(page, id) {
  return page.split('\n').filter((line) => line.startsWith(`| \`${id}\` |`))
}

function record(page, id, platform, result, evidence) {
  return page
    .split('\n')
    .map((line) => {
      if (!line.startsWith(`| \`${id}\` |`) || !line.includes(` | ${platform} | `)) return line
      return line.replace(/\| {2}\| {2}\|$/, `| ${result} | ${evidence} |`)
    })
    .join('\n')
}

describe('buildChecklist', () => {
  const issueBodies = new Map([
    [3528, perOsIssue],
    [3531, '## Parity rows\n\n- `inv01#48` Note folding\n- `inv01#49` Pipe | in title\n'],
    [
      3539,
      '## Parity rows\n\n- `inv01#48` Note folding\n\n## Acceptance\n\n- `inv99#1` not a row\n'
    ]
  ])

  it('lists every guide page, every parity row once with all owners, and the release rows', () => {
    const page = buildChecklist({ guideDir: guideDir(pages), issueBodies })
    assert.deepEqual(lines(page, 'guide:notes/editing'), [
      '| `guide:notes/editing` | [Editing](../user-guide/notes/editing.md) | - | macOS arm64 e2e |  |  |'
    ])
    assert.deepEqual(lines(page, 'inv01#48'), [
      '| `inv01#48` | Note folding | #3531, #3539 | macOS arm64 e2e |  |  |'
    ])
    assert.deepEqual(lines(page, 'inv01#49'), [
      '| `inv01#49` | Pipe \\| in title | #3531 | macOS arm64 e2e |  |  |'
    ])
    assert.deepEqual(lines(page, 'inv99#1'), [])
    assert.equal(lines(page, 'rel:assert-payload').length, 3)
    assert.equal(lines(page, 'rel:telemetry-upgrade-vs-clean').length, 1)
    assert.equal(lines(page, 'rel:telemetry-save-recovery').length, 1)
    assert.equal(lines(page, 'rel:telemetry-opt-out-upgrade').length, 1)
    assert.equal(lines(page, 'rel:telemetry-alert-rehearsal').length, 1)
  })

  it('gives a per-OS row one line per platform, the installed candidate included', () => {
    const page = buildChecklist({ guideDir: guideDir(pages), issueBodies })
    const platforms = (id) => lines(page, id).map((line) => line.split(' | ')[3])
    assert.deepEqual(platforms('guide:menu-bar'), [
      'macOS arm64 e2e',
      'Windows 11 ARM64 e2e',
      'Ubuntu 24.04 e2e'
    ])
    assert.deepEqual(platforms('inv09#29'), [
      'macOS arm64 e2e',
      'Windows 11 ARM64 e2e',
      'Ubuntu 24.04 e2e',
      'macOS arm64 candidate',
      'Windows 11 ARM64 candidate',
      'Ubuntu 24.04 candidate'
    ])
    assert.deepEqual(platforms('inv07#37'), ['macOS arm64 e2e', 'macOS arm64 candidate'])
  })

  it('adds a new guide page as a new line and keeps every recorded result on a rerun', () => {
    const dir = guideDir(pages)
    let page = buildChecklist({ guideDir: dir, issueBodies })
    page = record(page, 'inv01#48', 'macOS arm64 e2e', 'pass', '[run](https://x.test/1) a \\| b')
    page = record(page, 'inv09#29', 'Windows 11 ARM64 candidate', 'fail #9', 'log')
    writeFileSync(path.join(dir, 'search.md'), '# Search\n')

    const rerun = buildChecklist({ guideDir: dir, issueBodies, existingPage: page })

    assert.deepEqual(lines(rerun, 'guide:search'), [
      '| `guide:search` | [Search](../user-guide/search.md) | - | macOS arm64 e2e |  |  |'
    ])
    assert.deepEqual(lines(rerun, 'inv01#48'), [
      '| `inv01#48` | Note folding | #3531, #3539 | macOS arm64 e2e | pass | [run](https://x.test/1) a \\| b |'
    ])
    assert.ok(
      lines(rerun, 'inv09#29').includes(
        '| `inv09#29` | Row inv09#29 | #3528 | Windows 11 ARM64 candidate | fail #9 | log |'
      )
    )
  })

  it('moves a recorded line whose row is gone to Retired rows and drops an empty one', () => {
    const dir = guideDir(pages)
    let page = buildChecklist({ guideDir: dir, issueBodies })
    page = record(page, 'guide:notes/editing', 'macOS arm64 e2e', 'pass', 'shot.png')
    rmSync(path.join(dir, 'notes/editing.md'))
    const fewer = new Map([...issueBodies].filter(([issue]) => issue !== 3531 && issue !== 3539))

    const rerun = buildChecklist({ guideDir: dir, issueBodies: fewer, existingPage: page })

    const retired = rerun.slice(rerun.indexOf('## Retired rows'))
    assert.deepEqual(lines(retired, 'guide:notes/editing'), [
      '| `guide:notes/editing` | [Editing](../user-guide/notes/editing.md) | - | macOS arm64 e2e | pass | shot.png |'
    ])
    assert.deepEqual(lines(rerun, 'inv01#48'), [])
  })

  it('refuses a step issue without a Parity rows section', () => {
    const bodies = new Map([...issueBodies, [3540, '## Work\n\n- `inv05#60` row\n']])
    assert.throws(
      () => buildChecklist({ guideDir: guideDir(pages), issueBodies: bodies }),
      /#3540 has no "## Parity rows" section/
    )
  })

  it('refuses a per-OS marking whose row no input lists', () => {
    const bodies = new Map([
      ...issueBodies,
      [3528, perOsIssue.replace('- `inv09#29`', '- `inv09#290`')]
    ])
    assert.throws(
      () => buildChecklist({ guideDir: guideDir(pages), issueBodies: bodies }),
      /per-OS rows no input lists .*inv09#29\b/
    )
  })
})
