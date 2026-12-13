import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { E2E_DEVICE_ID } from '../../apps/desktop-tauri/e2e/harness/keychain-cleanup.mjs'
import { block } from '../../apps/desktop-tauri/scripts/typing-bench.mjs'
import {
  appReport,
  assertReleaseApp,
  electronExecutable,
  electronSandbox,
  hotCommands,
  parseOptions,
  seed,
  stats,
  typingNoteMarkdown
} from './run-ui-probe.mjs'

const BASE = ['--vault', '/tmp/bench', '--tauri-binary', '/tmp/t/MemryNote']
const ELECTRON = ['--electron-app', '/tmp/baseline/MemryNote.app']

test('the defaults are #3558: 300 keys, 50 switches, 500 + 3,000 echo calls, 5,000 tasks', () => {
  const options = parseOptions([...BASE, ...ELECTRON])
  assert.deepEqual(options.apps, ['tauri', 'electron'])
  assert.equal(options.keys, 300)
  assert.equal(options.switches, 50)
  assert.equal(options.echoWarmup, 500)
  assert.equal(options.echoCalls, 3000)
  assert.equal(options.tasks, 5000)
})

test('a run without its inputs is refused before any app starts', () => {
  assert.throws(() => parseOptions(['--app', 'tauri']), /--vault/)
  assert.throws(() => parseOptions(['--app', 'tauri', '--vault', '/v']), /--tauri-binary/)
  assert.throws(() => parseOptions(['--app', 'electron', '--vault', '/v']), /--electron-app/)
  assert.throws(() => parseOptions([...BASE, '--app', 'chrome']), /unknown --app/)
  assert.throws(() => parseOptions([...BASE, '--app', 'tauri', '--keys', '0']), /--keys/)
})

test('the installed app and a local build are refused as the Electron baseline', () => {
  assert.throws(() => assertReleaseApp('/Applications/MemryNote.app', '/Users/k'), /installed app/)
  assert.throws(
    () => assertReleaseApp('/Users/k/Applications/MemryNote.app', '/Users/k'),
    /installed app/
  )
  assert.throws(
    () => assertReleaseApp('/repo/apps/desktop/out/main/index.js', '/Users/k'),
    /local build/
  )
  assert.doesNotThrow(() => assertReleaseApp('/tmp/baseline/MemryNote.app', '/Users/k'))
  assert.doesNotThrow(() => assertReleaseApp('/tmp/ApplicationsCopy/MemryNote.app', '/Users/k'))
})

test('a macOS bundle launches its binary; other releases launch the path given', () => {
  assert.equal(
    electronExecutable('/tmp/MemryNote.app'),
    '/tmp/MemryNote.app/Contents/MacOS/MemryNote'
  )
  assert.equal(electronExecutable('/tmp/MemryNote.AppImage'), '/tmp/MemryNote.AppImage')
})

test('the Electron sandbox opens the vault copy as the last vault of a throwaway e2e device', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ui-probe-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vault = join(root, 'vault')

  const sandbox = electronSandbox(root, vault)

  assert.match(sandbox.device, E2E_DEVICE_ID, 'the keychain purge reclaims only e2e devices')
  assert.equal(sandbox.profile, `${sandbox.userDataDir}-${sandbox.device}`)
  assert.ok(sandbox.profile.startsWith(root) && sandbox.appDataDir.startsWith(root))
  const config = JSON.parse(readFileSync(join(sandbox.profile, 'memry-config.json'), 'utf8'))
  assert.equal(config.currentVault, vault)
  assert.ok(existsSync(join(vault, '.memry')), 'autoOpenLastVault opens only an initialized vault')
})

test('stats are nearest-rank p50, p95 and p99', () => {
  const samples = Array.from({ length: 100 }, (_, i) => 100 - i)
  assert.deepEqual(stats(samples), { n: 100, p50: 51, p95: 96, p99: 100, max: 100 })
  assert.throws(() => stats([]), /no samples/)
})

test('the report holds every metric in the map shape a compare.mjs reader returns', () => {
  const s = (p50) => ({ n: 1, p50, p95: p50 + 1, p99: p50 + 2, max: p50 + 3 })
  const commands = { notes_list: s(10), tasks_list: s(20) }
  const tauri = appReport({ typing: s(1), switches: s(2), echo: s(0.3), commands })
  const electron = appReport({ typing: s(1), switches: s(2), echo: null, commands })

  assert.deepEqual(tauri.metrics, {
    typing_p50_ms: 1,
    typing_p95_ms: 2,
    note_switch_p50_ms: 2,
    note_switch_p95_ms: 3,
    echo_p50_ms: 0.3,
    echo_p99_ms: 2.3,
    notes_list_p50_ms: 10,
    notes_list_p95_ms: 11,
    tasks_list_p50_ms: 20,
    tasks_list_p95_ms: 21
  })
  assert.ok(!('echo_p50_ms' in electron.metrics), 'Electron has no echo command')
})

test('the typing note has at least 5,000 words and opens with the caret line', () => {
  const markdown = typingNoteMarkdown()
  const body = markdown.slice(markdown.indexOf('---\n\n') + 5)
  assert.equal(body.split('\n\n')[0], block(0))
  assert.ok(body.split(/\s+/).filter(Boolean).length >= 5000)
})

test('the hot commands are the hot-paths rows, the calendar over the current month', () => {
  const rows = hotCommands(new Date(2026, 11, 13))
  assert.deepEqual(
    rows.map((row) => row.name),
    ['notes_list', 'tasks_list', 'inbox_list', 'calendar_get_range', 'search_query']
  )
  const range = rows.find((row) => row.name === 'calendar_get_range').arg
  assert.equal(new Date(range.startAt).getDate(), 1)
  assert.equal(new Date(range.endAt).getMonth(), 0)
})

test('the corpus is seeded in chunks that carry the project of the first', async () => {
  const asked = []
  const page = {
    evaluate: async (_fn, arg) => {
      asked.push(arg)
      return { projectId: 'p1' }
    }
  }
  assert.equal(await seed(page, { tasks: 600, inbox: 300 }), 'p1')
  assert.deepEqual(
    asked.map((a) => [a.projectId, a.taskFrom, a.taskCount, a.inboxFrom, a.inboxCount]),
    [
      [null, 0, 250, 0, 250],
      ['p1', 250, 250, 250, 50],
      ['p1', 500, 100, 500, 0]
    ]
  )
})
