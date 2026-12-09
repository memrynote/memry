import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AgentMcpDesktopOperations,
  type AgentMcpDesktopOperation
} from '@memry/contracts/agent-mcp-channels'

import {
  DESKTOP_API_SERVICES,
  PENDING_DESKTOP_OPERATIONS,
  desktopApiOperation,
  serviceFunction,
  type PendingDesktopOperation
} from './desktop-api-registry'

/**
 * The operations lane OWNER-28-DESKTOP-API-OPS (#3545, running beside this one) gives a Rust
 * command and a service function. Until it merges they have neither; they are not pending,
 * since Step 28 owns them. Delete this list when that lane's PR is on the branch.
 */
const OPS_LANE_OPERATIONS = new Set<AgentMcpDesktopOperation>([
  'notes.getPositions',
  'notes.deleteAttachment',
  'journal.getAllTags',
  'search.getAllTags',
  'search.rebuildIndex',
  'settings.get',
  'settings.set',
  'settings.getAIModelStatus',
  'inbox.linkToNote'
])

/** The step that ports each operation still pending; anything else is Step 28's to implement. */
function laterStep(operation: AgentMcpDesktopOperation): number | null {
  const [domain] = operation.split('.')
  if (domain === 'calendar') return 29
  if (domain === 'homePages' || domain === 'canvas') return 30
  if (operation === 'notes.importFiles' || operation === 'tasks.importFilesToProject') return 32
  if (operation === 'notes.exportPdf' || operation === 'notes.exportHtml') return 34
  return null
}

const PENDING_FILE = resolve(
  import.meta.dirname,
  '../../../../src-tauri/agent-mcp/desktop-api-pending.json'
)

describe('desktop API registry', () => {
  let windowApi: unknown

  // Each domain of `window.api` is empty, so a service that forwards an unported method to the
  // not-ported shim answers `undefined` for it: an operation counts only when its service has a
  // function of its own.
  beforeEach(() => {
    windowApi = window.api
    ;(window as { api: unknown }).api = Object.fromEntries(
      Object.keys(DESKTOP_API_SERVICES).map((domain) => [domain, {}])
    )
  })

  afterEach(() => {
    ;(window as { api: unknown }).api = windowApi
  })

  const unimplemented = () =>
    AgentMcpDesktopOperations.filter((operation) => serviceFunction(operation) === null)

  it.runIf(Boolean(process.env.MEMRY_WRITE_DESKTOP_API_PENDING))(
    'writes desktop-api-pending.json when the generator asks',
    () => {
      const entries: PendingDesktopOperation[] = unimplemented()
        .filter((operation) => !OPS_LANE_OPERATIONS.has(operation))
        .map((operation) => {
          const step = laterStep(operation)
          if (step === null) throw new Error(`${operation} is Step 28's; implement it`)
          return { operation, step }
        })
      const text = `${JSON.stringify(entries, null, 2)}\n`
      writeFileSync(PENDING_FILE, text)
      expect(readFileSync(PENDING_FILE, 'utf8')).toBe(text)
    }
  )

  it('implements every operation, or lists it as pending', () => {
    const pending = new Set<string>(PENDING_DESKTOP_OPERATIONS.map((entry) => entry.operation))
    const missing = unimplemented().filter(
      (operation) => !pending.has(operation) && !OPS_LANE_OPERATIONS.has(operation)
    )
    expect(missing).toEqual([])
  })

  it('lists as pending only unimplemented operations of Steps 29 to 34, once each', () => {
    const unported = new Set<string>(unimplemented())
    const seen = new Set<string>()
    for (const { operation, step } of PENDING_DESKTOP_OPERATIONS) {
      expect(unported.has(operation), `${operation} is implemented; remove it`).toBe(true)
      expect(step, operation).toBe(laterStep(operation))
      expect(step).toBeGreaterThanOrEqual(29)
      expect(step).toBeLessThanOrEqual(34)
      expect(seen.has(operation), `${operation} is listed twice`).toBe(false)
      seen.add(operation)
    }
  })

  it('keeps the operations lane list to operations that still have no function', () => {
    const unported = new Set<string>(unimplemented())
    for (const operation of OPS_LANE_OPERATIONS) {
      expect(unported.has(operation), `${operation} is implemented; drop the list`).toBe(true)
    }
  })

  it('resolves an operation to its service function, and one without a function to null', () => {
    expect(desktopApiOperation('templates.list')).toBeTypeOf('function')
    expect(desktopApiOperation('inbox.linkToNote')).toBeNull()
  })
})
