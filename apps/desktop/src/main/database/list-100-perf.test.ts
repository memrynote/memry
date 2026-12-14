/**
 * Electron's side of the `vault_queries` rows `tasks: list 100` and `inbox: list 100`
 * (`perf/budgets.json` `query-tasks-list-100`, `query-inbox-list-100`; #3558): the product
 * commands, not the two-column select of `scripts/sqlite-memory-benchmark.ts`.
 *
 * - `tasks: list 100` is `tasks:list` with `{ limit: 100 }` (`TaskListSchema` defaults): the
 *   tasks query, each row's tags and links, and the count (`@memry/domain-tasks` `listTasks`
 *   through the production repository, `src/main/tasks/domain.ts:18-23`).
 * - `inbox: list 100` is `inbox:list` with `{ limit: 100 }`: `handleList` with the production
 *   deps (`src/main/inbox/domain.ts:610-616`), the page, its count, each row's tags and shape.
 *
 * The corpus is `crates/memry-desktop/benches/vault_queries.rs`'s: 5,000 tasks in one project
 * (a topic tag each, priority i % 4, a due date on every third) and 5,000 text captures. The
 * notes and vectors are left out: neither command reads index.db. data.db is a file opened by
 * `runMigrations` and `initDatabase`, the app's open path and pragmas (WAL, 8000 KiB cache,
 * temp store in memory). Each row samples as criterion 0.8 does by default for the Tauri rows:
 * 3 s of warm-up doubling the calls, then 100 samples of d, 2d, ... 100d calls over 5 s; the
 * p50 and p95 are over every timed call, warm-up included, as `vault_queries.rs` reports them.
 *
 * A measurement that asserts no time, skipped unless `MEMRY_PERF_LIST=1`. `pnpm --filter
 * @memry/desktop bench:list-100` runs it on Electron's Node (`ELECTRON_RUN_AS_NODE`) with the
 * Electron build of better-sqlite3 and prints the `vault_queries` table compare.mjs reads.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { createTasksQueries } from '@memry/domain-tasks'
import { createTasksRepository } from '@memry/storage-data'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] }
}))

import { closeDatabase, initDatabase, runMigrations, type DataDb } from '.'
import * as taskQueries from './queries/tasks'
import * as projectQueries from './queries/projects'
import { createDesktopInboxQueryHandlers, insertItemWithTags } from '../inbox/domain'

const TASKS = 5_000
const INBOX = 5_000
const LIMIT = 100
// vault_queries.rs TOPICS: each row's topic and the word that follows it.
const TOPICS = [
  ['engineering', 'platform'],
  ['design', 'system'],
  ['research', 'synthesis'],
  ['ops', 'runbook'],
  ['writing', 'workshop']
] as const
// criterion 0.8 defaults (Criterion::default): warm_up_time, measurement_time, sample_size.
const WARM_UP_MS = 3_000
const MEASUREMENT_MS = 5_000
const SAMPLES = 100
const DEVICE = '7f3c1e8a-4d21-4b6f-9c05-2ea18d7b4f60'

type Call = () => unknown

/** Every timed call of criterion's default schedule (criterion 0.8 `routine.rs` `sample`). */
async function sampleLikeCriterion(call: Call): Promise<number[]> {
  const samples: number[] = []
  const run = async (iterations: number) => {
    let total = 0
    for (let i = 0; i < iterations; i += 1) {
      const started = performance.now()
      await call()
      const took = performance.now() - started
      samples.push(took)
      total += took
    }
    return total
  }
  let warmUpMs = 0
  let warmUpCalls = 0
  for (let iterations = 1; warmUpMs <= WARM_UP_MS; iterations *= 2) {
    warmUpMs += await run(iterations)
    warmUpCalls += iterations
  }
  const meanMs = warmUpMs / warmUpCalls
  // `SamplingMode::Auto`: linear d, 2d, ... unless that runs over twice the target, then flat.
  const linearRuns = (SAMPLES * (SAMPLES + 1)) / 2
  const d = Math.max(1, Math.ceil(MEASUREMENT_MS / meanMs / linearRuns))
  const linear = linearRuns * d * meanMs <= 2 * MEASUREMENT_MS
  const flat = Math.max(1, Math.ceil(MEASUREMENT_MS / SAMPLES / meanMs))
  for (let sample = 1; sample <= SAMPLES; sample += 1) {
    await run(linear ? sample * d : flat)
  }
  return samples
}

/** Nearest rank, as `percentiles` in vault_queries.rs. */
function percentile(sorted: number[], pct: number): number {
  return sorted[Math.max(1, Math.ceil((sorted.length * pct) / 100)) - 1]
}

function seed(db: DataDb): void {
  db.run(sql`
    INSERT INTO projects (id, name, color, position, is_inbox)
    VALUES ('bench', 'Bench', '#6366f1', 1, 0)
  `)
  db.run(sql`
    INSERT INTO statuses (id, project_id, name, color, position, is_default, is_done)
    VALUES ('bench-todo', 'bench', 'To Do', '#6b7280', 0, 1, 0),
           ('bench-done', 'bench', 'Done', '#22c55e', 1, 0, 1)
  `)
  const created = Date.parse('2026-12-01T09:00:00.000Z')
  for (let i = 0; i < TASKS; i += 1) {
    const [topic, follows] = TOPICS[i % TOPICS.length]
    const at = new Date(created + i).toISOString()
    taskQueries.insertTask(db, {
      id: `task-${i}`,
      projectId: 'bench',
      statusId: 'bench-todo',
      title: `Review ${topic} ${follows} item ${i}`,
      priority: i % 4,
      position: i,
      dueDate: i % 3 === 0 ? `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` : null,
      createdAt: at,
      modifiedAt: at,
      clock: { [DEVICE]: 1 }
    })
    taskQueries.setTaskTags(db, `task-${i}`, [topic])
  }
  for (let i = 0; i < INBOX; i += 1) {
    const [topic, follows] = TOPICS[i % TOPICS.length]
    const content = `Captured thought ${i} on ${topic} ${follows}`
    const at = new Date(created + i).toISOString()
    // captureTextItem's row (src/main/inbox/domain.ts:229-247), through its insert.
    insertItemWithTags(
      db,
      {
        id: `capture-${i}`,
        type: 'note',
        title: content.length > 50 ? `${content.substring(0, 50)}...` : content,
        content,
        createdAt: at,
        modifiedAt: at,
        processingStatus: 'complete',
        captureSource: null
      },
      undefined
    )
  }
}

const enabled = process.env.MEMRY_PERF_LIST === '1'

describe.skipIf(!enabled)('tasks: list 100 and inbox: list 100, Electron product commands', () => {
  let dir: string
  let tasks: ReturnType<typeof createTasksQueries>
  let inbox: ReturnType<typeof createDesktopInboxQueryHandlers>
  const listTasks = () => tasks.listTasks({ limit: LIMIT })
  const listInbox = () => inbox.handleList({ limit: LIMIT })

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'memry-list-100-'))
    const file = path.join(dir, 'data.db')
    runMigrations(file)
    const db = initDatabase(file)
    seed(db)
    tasks = createTasksQueries(createTasksRepository({ db, taskQueries, projectQueries }))
    inbox = createDesktopInboxQueryHandlers()
  })

  afterAll(() => {
    closeDatabase()
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns full pages and counts', async () => {
    const taskPage = listTasks()
    expect([taskPage.tasks.length, taskPage.total]).toEqual([LIMIT, TASKS])
    expect(taskPage.tasks[0].tags).toEqual(['engineering'])
    const inboxPage = await listInbox()
    expect([inboxPage.items.length, inboxPage.total]).toEqual([LIMIT, INBOX])
  })

  it('times both commands over the vault_queries corpus', async () => {
    expect(process.versions.electron).toBeDefined()
    const rows: Array<[string, number[]]> = [
      ['tasks: list 100', await sampleLikeCriterion(listTasks)],
      ['inbox: list 100', await sampleLikeCriterion(listInbox)]
    ]
    const table = [
      `\nvault_queries: electron ${process.versions.electron}, node ${process.versions.node}, ${TASKS} tasks, ${INBOX} inbox items (p50 and p95 over every timed call, warm-up included)`,
      `${'query'.padEnd(20)} ${'calls'.padStart(8)} ${'p50 ms'.padStart(10)} ${'p95 ms'.padStart(10)}`,
      ...rows.map(([name, samples]) => {
        const sorted = samples.toSorted((a, b) => a - b)
        const [p50, p95] = [50, 95].map((pct) => percentile(sorted, pct).toFixed(3))
        return `${name.padEnd(20)} ${String(samples.length).padStart(8)} ${p50.padStart(10)} ${p95.padStart(10)}`
      }),
      ''
    ].join('\n')
    console.log(table)
  }, 120_000)
})
