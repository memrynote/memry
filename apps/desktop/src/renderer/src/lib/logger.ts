// Every record prints to the webview console and, inside the app, goes to Rust (`log_write`),
// which redacts it into main.log and the report buffer. Electron's renderer transport did both.
/* oxlint-disable no-console */

import { isStackFrameLine } from '@memry/contracts/telemetry-api'
import { commands, type Value } from '../../../generated/bindings'

export interface Logger {
  error: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  info: (...args: unknown[]) => void
  verbose: (...args: unknown[]) => void
  debug: (...args: unknown[]) => void
  log: (...args: unknown[]) => void
}

type Level = 'error' | 'warn' | 'info' | 'verbose' | 'debug'

const MAX_FIELDS = 32
const MAX_FIELD_KEY_LEN = 64
const MAX_STACK_LEN = 500

interface ParsedLogArgs {
  message: string
  fields: Record<string, Value> | null
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function extractErrorStackFrames(stack: string | undefined): string | null {
  if (!stack) return null
  const frames = stack.split('\n').filter(isStackFrameLine).join('\n')
  if (!frames) return null
  return frames.slice(0, MAX_STACK_LEN)
}

function toFieldValue(value: unknown): Value | null {
  if (value === null || value === undefined || typeof value === 'function') return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value)
  return safeJson(value)
}

const FORBIDDEN_FIELD_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function parseLogArgs(args: unknown[]): ParsedLogArgs {
  const messageParts: string[] = []
  const fields: Record<string, Value> = {}
  let fieldCount = 0

  const setField = (rawKey: string, rawValue: unknown): void => {
    if (fieldCount >= MAX_FIELDS) return
    const key = rawKey.slice(0, MAX_FIELD_KEY_LEN)
    if (!key || FORBIDDEN_FIELD_KEYS.has(key)) return
    const value = toFieldValue(rawValue)
    if (value === null) return
    if (!Object.hasOwn(fields, key)) fieldCount += 1
    fields[key] = value
  }

  for (const arg of args) {
    if (arg instanceof Error) {
      if (messageParts.length === 0) {
        const fallback = arg.message || arg.name
        if (fallback) messageParts.push(fallback)
      }
      if (arg.name) setField('errorName', arg.name)
      if (arg.message && !Object.hasOwn(fields, 'errorMessage'))
        setField('errorMessage', arg.message)
      if (!Object.hasOwn(fields, 'errorStack')) {
        const stack = extractErrorStackFrames(arg.stack)
        if (stack) setField('errorStack', stack)
      }
      continue
    }

    if (
      arg !== null &&
      typeof arg === 'object' &&
      !Array.isArray(arg) &&
      !(arg instanceof Date) &&
      !(arg instanceof RegExp)
    ) {
      let entries: Array<[string, unknown]>
      try {
        entries = Object.entries(arg)
      } catch {
        messageParts.push(safeJson(arg))
        continue
      }
      for (const [key, value] of entries) {
        if (fieldCount >= MAX_FIELDS) break
        setField(key, value)
      }
      continue
    }

    if (typeof arg === 'string') {
      messageParts.push(arg)
    } else if (arg !== undefined) {
      messageParts.push(
        typeof arg === 'number' || typeof arg === 'boolean' || typeof arg === 'bigint'
          ? String(arg)
          : safeJson(arg)
      )
    }
  }

  return {
    message: messageParts.join(' '),
    fields: fieldCount > 0 ? fields : null
  }
}

/** Only a window with the Tauri bridge can forward; a unit test or a bare page cannot. */
function forward(level: Level, scope: string, args: unknown[]): void {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return
  const { message, fields } = parseLogArgs(args)
  void commands.logWrite(level, scope, message, fields).catch(() => undefined)
}

// The console is read at call time, so a test that spies on it sees every call.
function createConsoleLogger(scope?: string): Logger {
  const prefix = scope ? [`[${scope}]`] : []
  return {
    error: (...args) => {
      console.error(...prefix, ...args)
      forward('error', scope ?? 'renderer', args)
    },
    warn: (...args) => {
      console.warn(...prefix, ...args)
      forward('warn', scope ?? 'renderer', args)
    },
    info: (...args) => {
      console.info(...prefix, ...args)
      forward('info', scope ?? 'renderer', args)
    },
    verbose: (...args) => {
      console.debug(...prefix, ...args)
      forward('verbose', scope ?? 'renderer', args)
    },
    debug: (...args) => {
      console.debug(...prefix, ...args)
      forward('debug', scope ?? 'renderer', args)
    },
    log: (...args) => console.log(...prefix, ...args)
  }
}

const log = createConsoleLogger()

function createLogger(scope: string): Logger {
  return createConsoleLogger(scope)
}

export { log, createLogger }
