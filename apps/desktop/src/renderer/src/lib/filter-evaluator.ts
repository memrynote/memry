/**
 * Filter Evaluator
 *
 * Pure logic module for evaluating FilterExpression against notes.
 * Supports AND/OR/NOT nesting and various operators per property type.
 *
 * @module filter-evaluator
 */

import type { NoteWithProperties, FilterExpression } from '@memry/contracts/folder-view-api'
import { createLogger } from '@/lib/logger'
import { stringifyUnknown } from '@/lib/stringify-unknown'
import { compareCalendarDays, compareDates } from '@/lib/filter-date-compare'

const log = createLogger('Evaluator:Filter')

// ============================================================================
// Types
// ============================================================================

export type PropertyType =
  | 'text'
  | 'number'
  | 'checkbox'
  | 'date'
  | 'select'
  | 'multiselect'
  | 'url'
  | 'rating'
  | 'relation'

export interface Operator {
  value: string
  label: string
  /** Whether this operator requires a value input */
  needsValue: boolean
}

export interface ParsedCondition {
  property: string
  operator: string
  value: unknown
}

// ============================================================================
// Operator Definitions
// ============================================================================

const TEXT_OPERATORS: Operator[] = [
  { value: '==', label: 'is', needsValue: true },
  { value: '!=', label: 'is not', needsValue: true },
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'notContains', label: 'does not contain', needsValue: true },
  { value: 'startsWith', label: 'starts with', needsValue: true },
  { value: 'endsWith', label: 'ends with', needsValue: true },
  { value: 'isEmpty', label: 'is empty', needsValue: false },
  { value: 'isNotEmpty', label: 'is not empty', needsValue: false }
]

const NUMBER_OPERATORS: Operator[] = [
  { value: '==', label: 'equals', needsValue: true },
  { value: '!=', label: 'does not equal', needsValue: true },
  { value: '>', label: 'greater than', needsValue: true },
  { value: '>=', label: 'greater than or equal', needsValue: true },
  { value: '<', label: 'less than', needsValue: true },
  { value: '<=', label: 'less than or equal', needsValue: true }
]

const DATE_OPERATORS: Operator[] = [
  { value: '==', label: 'is', needsValue: true },
  { value: '!=', label: 'is not', needsValue: true },
  { value: 'before', label: 'is before', needsValue: true },
  { value: 'after', label: 'is after', needsValue: true },
  { value: 'isEmpty', label: 'is empty', needsValue: false },
  { value: 'isNotEmpty', label: 'is not empty', needsValue: false }
]

const CHECKBOX_OPERATORS: Operator[] = [
  { value: 'isChecked', label: 'is checked', needsValue: false },
  { value: 'isUnchecked', label: 'is unchecked', needsValue: false }
]

const SELECT_OPERATORS: Operator[] = [
  { value: '==', label: 'is', needsValue: true },
  { value: '!=', label: 'is not', needsValue: true },
  { value: 'isEmpty', label: 'is empty', needsValue: false },
  { value: 'isNotEmpty', label: 'is not empty', needsValue: false }
]

const MULTISELECT_OPERATORS: Operator[] = [
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'notContains', label: 'does not contain', needsValue: true },
  { value: 'isEmpty', label: 'is empty', needsValue: false },
  { value: 'isNotEmpty', label: 'is not empty', needsValue: false }
]

const URL_OPERATORS: Operator[] = [
  { value: '==', label: 'is', needsValue: true },
  { value: '!=', label: 'is not', needsValue: true },
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'isEmpty', label: 'is empty', needsValue: false },
  { value: 'isNotEmpty', label: 'is not empty', needsValue: false }
]

const RATING_OPERATORS: Operator[] = [
  { value: '==', label: 'equals', needsValue: true },
  { value: '!=', label: 'does not equal', needsValue: true },
  { value: '>=', label: 'at least', needsValue: true },
  { value: '<=', label: 'at most', needsValue: true }
]

// ============================================================================
// Operator Utilities
// ============================================================================

/**
 * Get available operators for a property type.
 */
export function getOperatorsForType(type: PropertyType): Operator[] {
  switch (type) {
    case 'text':
      return TEXT_OPERATORS
    case 'number':
      return NUMBER_OPERATORS
    case 'date':
      return DATE_OPERATORS
    case 'checkbox':
      return CHECKBOX_OPERATORS
    case 'select':
      return SELECT_OPERATORS
    case 'multiselect':
    case 'relation':
      return MULTISELECT_OPERATORS
    case 'url':
      return URL_OPERATORS
    case 'rating':
      return RATING_OPERATORS
    default:
      return TEXT_OPERATORS
  }
}

/**
 * Get the default operator for a property type.
 */
export function getDefaultOperator(type: PropertyType): string {
  switch (type) {
    case 'checkbox':
      return 'isChecked'
    case 'multiselect':
      return 'contains'
    default:
      return '=='
  }
}

// ============================================================================
// Expression Parsing
// ============================================================================

const PARSE_OPERATORS = [
  '>=',
  '<=',
  '!=',
  '==',
  '>',
  '<',
  'notContains',
  'contains',
  'startsWith',
  'endsWith',
  'isNotEmpty',
  'isEmpty',
  'isChecked',
  'isUnchecked',
  'before',
  'after'
] as const

const NO_VALUE_OPERATORS = new Set(['isEmpty', 'isNotEmpty', 'isChecked', 'isUnchecked'])
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/
const ISO_DATE_TIME_REGEX = /^\d{4}-\d{2}-\d{2}T/
const MAX_CACHE_SIZE = 256

const parsedExpressionCache = new Map<string, ParsedCondition | null>()

function parseExpressionUncached(expr: string): ParsedCondition | null {
  if (!expr || typeof expr !== 'string') {
    return null
  }

  const trimmed = expr.trim()

  for (const op of PARSE_OPERATORS) {
    const opIndex = trimmed.indexOf(` ${op}`)
    if (opIndex === -1) continue

    const property = trimmed.slice(0, opIndex).trim()
    const afterOp = trimmed.slice(opIndex + op.length + 1).trim()

    if (NO_VALUE_OPERATORS.has(op)) {
      return { property, operator: op, value: null }
    }

    const value = parseValue(afterOp)
    return { property, operator: op, value }
  }

  return null
}

function parseExpressionCached(expr: string): ParsedCondition | null {
  if (!expr || typeof expr !== 'string') {
    return null
  }
  if (parsedExpressionCache.has(expr)) {
    return parsedExpressionCache.get(expr) ?? null
  }
  const parsed = parseExpressionUncached(expr)
  if (parsedExpressionCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = parsedExpressionCache.keys().next().value
    if (oldestKey !== undefined) {
      parsedExpressionCache.delete(oldestKey)
    }
  }
  parsedExpressionCache.set(expr, parsed)
  return parsed
}

/**
 * Parse a simple expression string into components.
 *
 * Supported formats:
 * - `property == "value"` (quoted string)
 * - `property == value` (unquoted)
 * - `property >= 5` (number)
 * - `property contains "text"`
 * - `property isEmpty`
 *
 * @param expr - Expression string like 'status == "done"'
 * @returns Parsed condition or null if parsing fails
 */
export function parseExpression(expr: string): ParsedCondition | null {
  const cached = parseExpressionCached(expr)
  return cached ? { ...cached } : null
}

/**
 * Parse a value string, handling quoted strings and numbers.
 */
function parseValue(valueStr: string): unknown {
  const trimmed = valueStr.trim()

  // Quoted string
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }

  // Boolean
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false

  // Number
  const num = Number(trimmed)
  if (!isNaN(num)) return num

  // Unquoted string
  return trimmed
}

/**
 * Serialize a condition back to expression string.
 */
export function serializeCondition(condition: ParsedCondition): string {
  const { property, operator, value } = condition

  // Operators that don't need values
  if (['isEmpty', 'isNotEmpty', 'isChecked', 'isUnchecked'].includes(operator)) {
    return `${property} ${operator}`
  }

  // Format value
  let valueStr: string
  if (typeof value === 'string') {
    valueStr = `"${value}"`
  } else if (value === null || value === undefined) {
    valueStr = '""'
  } else {
    valueStr = stringifyUnknown(value)
  }

  return `${property} ${operator} ${valueStr}`
}

// ============================================================================
// Filter Evaluation
// ============================================================================

export type CompiledFilter = (note: NoteWithProperties) => boolean

const compiledStringFilterCache = new Map<string, CompiledFilter>()

function getPropertyGetter(property: string): (note: NoteWithProperties) => unknown {
  switch (property) {
    case 'title':
      return (note) => note.title
    case 'folder':
      return (note) => note.folder
    case 'tags':
      return (note) => note.tags
    case 'created':
      return (note) => note.created
    case 'modified':
      return (note) => note.modified
    case 'wordCount':
      return (note) => note.wordCount
    case 'emoji':
      return (note) => note.emoji
    case 'path':
      return (note) => note.path
    default:
      return (note) => note.properties[property]
  }
}

function compileEqualMatcher(expected: unknown): (actual: unknown) => boolean {
  if (expected === '') return isEmpty

  if (typeof expected === 'string') {
    const isDateShaped = DATE_ONLY_REGEX.test(expected) || ISO_DATE_TIME_REGEX.test(expected)
    const expectedLower = expected.toLowerCase()
    if (!isDateShaped) {
      return (actual) => typeof actual === 'string' && actual.toLowerCase() === expectedLower
    }
    return (actual) => {
      const days = compareCalendarDays(actual, expected)
      if (days !== null) return days === 0
      if (typeof actual === 'string') return actual.toLowerCase() === expectedLower
      return actual === expected
    }
  }

  if (typeof expected === 'number') {
    return (actual) => {
      if (typeof actual === 'number') return actual === expected
      if (typeof actual === 'string' && DATE_ONLY_REGEX.test(actual)) {
        const days = compareCalendarDays(actual, expected)
        if (days !== null) return days === 0
      }
      return false
    }
  }

  return (actual) => isEqual(actual, expected)
}

function compileCondition(condition: ParsedCondition): CompiledFilter {
  const { property, operator, value: expected } = condition
  const getValue = getPropertyGetter(property)

  switch (operator) {
    case '==': {
      const match = compileEqualMatcher(expected)
      return (note) => match(getValue(note))
    }
    case '!=': {
      const match = compileEqualMatcher(expected)
      return (note) => !match(getValue(note))
    }
    case '>':
    case '>=':
    case '<':
    case '<=': {
      const numExpected = toNumber(expected)
      const cmp = (actual: unknown): number => {
        if (numExpected !== null) {
          const numActual = typeof actual === 'number' ? actual : toNumber(actual)
          if (numActual !== null) return numActual - numExpected
        }
        return compareDates(actual, expected)
      }
      if (operator === '>') return (note) => cmp(getValue(note)) > 0
      if (operator === '>=') return (note) => cmp(getValue(note)) >= 0
      if (operator === '<') return (note) => cmp(getValue(note)) < 0
      return (note) => cmp(getValue(note)) <= 0
    }
    case 'before':
      return (note) => compareDates(getValue(note), expected) < 0
    case 'after':
      return (note) => compareDates(getValue(note), expected) > 0
    case 'contains':
    case 'notContains': {
      const expectedStr = stringifyUnknown(expected).toLowerCase()
      const hasExpected = expected != null
      const match = (actual: unknown): boolean => {
        if (Array.isArray(actual)) {
          for (let i = 0; i < actual.length; i++) {
            if (stringifyUnknown(actual[i]).toLowerCase() === expectedStr) return true
          }
          return false
        }
        if (typeof actual === 'string' && hasExpected) {
          return actual.toLowerCase().includes(expectedStr)
        }
        return false
      }
      return operator === 'contains'
        ? (note) => match(getValue(note))
        : (note) => !match(getValue(note))
    }
    case 'startsWith': {
      if (expected == null) return () => false
      const expectedStr = stringifyUnknown(expected).toLowerCase()
      return (note) => {
        const actual = getValue(note)
        return typeof actual === 'string' && actual.toLowerCase().startsWith(expectedStr)
      }
    }
    case 'endsWith': {
      if (expected == null) return () => false
      const expectedStr = stringifyUnknown(expected).toLowerCase()
      return (note) => {
        const actual = getValue(note)
        return typeof actual === 'string' && actual.toLowerCase().endsWith(expectedStr)
      }
    }
    case 'isEmpty':
      return (note) => isEmpty(getValue(note))
    case 'isNotEmpty':
      return (note) => !isEmpty(getValue(note))
    case 'isChecked':
      return (note) => getValue(note) === true
    case 'isUnchecked':
      return (note) => {
        const actual = getValue(note)
        return actual === false || actual === null || actual === undefined
      }
    default:
      log.warn('Unknown operator:', operator)
      return () => true
  }
}

function getCompiledStringFilter(expr: string): CompiledFilter {
  const cached = compiledStringFilterCache.get(expr)
  if (cached) return cached

  const parsed = parseExpressionCached(expr)
  if (!parsed) {
    log.warn('Failed to parse expression:', expr)
    return () => true
  }

  const compiled = compileCondition(parsed)
  if (compiledStringFilterCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = compiledStringFilterCache.keys().next().value
    if (oldestKey !== undefined) {
      compiledStringFilterCache.delete(oldestKey)
    }
  }
  compiledStringFilterCache.set(expr, compiled)
  return compiled
}

/**
 * Compile a filter expression once into a reusable note predicate.
 * Avoids re-parsing expression strings and re-lowering expected values on every note.
 */
export function compileFilter(filter: FilterExpression | undefined | null): CompiledFilter {
  if (!filter) {
    return () => true
  }

  if (typeof filter === 'string') {
    return getCompiledStringFilter(filter)
  }

  if ('and' in filter) {
    const subFilters = filter.and.map((sub) => compileFilter(sub))
    if (subFilters.length === 0) return () => true
    if (subFilters.length === 1) return subFilters[0]
    return (note) => {
      for (let i = 0; i < subFilters.length; i++) {
        if (!subFilters[i](note)) return false
      }
      return true
    }
  }

  if ('or' in filter) {
    const subFilters = filter.or.map((sub) => compileFilter(sub))
    if (subFilters.length === 0) return () => false
    if (subFilters.length === 1) return subFilters[0]
    return (note) => {
      for (let i = 0; i < subFilters.length; i++) {
        if (subFilters[i](note)) return true
      }
      return false
    }
  }

  if ('not' in filter) {
    const subFilter = compileFilter(filter.not)
    return (note) => !subFilter(note)
  }

  log.warn('Unknown filter type:', filter)
  return () => true
}

/**
 * Evaluate a filter expression against a note.
 *
 * @param note - The note with properties to evaluate
 * @param filter - The filter expression (string, AND, OR, or NOT)
 * @returns True if the note matches the filter
 */
export function evaluateFilter(note: NoteWithProperties, filter: FilterExpression): boolean {
  // Handle null/undefined filter (matches all)
  if (!filter) {
    return true
  }

  // Simple string expression (uses bounded compiled predicate cache)
  if (typeof filter === 'string') {
    return getCompiledStringFilter(filter)(note)
  }

  // AND group
  if ('and' in filter) {
    const list = filter.and
    for (let i = 0; i < list.length; i++) {
      if (!evaluateFilter(note, list[i])) return false
    }
    return true
  }

  // OR group
  if ('or' in filter) {
    const list = filter.or
    for (let i = 0; i < list.length; i++) {
      if (evaluateFilter(note, list[i])) return true
    }
    return false
  }

  // NOT
  if ('not' in filter) {
    return !evaluateFilter(note, filter.not)
  }

  // Unknown filter type
  log.warn('Unknown filter type:', filter)
  return true
}

// ============================================================================
// Comparison Helpers
// ============================================================================

/**
 * Check equality, handling strings case-insensitively.
 */
function isEqual(actual: unknown, expected: unknown): boolean {
  if (expected === '') return isEmpty(actual)
  const days = compareCalendarDays(actual, expected)
  if (days !== null) return days === 0
  if (typeof actual === 'string' && typeof expected === 'string') {
    return actual.toLowerCase() === expected.toLowerCase()
  }
  return actual === expected
}

/**
 * Check if a value is empty (null, undefined, empty string, empty array).
 */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  return false
}

/**
 * Convert value to number, returning null if not possible.
 */
function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const num = Number(value)
    return isNaN(num) ? null : num
  }
  return null
}

// ============================================================================
// Filter Utilities
// ============================================================================

/**
 * Count the total number of conditions in a filter expression.
 * Used for displaying the badge count.
 */
export function countFilterConditions(filter: FilterExpression | undefined): number {
  if (!filter) return 0

  if (typeof filter === 'string') {
    return 1
  }

  if ('and' in filter) {
    return filter.and.reduce((sum, sub) => sum + countFilterConditions(sub), 0)
  }

  if ('or' in filter) {
    return filter.or.reduce((sum, sub) => sum + countFilterConditions(sub), 0)
  }

  if ('not' in filter) {
    return countFilterConditions(filter.not)
  }

  return 0
}

/**
 * Check if a filter expression is empty (no conditions).
 */
export function isFilterEmpty(filter: FilterExpression | undefined): boolean {
  return countFilterConditions(filter) === 0
}

/**
 * Create a simple filter expression from a condition.
 */
export function createSimpleFilter(property: string, operator: string, value: unknown): string {
  return serializeCondition({ property, operator, value })
}

/**
 * Combine multiple filters with AND logic.
 */
export function combineFiltersAnd(filters: FilterExpression[]): FilterExpression | undefined {
  const nonEmpty = filters.filter((f) => !isFilterEmpty(f))
  if (nonEmpty.length === 0) return undefined
  if (nonEmpty.length === 1) return nonEmpty[0]
  return { and: nonEmpty }
}

/**
 * Combine multiple filters with OR logic.
 */
export function combineFiltersOr(filters: FilterExpression[]): FilterExpression | undefined {
  const nonEmpty = filters.filter((f) => !isFilterEmpty(f))
  if (nonEmpty.length === 0) return undefined
  if (nonEmpty.length === 1) return nonEmpty[0]
  return { or: nonEmpty }
}

export default {
  compileFilter,
  evaluateFilter,
  parseExpression,
  serializeCondition,
  getOperatorsForType,
  getDefaultOperator,
  countFilterConditions,
  isFilterEmpty,
  createSimpleFilter,
  combineFiltersAnd,
  combineFiltersOr
}
