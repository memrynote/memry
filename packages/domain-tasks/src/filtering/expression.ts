/**
 * Advanced task filter: rules combined with all / any / none groups.
 *
 * The tree is JSON as stored and synced (a saved filter's top-level
 * `expression`, docs/protocol §13.7.14), so it holds only strings: a custom due
 * range is a pair of `YYYY-MM-DD` local date keys. Each rule reuses the
 * dimension filter the chip filters run, so a rule and the chip it replaces
 * match the same tasks.
 *
 * A rule this build cannot evaluate, because a newer build wrote a field or
 * operator it does not know or because the rule has no value yet, is skipped:
 * it drops out of its group instead of matching everything or nothing. A group
 * with nothing left to evaluate is skipped the same way.
 */
import { foldTag } from '@memry/shared/tag-fold'
import {
  addDays,
  addWeeks,
  endOfDay,
  endOfMonth,
  endOfWeek,
  parseDateKey,
  startOfDay,
  startOfWeek
} from '../parsing/dates.ts'
import type { Priority } from '../parsing/types.ts'
import type {
  DueDateFilterType,
  FilterTask,
  HasTimeFilterType,
  RepeatFilterType,
  TaskNoteIndex
} from './types.ts'

export type TaskFilterMatch = 'all' | 'any' | 'none'

export type TaskFilterRule =
  | { field: 'title'; op: 'contains' | 'notContains'; values: string[] }
  | { field: 'priority'; op: 'any' | 'none'; values: Priority[] }
  | { field: 'status'; op: 'any' | 'none'; values: string[] }
  | { field: 'project'; op: 'any' | 'none'; values: string[] }
  | { field: 'tags'; op: 'any' | 'all' | 'none' | 'empty' | 'notEmpty'; values: string[] }
  | {
      field: 'due'
      op: 'is' | 'isNot'
      values: Array<Exclude<DueDateFilterType, 'any'>>
      /** `YYYY-MM-DD`; read only when `values` holds `custom`. */
      dueStart?: string | null
      dueEnd?: string | null
    }
  | {
      field: 'location'
      op: 'any' | 'none'
      /** Vault-relative folders, subfolders included. */
      folderPaths: string[]
      noteIds: string[]
    }
  | { field: 'repeat'; op: 'is'; values: Array<Exclude<RepeatFilterType, 'all'>> }
  | { field: 'hasTime'; op: 'is'; values: Array<Exclude<HasTimeFilterType, 'all'>> }

export type TaskFilterField = TaskFilterRule['field']

export interface TaskFilterGroup {
  match: TaskFilterMatch
  rules: TaskFilterNode[]
}

export type TaskFilterNode = TaskFilterGroup | TaskFilterRule

export const isTaskFilterGroup = (node: TaskFilterNode): node is TaskFilterGroup => 'match' in node

export interface TaskFilterContext {
  now: Date
  weekStartsOn: 0 | 1
  /** Required for a `location` rule to match anything; see `filterByLocation`. */
  noteIndex?: TaskNoteIndex
}

type TaskFilterPredicate = (task: FilterTask) => boolean

const ALWAYS_TRUE: TaskFilterPredicate = () => true
const ALWAYS_FALSE: TaskFilterPredicate = () => false

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

const strings = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : []

const compileDueRule = (
  rule: Extract<TaskFilterRule, { field: 'due' }>,
  ctx: TaskFilterContext,
  negate: boolean
): TaskFilterPredicate | null => {
  let matchNone = false
  let matchOverdue = false
  let todayStartMs = 0
  let hasTodayStart = false
  const windows: Array<[number, number]> = []

  const getTodayStartMs = (): number => {
    if (!hasTodayStart) {
      todayStartMs = startOfDay(ctx.now).getTime()
      hasTodayStart = true
    }
    return todayStartMs
  }

  for (const value of strings(rule.values)) {
    switch (value) {
      case 'none':
        matchNone = true
        break
      case 'overdue':
        matchOverdue = true
        getTodayStartMs()
        break
      case 'today':
        windows.push([getTodayStartMs(), endOfDay(ctx.now).getTime()])
        break
      case 'tomorrow': {
        const tomorrow = addDays(ctx.now, 1)
        windows.push([startOfDay(tomorrow).getTime(), endOfDay(tomorrow).getTime()])
        break
      }
      case 'this-week':
        windows.push([getTodayStartMs(), endOfWeek(ctx.now, ctx.weekStartsOn).getTime()])
        break
      case 'next-week': {
        const nextWeek = addWeeks(ctx.now, 1)
        windows.push([
          startOfWeek(nextWeek, ctx.weekStartsOn).getTime(),
          endOfWeek(nextWeek, ctx.weekStartsOn).getTime()
        ])
        break
      }
      case 'this-month':
        windows.push([getTodayStartMs(), endOfMonth(ctx.now).getTime()])
        break
      case 'custom': {
        if (
          typeof rule.dueStart === 'string' &&
          typeof rule.dueEnd === 'string' &&
          DATE_KEY.test(rule.dueStart) &&
          DATE_KEY.test(rule.dueEnd)
        ) {
          const customStart = parseDateKey(rule.dueStart)
          const customEnd = parseDateKey(rule.dueEnd)
          windows.push([startOfDay(customStart).getTime(), endOfDay(customEnd).getTime()])
        }
        break
      }
      default:
        break
    }
  }

  if (!matchNone && !matchOverdue && windows.length === 0) return null

  if (!matchNone && !matchOverdue && windows.length === 1) {
    const [startMs, endMs] = windows[0]
    return negate
      ? (task) => {
          const dueDate = task.dueDate
          if (!dueDate) return true
          const time = dueDate.getTime()
          return !(time >= startMs && time <= endMs)
        }
      : (task) => {
          const dueDate = task.dueDate
          if (!dueDate) return false
          const time = dueDate.getTime()
          return time >= startMs && time <= endMs
        }
  }

  return (task) => {
    const dueDate = task.dueDate
    if (!dueDate) return negate ? !matchNone : matchNone
    const time = dueDate.getTime()
    if (matchOverdue && time < todayStartMs && !task.completedAt) return !negate
    for (let i = 0; i < windows.length; i++) {
      const window = windows[i]
      if (time >= window[0] && time <= window[1]) return !negate
    }
    return negate
  }
}

const compileTagsRule = (op: string, values: unknown): TaskFilterPredicate | null => {
  if (op === 'empty') return (task) => task.tags.length === 0
  if (op === 'notEmpty') return (task) => task.tags.length > 0
  if (op !== 'all' && op !== 'any' && op !== 'none') return null

  const list = strings(values)
  if (list.length === 0) return null

  const folded = list.map(foldTag)

  if (op === 'all') {
    const unique = Array.from(new Set(folded))
    if (unique.length === 1) {
      const wanted = unique[0]
      return (task) => {
        const tags = task.tags
        for (let i = 0; i < tags.length; i++) {
          if (foldTag(tags[i]) === wanted) return true
        }
        return false
      }
    }
    if (unique.length === 2) {
      const [first, second] = unique
      return (task) => {
        const tags = task.tags
        if (tags.length < 2) return false
        let hasFirst = false
        let hasSecond = false
        for (let i = 0; i < tags.length; i++) {
          const current = foldTag(tags[i])
          if (current === first) hasFirst = true
          else if (current === second) hasSecond = true
          if (hasFirst && hasSecond) return true
        }
        return false
      }
    }
    const required = new Set(unique)
    const need = required.size
    return (task) => {
      const tags = task.tags
      if (tags.length < need) return false
      let matched: Set<string> | null = null
      for (let i = 0; i < tags.length; i++) {
        const current = foldTag(tags[i])
        if (!required.has(current)) continue
        if (matched === null) matched = new Set<string>()
        matched.add(current)
        if (matched.size === need) return true
      }
      return false
    }
  }

  const negate = op === 'none'
  const selected = new Set(folded)
  if (selected.size === 1) {
    const wanted = folded[0]
    return (task) => {
      const tags = task.tags
      for (let i = 0; i < tags.length; i++) {
        if (foldTag(tags[i]) === wanted) return !negate
      }
      return negate
    }
  }

  return (task) => {
    const tags = task.tags
    for (let i = 0; i < tags.length; i++) {
      if (selected.has(foldTag(tags[i]))) return !negate
    }
    return negate
  }
}

const compileLocationRule = (
  rule: Extract<TaskFilterRule, { field: 'location' }>,
  ctx: TaskFilterContext,
  negate: boolean
): TaskFilterPredicate | null => {
  const folderPaths = strings(rule.folderPaths)
  const noteIds = strings(rule.noteIds)
  if (folderPaths.length === 0 && noteIds.length === 0) return null

  const noteIndex = ctx.noteIndex
  if (!noteIndex) return negate ? ALWAYS_TRUE : ALWAYS_FALSE

  const selectedNotes = noteIds.length > 0 ? new Set(noteIds) : null
  const folderExact = folderPaths.length > 0 ? new Set(folderPaths) : null
  const folderPrefixes = folderPaths.map((path) => `${path}/`)
  const folderMatchCache = folderPrefixes.length > 0 ? new Map<string, boolean>() : null

  const matchesNoteId = (noteId: string): boolean => {
    if (selectedNotes?.has(noteId)) return true
    if (folderExact === null) return false
    const info = noteIndex.get(noteId)
    if (info === undefined) return false
    const folderPath = info.folderPath
    if (folderExact.has(folderPath)) return true
    const cached = folderMatchCache?.get(folderPath)
    if (cached !== undefined) return cached
    for (let i = 0; i < folderPrefixes.length; i++) {
      if (folderPath.startsWith(folderPrefixes[i])) {
        folderMatchCache?.set(folderPath, true)
        return true
      }
    }
    folderMatchCache?.set(folderPath, false)
    return false
  }

  return (task) => {
    if (task.sourceNoteId && matchesNoteId(task.sourceNoteId)) return !negate
    const linked = task.linkedNoteIds
    for (let i = 0; i < linked.length; i++) {
      if (matchesNoteId(linked[i])) return !negate
    }
    return negate
  }
}

/**
 * Compiles one rule into a reusable predicate, or `null` when this build skips
 * it (unknown field or operator, or no value yet).
 *
 * The tree comes from storage and sync, so every read below tolerates a shape
 * other than the type says: a newer build's field reaches `default`, and a
 * value list that is not strings counts as empty.
 */
const compileTaskFilterRule = (
  rule: TaskFilterRule,
  ctx: TaskFilterContext
): TaskFilterPredicate | null => {
  const op: string = rule.op
  switch (rule.field) {
    case 'title': {
      if (op !== 'contains' && op !== 'notContains') return null
      const query = strings(rule.values)[0]?.trim().toLowerCase() ?? ''
      if (query === '') return null
      return op === 'contains'
        ? (task) => task.title.toLowerCase().includes(query)
        : (task) => !task.title.toLowerCase().includes(query)
    }
    case 'priority': {
      if (op !== 'any' && op !== 'none') return null
      // An unknown priority matches no task, as in the chip filter.
      const list = strings(rule.values)
      if (list.length === 0) return null
      if (list.length === 1) {
        const expected = list[0]
        return op === 'any'
          ? (task) => task.priority === expected
          : (task) => task.priority !== expected
      }
      const allowed = new Set<string>(list)
      return op === 'any'
        ? (task) => allowed.has(task.priority)
        : (task) => !allowed.has(task.priority)
    }
    case 'status': {
      if (op !== 'any' && op !== 'none') return null
      const list = strings(rule.values)
      if (list.length === 0) return null
      if (list.length === 1) {
        const expected = list[0]
        return op === 'any'
          ? (task) => task.statusId === expected
          : (task) => task.statusId !== expected
      }
      const allowed = new Set(list)
      return op === 'any'
        ? (task) => allowed.has(task.statusId)
        : (task) => !allowed.has(task.statusId)
    }
    case 'project': {
      if (op !== 'any' && op !== 'none') return null
      const list = strings(rule.values)
      if (list.length === 0) return null
      if (list.length === 1) {
        const expected = list[0]
        return op === 'any'
          ? (task) => task.projectId === expected
          : (task) => task.projectId !== expected
      }
      const allowed = new Set(list)
      return op === 'any'
        ? (task) => allowed.has(task.projectId)
        : (task) => !allowed.has(task.projectId)
    }
    case 'tags':
      return compileTagsRule(op, rule.values)
    case 'due': {
      if (op !== 'is' && op !== 'isNot') return null
      return compileDueRule(rule, ctx, op === 'isNot')
    }
    case 'location': {
      if (op !== 'any' && op !== 'none') return null
      return compileLocationRule(rule, ctx, op === 'none')
    }
    case 'repeat': {
      const value = strings(rule.values)[0]
      if ((value !== 'repeating' && value !== 'one-time') || op !== 'is') return null
      return value === 'repeating' ? (task) => task.isRepeating : (task) => !task.isRepeating
    }
    case 'hasTime': {
      const value = strings(rule.values)[0]
      if ((value !== 'with-time' && value !== 'without-time') || op !== 'is') return null
      return value === 'with-time'
        ? (task) => task.dueTime !== null
        : (task) => task.dueTime === null
    }
    default:
      return null
  }
}

const GROUP_MATCHES = new Set<string>(['all', 'any', 'none'])

const compileTaskFilterGroup = (
  group: TaskFilterGroup,
  ctx: TaskFilterContext
): TaskFilterPredicate | null => {
  const match: string = group.match
  if (!GROUP_MATCHES.has(match)) return null

  const predicates: TaskFilterPredicate[] = []
  for (const node of Array.isArray(group.rules) ? group.rules : []) {
    const compiled = isTaskFilterGroup(node)
      ? compileTaskFilterGroup(node, ctx)
      : compileTaskFilterRule(node, ctx)
    if (compiled !== null) predicates.push(compiled)
  }

  if (predicates.length === 0) return null
  if (predicates.length === 1) {
    const only = predicates[0]
    return match === 'none' ? (task) => !only(task) : only
  }

  if (match === 'all') {
    return (task) => {
      for (let i = 0; i < predicates.length; i++) {
        if (!predicates[i](task)) return false
      }
      return true
    }
  }
  if (match === 'any') {
    return (task) => {
      for (let i = 0; i < predicates.length; i++) {
        if (predicates[i](task)) return true
      }
      return false
    }
  }
  return (task) => {
    for (let i = 0; i < predicates.length; i++) {
      if (predicates[i](task)) return false
    }
    return true
  }
}

/**
 * Compiles an expression tree once for a filter pass, hoisting sets, folded
 * tags, date windows, and folder prefixes and short-circuiting groups. A fully
 * skipped expression returns a predicate that passes every task.
 */
export const compileTaskFilterExpression = (
  expression: TaskFilterGroup,
  ctx: TaskFilterContext
): ((task: FilterTask) => boolean) => compileTaskFilterGroup(expression, ctx) ?? ALWAYS_TRUE

/**
 * `true` or `false` for a rule this build can evaluate, `null` for one it
 * skips (unknown field or operator, or no value yet).
 */
export const evaluateTaskFilterRule = (
  task: FilterTask,
  rule: TaskFilterRule,
  ctx: TaskFilterContext
): boolean | null => {
  const predicate = compileTaskFilterRule(rule, ctx)
  return predicate ? predicate(task) : null
}

/** Same contract as `evaluateTaskFilterRule`, for a whole group. */
export const evaluateTaskFilterGroup = (
  task: FilterTask,
  group: TaskFilterGroup,
  ctx: TaskFilterContext
): boolean | null => {
  const predicate = compileTaskFilterGroup(group, ctx)
  return predicate ? predicate(task) : null
}

/** Whether a task passes the expression. A fully skipped expression passes every task. */
export const matchesTaskFilterExpression = (
  task: FilterTask,
  expression: TaskFilterGroup,
  ctx: TaskFilterContext
): boolean => compileTaskFilterExpression(expression, ctx)(task)

/**
 * Rules this build evaluates, at any depth, inside groups it evaluates.
 */
export const countTaskFilterRules = (expression: TaskFilterGroup | null | undefined): number => {
  if (!expression) return 0
  let count = 0
  const visit = (group: TaskFilterGroup): void => {
    if (!GROUP_MATCHES.has(group.match)) return
    for (const node of Array.isArray(group.rules) ? group.rules : []) {
      if (isTaskFilterGroup(node)) visit(node)
      else if (compileTaskFilterRule(node, PROBE_CONTEXT) !== null) count++
    }
  }
  visit(expression)
  return count
}

const PROBE_CONTEXT: TaskFilterContext = { now: new Date(0), weekStartsOn: 0 }
