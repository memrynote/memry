/**
 * Verifier for `task-completion-spawn.json` (#3538).
 *
 * The committed JSON is the input. Each row's task is completed again through
 * the production `rollRepeatingSeries` over an in-memory repository, in a child
 * `node` under the row's `zone` (the file's UTC zone when absent), and the
 * closed occurrence and the next one must equal the recorded ones. A child,
 * because a runtime `process.env.TZ` never reaches tzset in a Vitest worker
 * thread. The next occurrence's id is random (chapter 13 §13.7.3) and not
 * recorded. The Rust core runs the same file in
 * `crates/memry-core/tests/task_completion_spawn_vectors.rs`.
 */
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import type { Status, Task } from '../../../domain-tasks/src/types.ts'
import { loadVectorFile } from './vector-loader'

interface SpawnRow {
  name: string
  tzSensitive: boolean
  zone?: string
  task: Task
  completedAt: string
  expected: { closedRepeatConfig: unknown; next: unknown }
}

const vectors = loadVectorFile<{
  meta: { caseCount: number; timeZone: string }
  statuses: Status[]
  copiedFields: string[]
  cases: SpawnRow[]
}>('task-completion-spawn.json')

const ROLL_URL = new URL('./task-completion-spawn-roll.ts', import.meta.url).href

/** The rolls of `rows` in a child `node` under `zone`, by row name. */
function rollInZone(zone: string, rows: SpawnRow[]): Record<string, unknown> {
  const script = `
    import { readFileSync } from 'node:fs'
    const { rollRow } = await import(${JSON.stringify(ROLL_URL)})
    const { statuses, copiedFields, rows } = JSON.parse(readFileSync(0, 'utf8'))
    const rolled = rows.map((row) => [row.name, rollRow(statuses, copiedFields, row.task, row.completedAt)])
    process.stdout.write(JSON.stringify(Object.fromEntries(rolled)))
  `
  const input = JSON.stringify({
    statuses: vectors.statuses,
    copiedFields: vectors.copiedFields,
    rows
  })
  return JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
      env: { ...process.env, TZ: zone },
      input,
      encoding: 'utf8'
    })
  )
}

const zoneOf = (row: SpawnRow): string => row.zone ?? vectors.meta.timeZone
const rolled: Record<string, unknown> = Object.assign(
  {},
  ...[...new Set(vectors.cases.map(zoneOf))].map((zone) =>
    rollInZone(
      zone,
      vectors.cases.filter((row) => zoneOf(row) === zone)
    )
  )
)

describe('task-completion-spawn vectors', () => {
  it('carries the recorded case count', () => {
    expect(vectors.cases.length).toBe(vectors.meta.caseCount)
  })

  it.each(vectors.cases.map((c) => [c.name, c] as const))('%s', (name, c) => {
    expect(rolled[name]).toEqual(c.expected)
  })
})
