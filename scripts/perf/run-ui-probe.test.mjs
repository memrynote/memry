import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'

import { NOTES as SWITCH_NOTES } from '../../apps/desktop-tauri/scripts/note-switch-bench.mjs'
import { block } from '../../apps/desktop-tauri/scripts/typing-bench.mjs'
import {
  ELECTRON_DEVICE,
  appReport,
  checkInputs,
  electronCommand,
  hotCommands,
  parseOptions,
  seed,
  stats,
  TYPING_NOTE,
  typingNoteMarkdown,
  uiVault,
  waitForIndex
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
  assert.equal(options.inbox, 5000)
})

test('a run without its inputs is refused before any app starts', () => {
  assert.throws(() => parseOptions(['--app', 'tauri']), /--vault/)
  assert.throws(() => parseOptions(['--app', 'tauri', '--vault', '/v']), /--tauri-binary/)
  assert.throws(() => parseOptions(['--app', 'electron', '--vault', '/v']), /--electron-app/)
  assert.throws(() => parseOptions([...BASE, '--app', 'chrome']), /unknown --app/)
  assert.throws(() => parseOptions([...BASE, '--app', 'tauri', '--keys', '0']), /--keys/)
})

/** A temp home, a seeded-looking vault under it and a temp dir that holds neither. */
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'ui-probe-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const vault = join(home, 'vaults', 'Personal')
  mkdirSync(join(vault, '.memry'), { recursive: true })
  return { home, vault, tmp: join(root, 'other-tmp') }
}

const tauriOnly = (vault, extra = {}) => ({ apps: ['tauri'], vault, allowVault: false, ...extra })

test('a vault the installed app lists is refused as --vault before any app starts', (t) => {
  const { home, vault, tmp } = sandbox(t)
  const profile = join(home, 'Library/Application Support/memrynote')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'memry-config.json'), JSON.stringify({ currentVault: vault }))
  const at = { env: {}, platform: 'darwin', home, tmp }

  assert.throws(() => checkInputs(tauriOnly(vault), at), /vault of the installed app/)
  assert.throws(
    () => checkInputs(tauriOnly(vault, { allowVault: true }), at),
    /vault of the installed app/,
    '--allow-vault never admits a real vault'
  )
})

test('a vault under ~/Documents/Memry, or not seeded and not temp, is refused', (t) => {
  const { home, tmp } = sandbox(t)
  const documents = join(home, 'Documents', 'Memry', 'Work')
  mkdirSync(join(documents, '.memry'), { recursive: true })
  const unseeded = join(home, 'copy')
  mkdirSync(join(unseeded, '.memry'), { recursive: true })
  const at = { env: {}, platform: 'darwin', home, tmp }

  assert.throws(() => checkInputs(tauriOnly(documents), at), /Documents\/Memry/)
  assert.throws(() => checkInputs(tauriOnly(unseeded), at), /neither a seeded bench vault/)
  assert.doesNotThrow(() => checkInputs(tauriOnly(unseeded, { allowVault: true }), at))
})

test('the installed Electron app is refused in any case of /Applications', (t) => {
  const { home, tmp } = sandbox(t)
  const vault = join(tmp, 'bench')
  mkdirSync(join(vault, '.memry'), { recursive: true })
  const electron = (app) => ({ ...tauriOnly(vault), apps: ['electron'], electronApp: app })
  const at = { env: {}, platform: 'darwin', home, tmp }

  assert.throws(() => checkInputs(electron('/applications/MemryNote.app'), at), /installed app/)
  assert.throws(() => checkInputs(electron(join(tmp, 'Nope.app')), at), /not an Electron build/)
})

test('stats are nearest-rank p50, p95 and p99', () => {
  const samples = Array.from({ length: 100 }, (_, i) => 100 - i)
  assert.deepEqual(stats(samples), { n: 100, p50: 51, p95: 96, p99: 100, max: 100 })
  assert.throws(() => stats([]), /no samples/)
  assert.throws(() => stats([1, Infinity]), /1 of 2 samples never completed/)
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

test('each UI vault note is a file named after the title the probe looks up', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ui-probe-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  // The apps title a note by its file name (Electron `extractTitleFromPath`).
  const titles = readdirSync(uiVault(root)).map((file) => basename(file, '.md'))
  const looked = [TYPING_NOTE.title, ...SWITCH_NOTES.map((note) => note.title)]
  assert.deepEqual(titles.toSorted(), looked.toSorted())
})

/** A page whose note count is `counts[i]` on the i-th ask, and a clock that `wait` moves. */
function indexing(counts) {
  let asked = 0
  let at = 0
  return {
    page: { evaluate: async () => counts[Math.min(asked++, counts.length - 1)] },
    clock: { stallMs: 120_000, now: () => at, wait: async (ms) => void (at += ms * 30) }
  }
}

test('the command run waits out an index that grows past the stall time', async () => {
  // Electron's pace on the 10,000-note vault: growth between asks 30 s apart, done after 3.5 min.
  const { page, clock } = indexing([0, 1000, 2000, 4000, 6000, 7000, 8500, 10_000])
  await waitForIndex(page, 10_000, clock)
})

test('the command run fails once the note count stops growing', async () => {
  const { page, clock } = indexing([0, 1000, 1000, 1000, 1000, 1000, 1000, 10_000])
  await assert.rejects(waitForIndex(page, 10_000, clock), /indexed 1000 of 10000 notes/)
})

test('the hot commands are the hot-paths rows, the calendar over the current month', () => {
  const { rows: registry } = JSON.parse(
    readFileSync(new URL('../../perf/hot-paths.json', import.meta.url), 'utf8')
  )
  const probeOptions = (id) => {
    const { harness } = registry.find((row) => row.id === id)
    assert.ok(harness, id)
    return parseOptions(harness.split(' ').slice(2))
  }
  const options = probeOptions('notes-tree-10000')
  for (const id of ['tasks-list-5000-renderer', 'search-10000', 'inbox-list-search']) {
    assert.deepEqual(probeOptions(id), options, id)
  }
  assert.deepEqual(options.apps, ['tauri', 'electron'])
  assert.equal(options.runs, 20)
  const rows = hotCommands(new Date(2026, 11, 13), { ...options, notes: 10_000 })
  const notes = rows.find((row) => row.name === 'notes_list')
  assert.equal(notes.arg.limit, 100)
  assert.equal(notes.total, 10_000)
  const tasks = rows.find((row) => row.name === 'tasks_list')
  assert.equal(tasks.arg.limit, 1000)
  assert.equal(tasks.total, 5000)
  assert.equal(rows.find((row) => row.name === 'inbox_list').total, 5000)
  assert.deepEqual(rows.find((row) => row.name === 'search_query').arg, {
    text: '"paragraph"',
    limit: 50
  })
  assert.deepEqual(
    rows.map((row) => row.name),
    ['notes_list', 'tasks_list', 'inbox_list', 'calendar_get_range', 'search_query', 'inbox_search']
  )
  assert.equal(rows.find((row) => row.name === 'inbox_list').arg.limit, 100)
  const search = rows.find((row) => row.name === 'inbox_search')
  assert.equal(search.arg.text, 'capture')
  assert.deepEqual(search.arg.types, ['inbox'])
  assert.equal(search.arg.limit, 50)
  assert.equal(search.expectedHits, 50)
  const small = hotCommands(new Date(), { notes: 10, tasks: 0, inbox: 3 })
  assert.equal(small.find((row) => row.name === 'inbox_search').expectedHits, 3)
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

test('an Electron launch passes the bench guards with the probe device and opens the vault copy', (t) => {
  const { home, tmp } = sandbox(t)
  const vault = join(tmp, 'bench')
  mkdirSync(join(vault, '.memry'), { recursive: true })
  writeFileSync(join(vault, 'note.md'), '# Note\n')
  const root = join(tmp, 'run')

  const command = electronCommand(vault, root, {
    executable: join(tmp, 'MemryNote.app/Contents/MacOS/MemryNote'),
    processEnv: { MEMRY_DEVICE: 'dev', NODE_ENV: 'test', ELECTRON_RUN_AS_NODE: '1' },
    platform: 'darwin',
    home
  })

  assert.equal(command.env.MEMRY_DEVICE, ELECTRON_DEVICE, "never the caller's device")
  assert.equal(command.userData, `${join(root, 'electron-profile')}-${ELECTRON_DEVICE}`)
  assert.ok(!('NODE_ENV' in command.env) && !('ELECTRON_RUN_AS_NODE' in command.env))
  assert.ok(command.args(4321).includes('--remote-debugging-port=4321'))
  assert.ok(command.args(4321).includes(`--user-data-dir=${join(root, 'electron-profile')}`))
  assert.ok(existsSync(join(command.vaultCopy, 'note.md')))
  const config = JSON.parse(readFileSync(join(command.userData, 'memry-config.json'), 'utf8'))
  assert.equal(config.currentVault, command.vaultCopy)
})
