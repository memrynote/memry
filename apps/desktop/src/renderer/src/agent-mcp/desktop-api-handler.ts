import { useEffect } from 'react'
import { getI18n } from 'react-i18next'
import {
  AgentMcpDesktopApiChannel,
  AgentMcpDesktopApiRequestSchema,
  type AgentMcpDesktopApiResponse
} from '@memry/contracts/agent-mcp-channels'

import type { Value } from '../../../generated/bindings'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage, getVaultLockRefusal } from '@/lib/ipc-error'
import { calendarService } from '@/services/calendar-service'
import { settingsService } from '@/services/settings-service'
import { onAgentMcpRequest } from './agent-requests'
import { desktopApiOperation } from './desktop-api-registry'

const log = createLogger('AgentMcpDesktopApi')
const isoDateOnlyPattern = /^\d{4}-\d{2}-\d{2}$/

type JsonRecord = Record<string, unknown>

async function normalizeDesktopApiArgs(operation: string, args: unknown[]): Promise<unknown[]> {
  switch (operation) {
    case 'calendar.listEvents':
      return [normalizeCalendarListEventsInput(args)]
    case 'calendar.getRange':
      return [await normalizeCalendarRangeInput(args)]
    default:
      return args
  }
}

// No provider's external events reach the agent until the user explicitly
// consented for that provider (#1394). Google's Workspace Limited Use gate is
// one instance of the rule; an ICS feed or a CalDAV calendar gets its own
// answer instead of inheriting Google's. Anything other than a stored `true` —
// not asked yet, opted out, or a settings read that failed — keeps that
// provider's events out.
async function agentConsentedCalendarProviders(): Promise<string[]> {
  try {
    const { providers } = await calendarService.listProviders()
    const consented: string[] = []
    for (const { id } of providers) {
      const settings = await settingsService.getCalendarProviderSettings({ provider: id })
      if (settings?.agentReadEventsConsent === true) consented.push(id)
    }
    return consented
  } catch (error) {
    log.warn('Calendar consent lookup failed; keeping agent reads native-only', error)
    return []
  }
}

function normalizeCalendarListEventsInput(args: unknown[]): JsonRecord {
  return objectArg(args[0]) ?? {}
}

async function normalizeCalendarRangeInput(args: unknown[]): Promise<JsonRecord> {
  const input =
    typeof args[0] === 'string' && typeof args[1] === 'string'
      ? { start: args[0], end: args[1] }
      : (objectArg(args[0]) ?? {})
  const start = stringValue(input.startAt, input.start)
  const end = stringValue(input.endAt, input.end)
  const externalProviders = await agentConsentedCalendarProviders()
  return {
    startAt: start ? normalizeCalendarRangeBound(start, 'start') : start,
    endAt: end ? normalizeCalendarRangeBound(end, 'end') : end,
    // Resolved from stored consent, never from the caller: an agent that asks
    // for external events cannot talk its way past the user's answer.
    includeExternal: externalProviders.length > 0,
    externalProviders
  }
}

function objectArg(value: unknown): JsonRecord | null {
  if (typeof value === 'string') {
    try {
      return objectArg(JSON.parse(value))
    } catch {
      return null
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowed above to a non-null, non-array object
  return value as JsonRecord
}

function stringValue(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value
  }
  return undefined
}

function normalizeCalendarRangeBound(value: string, side: 'start' | 'end'): string {
  if (!isoDateOnlyPattern.test(value)) return value
  return localDayIso(side === 'end' ? addLocalDays(value, 1) : value)
}

function localDayIso(value: string): string {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day, 0, 0, 0, 0).toISOString()
}

function addLocalDays(value: string, amount: number): string {
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day, 0, 0, 0, 0)
  date.setDate(date.getDate() + amount)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** One `agent_mcp:desktop_api` request: Electron's responder body, resolved through the registry. */
export async function answerDesktopApiRequest(
  payload: unknown
): Promise<AgentMcpDesktopApiResponse> {
  const parsed = AgentMcpDesktopApiRequestSchema.safeParse(payload)
  if (!parsed.success) {
    return { ok: false, error: { code: 'VALIDATION', message: 'Invalid desktop API request.' } }
  }

  const { operation } = parsed.data
  try {
    const fn = desktopApiOperation(operation)
    // Electron's text for a domain method that is not a function (`desktop-api-handler.ts:28`).
    if (!fn) throw new Error(`Desktop API operation is not callable: ${operation}`)
    const args = await normalizeDesktopApiArgs(operation, parsed.data.args)
    const data = await fn(...args)
    if (operation === 'calendar.getRange') {
      // Provider consent covers event details, not the vault's private annotations.
      const range = objectArg(data)
      if (!Array.isArray(range?.items)) throw new Error('Invalid calendar range')
      const items = range.items.map((item: unknown) => {
        const { tags: _tags, projectIds: _projects, ...visible } = objectArg(item) ?? {}
        return visible
      })
      return { ok: true, data: { ...range, items } }
    }
    return { ok: true, data }
  } catch (error) {
    const message =
      getVaultLockRefusal(error) ??
      extractErrorMessage(error, getI18n().getFixedT(null, 'errors')('generic.operationFailed'))
    log.error('Desktop API operation failed', error)
    return { ok: false, error: { code: 'DESKTOP_API_ERROR', message } }
  }
}

/** `vault_desktop_read` and `vault_desktop_write`: runs the operation main asks this window for. */
export function useAgentMcpDesktopApiResponder({
  enabled = true
}: { enabled?: boolean } = {}): void {
  useEffect(() => {
    if (!enabled) return undefined
    return onAgentMcpRequest(AgentMcpDesktopApiChannel, async (payload) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the response is plain JSON data the IPC carries as a Value
      return (await answerDesktopApiRequest(payload)) as Value
    })
  }, [enabled])
}
