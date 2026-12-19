import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import { hotCommands, seed } from '../../../../scripts/perf/run-ui-probe.mjs'
import { uiProbe } from './ui-probe.js'

afterEach(() => {
  delete globalThis.window
})

/** A Tauri page: every invoke is recorded and answered by `answer(name, args)`. */
function tauriPage(answer) {
  const calls = []
  globalThis.window = {
    __TAURI__: {
      core: {
        invoke: async (name, args) => {
          calls.push([name, args])
          return answer(name, args)
        }
      }
    }
  }
  return calls
}

/** An Electron page: `window.api.<domain>.<fn>` records its input. */
function electronPage(answers = {}) {
  const calls = []
  const fn = (path) => async (arg) => {
    calls.push([path, arg])
    return answers[path]
  }
  globalThis.window = {
    api: {
      notes: { list: fn('notes.list') },
      tasks: {
        list: fn('tasks.list'),
        create: fn('tasks.create'),
        createProject: fn('tasks.createProject')
      },
      inbox: { list: fn('inbox.list'), captureText: fn('inbox.captureText') },
      calendar: { getRange: fn('calendar.getRange') },
      vault: { getStatus: fn('vault.getStatus') },
      search: { query: fn('search.query'), getStats: fn('search.getStats') }
    }
  }
  return calls
}

const HOT = [
  { name: 'notes_list', arg: { limit: 100 } },
  { name: 'tasks_list', arg: { limit: 100 } },
  { name: 'inbox_list', arg: { limit: 100 } },
  { name: 'calendar_get_range', arg: { startAt: 'a', endAt: 'b' } },
  hotCommands(new Date(), { notes: 1000, tasks: 5000, inbox: 5000 }).find(
    (row) => row.name === 'search_query'
  )
]

test('Tauri: each hot command goes to its command under its argument key, timed runs after warm-up', async () => {
  const calls = tauriPage(() => ({}))
  const samples = await uiProbe({ step: 'commands', calls: HOT, warmup: 1, runs: 2 })

  assert.deepEqual(
    Object.keys(samples),
    HOT.map((c) => c.name)
  )
  for (const times of Object.values(samples)) assert.equal(times.length, 2)
  assert.equal(calls.length, HOT.length * 3)
  assert.deepEqual(calls[0], ['notes_list', { options: { limit: 100 } }])
  assert.deepEqual(calls[3], ['tasks_list', { input: { limit: 100 } }])
  assert.deepEqual(calls[12], ['search_query', { input: { text: 'paragraph', limit: 50 } }])
})

test('Electron: the same text calls the preload functions with the same input', async () => {
  const calls = electronPage()
  await uiProbe({ step: 'commands', calls: HOT, warmup: 0, runs: 1 })

  assert.deepEqual(calls, [
    ['notes.list', { limit: 100 }],
    ['tasks.list', { limit: 100 }],
    ['inbox.list', { limit: 100 }],
    ['calendar.getRange', { startAt: 'a', endAt: 'b' }],
    ['search.query', { text: 'paragraph', limit: 50 }]
  ])
})

for (const tasks of [5000, 0]) {
  test(`tasks_list counts only the ${tasks} tasks in the seeded project`, async () => {
    const rows = [{ projectId: 'unrelated' }]
    const invoked = tauriPage((name, { input }) => {
      if (name === 'tasks_project_create') return { project: { id: 'fresh' } }
      if (name === 'tasks_create') {
        rows.push(input)
        return { success: true }
      }
      const matches = rows.filter((row) => !input.projectId || row.projectId === input.projectId)
      return {
        tasks: matches.slice(0, input.limit),
        total: matches.length,
        hasMore: matches.length > input.limit
      }
    })
    const options = { tasks, inbox: 0, notes: 1000 }
    const projectId = await seed({ evaluate: (_, input) => uiProbe(input) }, options)
    const calls = hotCommands(new Date(), { ...options, projectId }).filter(
      (row) => row.name === 'tasks_list'
    )
    await uiProbe({ step: 'commands', calls, warmup: 0, runs: 1 })
    assert.deepEqual(invoked.at(-1), ['tasks_list', { input: { limit: 1000, projectId: 'fresh' } }])
  })
}

test('a short page or wrong corpus cannot produce a task timing', async () => {
  const calls = [{ name: 'tasks_list', arg: { limit: 1000, projectId: 'fresh' }, total: 5000 }]
  for (const [length, total, hasMore] of [
    [100, 5000, true],
    [1000, 2000, true],
    [1000, 5000, false]
  ]) {
    tauriPage(() => ({ tasks: Array(length), total, hasMore }))
    await assert.rejects(
      uiProbe({ step: 'commands', calls, warmup: 0, runs: 1 }),
      /tasks_list expected 1000 of 5000/
    )
  }
})

const seededSearch = hotCommands(new Date(), { notes: 10_000, tasks: 5000, inbox: 5000 }).find(
  (row) => row.name === 'search_query'
)
const runSearch = () => uiProbe({ step: 'commands', calls: [seededSearch], warmup: 1, runs: 1 })
const ready = { isOpen: true, isIndexing: false, error: null }
const note = {
  type: 'note',
  id: 'n1',
  matchType: 'exact',
  metadata: { type: 'note' },
  snippet: 'An opening <mark>paragraph</mark>'
}
const found = (hit, type = 'note') => ({
  totalCount: 1,
  groups: [{ type, totalInGroup: 1, results: [hit] }]
})

test('the paired 10k query uses a literal phrase and checks readiness before warmup', async () => {
  const calls = electronPage({
    'vault.getStatus': ready,
    'search.getStats': { totalNotes: 10_000 },
    'search.query': found({ ...note, title: 'Opening paragraph — draft', snippet: '' })
  })
  assert.equal((await runSearch()).search_query.length, 1)
  const arg = { text: '"paragraph"', limit: 50 }
  assert.deepEqual(calls, [
    ['vault.getStatus', undefined],
    ['search.getStats', undefined],
    ['search.query', arg],
    ['search.query', arg]
  ])
})

test('an unfinished, failed or partial note corpus stops before search', async () => {
  for (const [status, totalNotes] of [
    [{ ...ready, isIndexing: true }, 10_000],
    [{ ...ready, error: 'failed' }, 10_000],
    [{ ...ready, isOpen: false }, 10_000],
    [ready, 9999]
  ]) {
    const calls = electronPage({ 'vault.getStatus': status, 'search.getStats': { totalNotes } })
    await assert.rejects(runSearch(), /search_query.*not ready/)
    assert.ok(!calls.some(([name]) => name === 'search.query'))
  }
})

test('a good warmup cannot stand in for a measured lexical note hit', async () => {
  for (const result of [
    { groups: [], totalCount: 0 },
    found(note, 'journal'),
    found({ ...note, type: 'task' }),
    found({ ...note, id: '' }),
    found({ ...note, matchType: 'fuzzy' }),
    found({ ...note, title: 'Unrelated', snippet: '' }),
    found({ ...note, metadata: { type: 'note', matchedName: 'paragraph' } }),
    { ...found(note), totalCount: 0 }
  ]) {
    let queries = 0
    tauriPage((name, args) => {
      if (name === 'vault_get_status') return ready
      if (name === 'search_get_stats') return { totalNotes: 10_000 }
      assert.equal(name, 'search_query')
      assert.deepEqual(args, { input: { text: '"paragraph"', limit: 50 } })
      return ++queries === 1 ? found(note) : result
    })
    await assert.rejects(runSearch(), /search_query.*lexical note/)
    assert.equal(queries, 2)
  }
})

test('driver validation failures identify the command without returning earlier samples', async () => {
  for (const call of [
    seededSearch,
    { name: 'inbox_search', arg: { text: 'capture' }, expectedHits: 50 },
    { name: 'tasks_list', arg: { limit: 1000 }, total: 5000 }
  ]) {
    tauriPage((name) => {
      if (name === 'vault_get_status') return ready
      if (name === 'search_get_stats') return { totalNotes: 10_000 }
      return { groups: [], total: 0 }
    })
    const result = await uiProbe({
      step: 'commands',
      calls: [HOT[0], call],
      warmup: 1,
      runs: 1,
      reportValidation: true
    })
    assert.deepEqual(result, { failedValidation: call.name })
  }
})

const inboxArg = { text: 'capture', types: ['inbox'], limit: 50 }

test('a rejected inbox search reports its row, not the underlying command, exception or samples', async () => {
  let searches = 0
  tauriPage((name) => {
    if (name === 'search_query' && ++searches === 2) throw new Error('::error::private')
    return {}
  })
  const result = await uiProbe({
    step: 'commands',
    calls: [HOT[0], { name: 'inbox_search', arg: inboxArg, expectedHits: 50 }],
    warmup: 1,
    runs: 1,
    reportValidation: true
  })
  assert.deepEqual(result, { failedCommand: 'inbox_search' })
})

const inboxRun = (expectedHits) =>
  uiProbe({
    step: 'commands',
    calls: [{ name: 'inbox_search', arg: inboxArg, expectedHits }],
    warmup: 0,
    runs: 1
  })
const exactHits = Array.from({ length: 50 }, (_, i) => ({
  id: String(i),
  type: 'inbox',
  matchType: 'exact'
}))

for (const [scenario, results] of Object.entries({
  empty: [],
  'full fuzzy': exactHits.map((hit) => ({ ...hit, matchType: 'fuzzy' })),
  'short exact': exactHits.slice(1),
  duplicate: [...exactHits.slice(1), exactHits[1]],
  'wrong type': [...exactHits.slice(1), { ...exactHits[0], type: 'note' }]
})) {
  test(`inbox search rejects invalid pages: ${scenario}`, async () => {
    tauriPage(() => ({ groups: results.length ? [{ type: 'inbox', results }] : [] }))
    await assert.rejects(inboxRun(50), /inbox_search expected 50 distinct exact inbox hits/)
  })
}

for (const count of [3, 50]) {
  test(`inbox search times a complete page of ${count} exact captures`, async () => {
    const calls = electronPage({
      'search.query': { groups: [{ type: 'inbox', results: exactHits.slice(0, count) }] }
    })
    assert.equal((await inboxRun(count)).inbox_search.length, 1)
    assert.deepEqual(calls, [['search.query', inboxArg]])
  })
}

test('a page with neither app API fails the step', async () => {
  globalThis.window = {}
  await assert.rejects(
    uiProbe({ step: 'commands', calls: HOT, warmup: 0, runs: 1 }),
    /neither window.__TAURI__ nor window.api/
  )
})

test('echo times the asked calls after the warm-up, each with the 64-byte payload', async () => {
  const payload = 'x'.repeat(64)
  const calls = tauriPage((_name, args) => args.payload)
  const samples = await uiProbe({ step: 'echo', warmup: 5, calls: 20, payload })

  assert.equal(samples.length, 20)
  assert.ok(samples.every((ms) => Number.isFinite(ms) && ms >= 0))
  assert.equal(calls.length, 25)
  assert.ok(calls.every(([name, args]) => name === 'e2e_perf_echo' && args.payload === payload))
})

test('an echo that answers something else fails the step', async () => {
  tauriPage(() => 'other')
  await assert.rejects(
    uiProbe({ step: 'echo', warmup: 0, calls: 1, payload: 'p' }),
    /answered other/
  )
})

test('Electron has no echo command: the echo step answers null and calls nothing', async () => {
  const calls = electronPage()
  assert.equal(await uiProbe({ step: 'echo', warmup: 5, calls: 20, payload: 'p' }), null)
  assert.equal(calls.length, 0)
})

test('seed creates the project once, then numbered tasks and captures', async () => {
  const calls = electronPage({
    'tasks.createProject': { success: true, project: { id: 'p1' } },
    'tasks.create': { success: true },
    'inbox.captureText': { success: true }
  })
  const first = await uiProbe({
    step: 'seed',
    prefix: 'P',
    projectId: null,
    taskFrom: 0,
    taskCount: 2,
    inboxFrom: 0,
    inboxCount: 1
  })
  const next = await uiProbe({
    step: 'seed',
    prefix: 'P',
    projectId: first.projectId,
    taskFrom: 2,
    taskCount: 1,
    inboxFrom: 1,
    inboxCount: 0
  })

  assert.deepEqual(first, { projectId: 'p1' })
  assert.deepEqual(next, { projectId: 'p1' })
  assert.deepEqual(calls, [
    ['tasks.createProject', { name: 'P project' }],
    ['tasks.create', { projectId: 'p1', title: 'P task 0' }],
    ['tasks.create', { projectId: 'p1', title: 'P task 1' }],
    ['inbox.captureText', { content: 'P capture 0', force: true }],
    ['tasks.create', { projectId: 'p1', title: 'P task 2' }]
  ])
})

test('a task the app refuses fails the seed', async () => {
  electronPage({
    'tasks.createProject': { success: true, project: { id: 'p1' } },
    'tasks.create': { success: false, error: 'nope' }
  })
  await assert.rejects(
    uiProbe({
      step: 'seed',
      prefix: 'P',
      projectId: null,
      taskFrom: 0,
      taskCount: 1,
      inboxFrom: 0,
      inboxCount: 0
    }),
    /tasks_create 0 failed/
  )
})

test('a capture the app refuses fails the seed', async () => {
  electronPage({
    'tasks.createProject': { success: true, project: { id: 'p1' } },
    'inbox.captureText': { success: false, error: 'nope' }
  })
  await assert.rejects(
    uiProbe({
      step: 'seed',
      prefix: 'P',
      projectId: null,
      taskFrom: 0,
      taskCount: 0,
      inboxFrom: 0,
      inboxCount: 1
    }),
    /inbox_capture_text 0 failed/
  )
})

test('note ids resolve by title, and stay null until every title is listed', async () => {
  let notes = [{ id: 'a', title: 'A' }]
  tauriPage(() => ({ notes, total: notes.length }))

  assert.equal(await uiProbe({ step: 'note-ids', titles: ['A', 'B'] }), null)
  notes = [...notes, { id: 'b', title: 'B' }]
  assert.deepEqual(await uiProbe({ step: 'note-ids', titles: ['A', 'B'] }), { A: 'a', B: 'b' })
  assert.equal(await uiProbe({ step: 'note-count' }), 2)
})

test('an unknown step fails', async () => {
  tauriPage(() => null)
  await assert.rejects(uiProbe({ step: 'nope' }), /unknown probe step nope/)
})
