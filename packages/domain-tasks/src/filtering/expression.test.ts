import { describe, expect, it } from 'vitest'
import { parseDateKey } from '../parsing/dates.ts'
import type { Priority } from '../parsing/types.ts'
import {
  filterByDueDateRange,
  filterByHasTime,
  filterByLocation,
  filterByProjects,
  filterByRepeatType,
  filterByStatuses,
  filterByTags
} from './dimensions.ts'
import {
  compileTaskFilterExpression,
  countTaskFilterRules,
  evaluateTaskFilterGroup,
  evaluateTaskFilterRule,
  isTaskFilterGroup,
  matchesTaskFilterExpression,
  type TaskFilterContext,
  type TaskFilterGroup,
  type TaskFilterNode,
  type TaskFilterRule
} from './expression.ts'
import { applyFiltersAndSort } from './filters.ts'
import type { DueDateFilterType, FilterProject, FilterTask, TaskNoteInfo } from './types.ts'

const NOW = new Date(2026, 4, 15, 14, 30, 0, 0) // Fri 2026-05-15

const PROJECTS: FilterProject[] = [
  {
    id: 'p-1',
    name: 'Alpha',
    color: '#f00',
    statuses: [
      { id: 's-todo', type: 'todo', color: '#aaa', order: 0 },
      { id: 's-prog', type: 'in_progress', color: '#0af', order: 1 },
      { id: 's-done', type: 'done', color: '#0a0', order: 2 }
    ]
  },
  {
    id: 'p-2',
    name: 'Beta',
    color: '#00f',
    statuses: [
      { id: 's-todo-2', type: 'todo', color: '#aaa', order: 0 },
      { id: 's-done-2', type: 'done', color: '#0a0', order: 1 }
    ]
  }
]

const NOTE_ENTRIES: TaskNoteInfo[] = [
  { id: 'n-root', title: 'Root Note', folderPath: '' },
  { id: 'n-work', title: 'Work', folderPath: 'work' },
  { id: 'n-work-sub', title: 'Work Sub', folderPath: 'work/q2' },
  { id: 'n-work-deep', title: 'Work Deep', folderPath: 'work/q2/launch' },
  { id: 'n-workshop', title: 'Workshop', folderPath: 'workshop' },
  { id: 'n-personal', title: 'Personal', folderPath: 'personal' },
  { id: 'n-personal-sub', title: 'Personal Sub', folderPath: 'personal/health' }
]

const NOTE_INDEX: ReadonlyMap<string, TaskNoteInfo> = new Map(
  NOTE_ENTRIES.map((entry) => [entry.id, entry])
)

// Independent reference oracle built directly on `dimensions.ts` (matching the
// original single-task evaluation semantics) to verify 100% parity under fuzzing.
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/
const DUE_PRESETS = new Set<string>([
  'none',
  'overdue',
  'today',
  'tomorrow',
  'this-week',
  'next-week',
  'this-month'
])

const refStrings = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : []

const refWithOp = (op: string, pos: string, neg: string, hit: boolean): boolean | null => {
  if (op === pos) return hit
  if (op === neg) return !hit
  return null
}

const refEvalRule = (
  task: FilterTask,
  rule: TaskFilterRule,
  ctx: TaskFilterContext
): boolean | null => {
  const op: string = rule.op
  switch (rule.field) {
    case 'title': {
      const q = refStrings(rule.values)[0]?.trim().toLowerCase() ?? ''
      if (q === '') return null
      return refWithOp(op, 'contains', 'notContains', task.title.toLowerCase().includes(q))
    }
    case 'priority': {
      const list = refStrings(rule.values)
      if (list.length === 0) return null
      return refWithOp(op, 'any', 'none', list.includes(task.priority))
    }
    case 'status': {
      const list = refStrings(rule.values)
      if (list.length === 0) return null
      return refWithOp(op, 'any', 'none', filterByStatuses([task], list).length === 1)
    }
    case 'project': {
      const list = refStrings(rule.values)
      if (list.length === 0) return null
      return refWithOp(op, 'any', 'none', filterByProjects([task], list).length === 1)
    }
    case 'tags': {
      if (op === 'empty') return task.tags.length === 0
      if (op === 'notEmpty') return task.tags.length > 0
      const list = refStrings(rule.values)
      if (list.length === 0) return null
      if (op === 'all') return list.every((tag) => filterByTags([task], [tag]).length === 1)
      return refWithOp(op, 'any', 'none', filterByTags([task], list).length === 1)
    }
    case 'due': {
      const checks: Array<() => boolean> = []
      for (const value of refStrings(rule.values)) {
        if (DUE_PRESETS.has(value)) {
          checks.push(
            () =>
              filterByDueDateRange(
                [task],
                { type: value as Exclude<DueDateFilterType, 'any' | 'custom'> },
                ctx.now,
                ctx.weekStartsOn
              ).length === 1
          )
        } else if (
          value === 'custom' &&
          typeof rule.dueStart === 'string' &&
          typeof rule.dueEnd === 'string' &&
          DATE_KEY.test(rule.dueStart) &&
          DATE_KEY.test(rule.dueEnd)
        ) {
          const customStart = parseDateKey(rule.dueStart)
          const customEnd = parseDateKey(rule.dueEnd)
          checks.push(
            () =>
              filterByDueDateRange(
                [task],
                { type: 'custom', customStart, customEnd },
                ctx.now,
                ctx.weekStartsOn
              ).length === 1
          )
        }
      }
      if (checks.length === 0) return null
      return refWithOp(
        op,
        'is',
        'isNot',
        checks.some((fn) => fn())
      )
    }
    case 'location': {
      const folderPaths = refStrings(rule.folderPaths)
      const noteIds = refStrings(rule.noteIds)
      if (folderPaths.length === 0 && noteIds.length === 0) return null
      const hit = filterByLocation([task], folderPaths, noteIds, ctx.noteIndex).length === 1
      return refWithOp(op, 'any', 'none', hit)
    }
    case 'repeat': {
      const value = refStrings(rule.values)[0]
      if ((value !== 'repeating' && value !== 'one-time') || op !== 'is') return null
      return filterByRepeatType([task], value).length === 1
    }
    case 'hasTime': {
      const value = refStrings(rule.values)[0]
      if ((value !== 'with-time' && value !== 'without-time') || op !== 'is') return null
      return filterByHasTime([task], value).length === 1
    }
    default:
      return null
  }
}

const refEvalGroup = (
  task: FilterTask,
  group: TaskFilterGroup,
  ctx: TaskFilterContext
): boolean | null => {
  if (group.match !== 'all' && group.match !== 'any' && group.match !== 'none') return null
  const results: boolean[] = []
  for (const node of Array.isArray(group.rules) ? group.rules : []) {
    const res = isTaskFilterGroup(node)
      ? refEvalGroup(task, node, ctx)
      : refEvalRule(task, node, ctx)
    if (res !== null) results.push(res)
  }
  if (results.length === 0) return null
  if (group.match === 'all') return results.every(Boolean)
  if (group.match === 'any') return results.some(Boolean)
  return !results.some(Boolean)
}

const refMatchesExpression = (
  task: FilterTask,
  expression: TaskFilterGroup,
  ctx: TaskFilterContext
): boolean => refEvalGroup(task, expression, ctx) ?? true

// Mulberry32 deterministic PRNG so fuzz tests are reproducible.
const createRng = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(rng: () => number, items: readonly T[]): T =>
  items[Math.floor(rng() * items.length)]

const pickSubset = <T>(rng: () => number, items: readonly T[], max: number): T[] => {
  const count = Math.floor(rng() * (max + 1))
  const out: T[] = []
  for (let i = 0; i < count; i++) out.push(pick(rng, items))
  return out
}

const TITLE_WORDS = ['Ship', 'Review', 'Fix', 'Café', 'Sync', 'Audit', 'Plan', 'Deploy', 'Beta']
const PRIORITIES: readonly Priority[] = ['urgent', 'high', 'medium', 'low', 'none']
const PROJECT_IDS = ['p-1', 'p-2', 'p-3', 'p-4']
const STATUS_IDS = ['s-todo', 's-prog', 's-done', 's-todo-2', 's-done-2']
const TAG_POOL = ['Work', 'work', 'WORK', 'Urgent', 'café', 'cafe', 'Release', 'Q2', 'ops', 'bug']
const FOLDER_POOL = ['', 'work', 'work/q2', 'workshop', 'personal', 'missing']
const NOTE_ID_POOL = [...NOTE_ENTRIES.map((n) => n.id), 'n-unknown']
const DUE_VALUES: ReadonlyArray<Exclude<DueDateFilterType, 'any'>> = [
  'none',
  'overdue',
  'today',
  'tomorrow',
  'this-week',
  'next-week',
  'this-month',
  'custom'
]

const generateTasks = (count: number, seed: number): FilterTask[] => {
  const rng = createRng(seed)
  const tasks: FilterTask[] = []
  for (let i = 0; i < count; i++) {
    const dueRoll = rng()
    let dueDate: Date | null = null
    if (dueRoll > 0.2) {
      const dayOffset = Math.floor(rng() * 35) - 10 // -10 .. +24 days from NOW
      const hour = Math.floor(rng() * 24)
      const minute = Math.floor(rng() * 60)
      dueDate = new Date(
        NOW.getFullYear(),
        NOW.getMonth(),
        NOW.getDate() + dayOffset,
        hour,
        minute,
        0,
        0
      )
    }
    const completed = rng() < 0.25 ? new Date(NOW.getTime() - 86_400_000) : null
    const sourceRoll = rng()
    const sourceNoteId = sourceRoll < 0.35 ? null : sourceRoll < 0.4 ? '' : pick(rng, NOTE_ID_POOL)

    tasks.push({
      id: `task-${i}`,
      title: `${pick(rng, TITLE_WORDS)} ${pick(rng, TITLE_WORDS)} #${i}`,
      projectId: pick(rng, PROJECT_IDS),
      statusId: pick(rng, STATUS_IDS),
      parentId: null,
      priority: pick(rng, PRIORITIES),
      dueDate,
      dueTime: rng() < 0.4 ? '09:30' : null,
      createdAt: new Date(NOW.getTime() - i * 1000),
      completedAt: completed,
      archivedAt: null,
      isRepeating: rng() < 0.3,
      tags: pickSubset(rng, TAG_POOL, 4),
      sourceNoteId,
      linkedNoteIds: pickSubset(rng, NOTE_ID_POOL, 3)
    })
  }
  return tasks
}

const generateRule = (rng: () => number): TaskFilterRule => {
  const kind = Math.floor(rng() * 11)
  switch (kind) {
    case 0:
      return {
        field: 'title',
        op: rng() < 0.5 ? 'contains' : 'notContains',
        values: rng() < 0.1 ? ['   '] : [pick(rng, TITLE_WORDS)]
      }
    case 1:
      return {
        field: 'priority',
        op: rng() < 0.5 ? 'any' : 'none',
        values: pickSubset(rng, PRIORITIES, 3)
      }
    case 2:
      return {
        field: 'status',
        op: rng() < 0.5 ? 'any' : 'none',
        values: pickSubset(rng, STATUS_IDS, 3)
      }
    case 3:
      return {
        field: 'project',
        op: rng() < 0.5 ? 'any' : 'none',
        values: pickSubset(rng, PROJECT_IDS, 3)
      }
    case 4: {
      const op = pick(rng, ['any', 'all', 'none', 'empty', 'notEmpty'] as const)
      return { field: 'tags', op, values: pickSubset(rng, TAG_POOL, 4) }
    }
    case 5: {
      const values = pickSubset(rng, DUE_VALUES, 3)
      const validCustom = rng() < 0.75
      return {
        field: 'due',
        op: rng() < 0.6 ? 'is' : 'isNot',
        values,
        dueStart: validCustom ? '2026-05-12' : 'invalid',
        dueEnd: validCustom ? '2026-05-21' : null
      }
    }
    case 6:
      return {
        field: 'location',
        op: rng() < 0.6 ? 'any' : 'none',
        folderPaths: pickSubset(rng, FOLDER_POOL, 2),
        noteIds: pickSubset(rng, NOTE_ID_POOL, 2)
      }
    case 7:
      return {
        field: 'repeat',
        op: 'is',
        values: [rng() < 0.5 ? 'repeating' : 'one-time']
      }
    case 8:
      return {
        field: 'hasTime',
        op: 'is',
        values: [rng() < 0.5 ? 'with-time' : 'without-time']
      }
    case 9:
      // Unknown future field from sync must be skipped cleanly.
      return {
        field: 'futureField' as TaskFilterRule['field'],
        op: 'is',
        values: ['x']
      } as TaskFilterRule
    default:
      // Unknown operator from sync must be skipped cleanly.
      return {
        field: 'project',
        op: 'futureOp' as 'any',
        values: ['p-1']
      }
  }
}

const generateGroup = (rng: () => number, depth: number): TaskFilterGroup => {
  const match =
    rng() < 0.08
      ? ('futureMatch' as TaskFilterGroup['match'])
      : pick(rng, ['all', 'any', 'none'] as const)
  const count = Math.floor(rng() * 5)
  const rules: TaskFilterNode[] = []
  for (let i = 0; i < count; i++) {
    if (depth < 2 && rng() < 0.35) {
      rules.push(generateGroup(rng, depth + 1))
    } else {
      rules.push(generateRule(rng))
    }
  }
  return { match, rules }
}

describe('compileTaskFilterExpression', () => {
  it('handles edge cases: empty/skipped expressions, duplicate folded tags, root folders, and missing noteIndex', () => {
    const tasks = generateTasks(20, 7)
    const ctxWithIndex: TaskFilterContext = { now: NOW, weekStartsOn: 1, noteIndex: NOTE_INDEX }
    const ctxWithoutIndex: TaskFilterContext = { now: NOW, weekStartsOn: 1 }

    // Fully skipped expression passes every task.
    const skippedExpr: TaskFilterGroup = {
      match: 'none',
      rules: [
        { field: 'title', op: 'contains', values: ['   '] },
        { field: 'project', op: 'any', values: [] },
        { field: 'futureField' as 'title', op: 'contains', values: ['x'] }
      ]
    }
    expect(countTaskFilterRules(skippedExpr)).toBe(0)
    expect(evaluateTaskFilterGroup(tasks[0], skippedExpr, ctxWithIndex)).toBeNull()
    const skippedCompiled = compileTaskFilterExpression(skippedExpr, ctxWithIndex)
    expect(tasks.every(skippedCompiled)).toBe(true)

    // `tags: all` deduplicates folded rule tags so ['Work', 'work'] matches a 1-tag task ['WORK'].
    const singleTagTask: FilterTask = { ...tasks[0], tags: ['WORK'] }
    const dupTagRule: TaskFilterRule = { field: 'tags', op: 'all', values: ['Work', 'work'] }
    expect(evaluateTaskFilterRule(singleTagTask, dupTagRule, ctxWithIndex)).toBe(true)

    // `location` with missing noteIndex evaluates to hit=false (any -> false, none -> true), never skipped.
    const locAny: TaskFilterRule = {
      field: 'location',
      op: 'any',
      folderPaths: ['work'],
      noteIds: []
    }
    const locNone: TaskFilterRule = {
      field: 'location',
      op: 'none',
      folderPaths: ['work'],
      noteIds: []
    }
    expect(evaluateTaskFilterRule(tasks[0], locAny, ctxWithoutIndex)).toBe(false)
    expect(evaluateTaskFilterRule(tasks[0], locNone, ctxWithoutIndex)).toBe(true)
    expect(countTaskFilterRules({ match: 'all', rules: [locAny, locNone] })).toBe(2)

    // Subfolder boundary: folder 'work' matches 'work' and 'work/q2', NOT 'workshop'.
    const workTask: FilterTask = { ...tasks[0], sourceNoteId: 'n-work-sub', linkedNoteIds: [] }
    const workshopTask: FilterTask = { ...tasks[0], sourceNoteId: 'n-workshop', linkedNoteIds: [] }
    const locCompiled = compileTaskFilterExpression({ match: 'all', rules: [locAny] }, ctxWithIndex)
    expect(locCompiled(workTask)).toBe(true)
    expect(locCompiled(workshopTask)).toBe(false)

    // Invalid Date (NaN timestamp) must match single-window `isNot` (true) and fail `is` (false),
    // identical to the reference dimension filter and multi-window path.
    const invalidDueTask: FilterTask = { ...tasks[0], dueDate: new Date(Number.NaN) }
    const singleDueIs: TaskFilterGroup = {
      match: 'all',
      rules: [{ field: 'due', op: 'is', values: ['today'] }]
    }
    const singleDueIsNot: TaskFilterGroup = {
      match: 'all',
      rules: [{ field: 'due', op: 'isNot', values: ['today'] }]
    }
    expect(compileTaskFilterExpression(singleDueIs, ctxWithIndex)(invalidDueTask)).toBe(
      refMatchesExpression(invalidDueTask, singleDueIs, ctxWithIndex)
    )
    expect(compileTaskFilterExpression(singleDueIsNot, ctxWithIndex)(invalidDueTask)).toBe(true)
    expect(compileTaskFilterExpression(singleDueIsNot, ctxWithIndex)(invalidDueTask)).toBe(
      refMatchesExpression(invalidDueTask, singleDueIsNot, ctxWithIndex)
    )
  })

  it('maintains 100% differential parity with the dimension-filter reference across 1,500 tasks and 80 randomized nested expressions', () => {
    const tasks = generateTasks(1_500, 42)
    const rng = createRng(1337)

    for (let exprIndex = 0; exprIndex < 80; exprIndex++) {
      const expression = generateGroup(rng, 0)
      const weekStartsOn: 0 | 1 = exprIndex % 2 === 0 ? 0 : 1
      const ctx: TaskFilterContext = {
        now: NOW,
        weekStartsOn,
        noteIndex: exprIndex % 5 === 0 ? undefined : NOTE_INDEX
      }

      const compiled = compileTaskFilterExpression(expression, ctx)
      for (let i = 0; i < tasks.length; i++) {
        const task = tasks[i]
        const expected = refMatchesExpression(task, expression, ctx)
        const actualCompiled = compiled(task)
        if (actualCompiled !== expected) {
          throw new Error(
            `Compiled mismatch at expr=${exprIndex} task=${task.id}: expected=${expected} actual=${actualCompiled} expr=${JSON.stringify(expression)}`
          )
        }
      }
      // Spot-check single-task wrapper parity on a slice to keep runtime tight.
      for (let i = 0; i < 25; i++) {
        expect(matchesTaskFilterExpression(tasks[i], expression, ctx)).toBe(compiled(tasks[i]))
      }
    }
  })

  it('wires compileTaskFilterExpression through applyFiltersAndSort with exact parity', () => {
    const tasks = generateTasks(400, 99)
    const expression: TaskFilterGroup = {
      match: 'all',
      rules: [
        { field: 'project', op: 'any', values: ['p-1', 'p-2'] },
        { field: 'due', op: 'is', values: ['overdue', 'today', 'this-week'] },
        {
          match: 'any',
          rules: [
            { field: 'tags', op: 'all', values: ['work', 'Q2'] },
            { field: 'location', op: 'any', folderPaths: ['work'], noteIds: ['n-personal'] }
          ]
        }
      ]
    }
    const ctx: TaskFilterContext = { now: NOW, weekStartsOn: 1, noteIndex: NOTE_INDEX }

    const filtered = applyFiltersAndSort(
      tasks,
      {
        search: '',
        projectIds: [],
        priorities: [],
        tags: [],
        dueDate: { type: 'any' },
        statusIds: [],
        completion: 'all',
        repeatType: 'all',
        hasTime: 'all',
        expression
      },
      { field: 'createdAt', direction: 'asc' },
      PROJECTS,
      NOW,
      1,
      NOTE_INDEX
    )

    const expectedIds = tasks
      .filter((task) => refMatchesExpression(task, expression, ctx))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((t) => t.id)

    expect(filtered.map((t) => t.id)).toEqual(expectedIds)
  })
})
