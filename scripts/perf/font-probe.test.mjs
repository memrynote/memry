import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { fontRuns, parseOptions } from './run-ui-probe.mjs'

const binaries = ['--tauri-binary', '/tmp/tauri', '--electron-app', '/tmp/electron']
const options = parseOptions([...binaries, '--fonts-only', '--runs', '2'])

test('font enumeration is opt-in, paired and never takes a user vault', () => {
  assert.equal(parseOptions([...binaries, '--vault', '/tmp/corpus']).fontsOnly, false)
  assert.equal(options.fontsOnly, true)
  for (const extra of [
    ['--app', 'tauri'],
    ['--app', 'electron'],
    ['--vault', '/tmp/corpus']
  ]) {
    assert.throws(() => parseOptions([...binaries, '--fonts-only', ...extra]), /requires both apps/)
  }
})

function fixture(t, fonts) {
  const root = mkdtempSync(join(tmpdir(), 'font-probe-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const launches = []
  const launch = async (app, _options, _vault, _root, run) => {
    const index = launches.push(app) - 1
    let clock = 0
    let indexed = false
    let called = false
    const enumerate = async () => {
      assert.ok(indexed && !called, 'one enumeration per indexed process')
      called = true
      clock += [10, 4, 2, 20][index]
      return fonts(app)
    }
    const window =
      app === 'electron'
        ? { queryLocalFonts: enumerate }
        : {
            __TAURI__: {
              core: {
                invoke(name) {
                  assert.equal(name, 'system_fonts_list')
                  return enumerate()
                }
              }
            }
          }
    return run({
      async evaluate(source, arg) {
        if (arg.step === 'note-ids') {
          indexed = true
          clock += 500
          return { ready: true }
        }
        return runInNewContext(`(${source})(arg)`, {
          arg,
          window,
          performance: { now: () => clock }
        })
      }
    })
  }
  return { launches, result: fontRuns(options, root, launch, async () => {}) }
}

test('fresh paired processes time only the first list and report each median without font names', async (t) => {
  const face = Object.create({ family: 'Fixture' })
  const { launches, result } = fixture(t, (app) => (app === 'tauri' ? ['A', 'B'] : [face, face]))
  const report = await result
  assert.deepEqual(launches, ['tauri', 'electron', 'electron', 'tauri'])
  assert.equal(report.tauri.metrics.font_enumeration_median_ms, 15)
  assert.equal(report.electron.metrics.font_enumeration_median_ms, 3)
  assert.deepEqual(JSON.parse(JSON.stringify(report.electron.runs)), [
    { ms: 4, families: 1 },
    { ms: 2, families: 1 }
  ])
})

test('an empty native result or blank Chromium family aborts the pair', async (t) => {
  await assert.rejects(fixture(t, () => []).result, /tauri: empty/)
  await assert.rejects(
    fixture(t, (app) => (app === 'tauri' ? ['A'] : [{ family: ' ' }])).result,
    /electron: empty/
  )
})
