import type { AgentMcpDesktopOperation } from '@memry/contracts/agent-mcp-channels'

import { bookmarksService } from '@/services/bookmarks-service'
import { calendarService } from '@/services/calendar-service'
import { canvasService } from '@/services/canvas-service'
import { folderViewService } from '@/services/folder-view-service'
import { graphService } from '@/services/graph-service'
import { homePagesService } from '@/services/home-pages-service'
import { inboxService } from '@/services/inbox-service'
import { journalService } from '@/services/journal-service'
import { notesService } from '@/services/notes-service'
import { propertiesService } from '@/services/properties-service'
import { reminderService } from '@/services/reminder-service'
import { savedFiltersService } from '@/services/saved-filters-service'
import { searchService } from '@/services/search-service'
import { settingsService } from '@/services/settings-service'
import { tagsService } from '@/services/tags-service'
import { tasksService } from '@/services/tasks-service'
import { templatesService } from '@/services/templates-service'
import { vaultService } from '@/services/vault-service'
import pending from '../../../../src-tauri/agent-mcp/desktop-api-pending.json'

export type DesktopApiDomain = AgentMcpDesktopOperation extends `${infer Domain}.${string}`
  ? Domain
  : never

/**
 * The service each desktop API domain runs on. Electron's `desktop-api-handler.ts` walks
 * `window.api.<domain>.<method>`; here `<method>` is the service function of the same name,
 * which calls the generated bindings.
 */
export const DESKTOP_API_SERVICES: Record<DesktopApiDomain, object> = {
  bookmarks: bookmarksService,
  calendar: calendarService,
  canvas: canvasService,
  folderView: folderViewService,
  graph: graphService,
  homePages: homePagesService,
  inbox: inboxService,
  journal: journalService,
  notes: notesService,
  properties: propertiesService,
  reminders: reminderService,
  savedFilters: savedFiltersService,
  search: searchService,
  settings: settingsService,
  tags: tagsService,
  tasks: tasksService,
  templates: templatesService,
  vault: vaultService
}

/**
 * An operation whose Rust command lands in a later step (29 to 34), from
 * `src-tauri/agent-mcp/desktop-api-pending.json` (`scripts/generate-desktop-api-pending.ts`).
 * Step 43 requires the file to be empty and deletes it.
 */
export interface PendingDesktopOperation {
  operation: AgentMcpDesktopOperation
  step: number
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the JSON file's shape; desktop-api-registry.test.ts checks every entry
export const PENDING_DESKTOP_OPERATIONS = pending as PendingDesktopOperation[]

const pendingOperations = new Set<string>(PENDING_DESKTOP_OPERATIONS.map((p) => p.operation))

export type DesktopApiFunction = (...args: unknown[]) => unknown

/** The service function of `operation`, whether or not the operation is pending. */
export function serviceFunction(operation: AgentMcpDesktopOperation): DesktopApiFunction | null {
  const [domain, method] = operation.split('.')
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the domain half of an operation name is a DesktopApiDomain by its type
  const service = DESKTOP_API_SERVICES[domain as DesktopApiDomain]
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a service is an object of functions; the method is looked up by name by design
  const fn = (service as Record<string, unknown>)[method]
  // Called unbound, as Electron calls `window.api.<domain>.<method>`; a service function never
  // reads `this`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- typeof proves it callable; its signature is the operation's by design
  return typeof fn === 'function' ? (fn as DesktopApiFunction) : null
}

/** The function that runs `operation`, or null while it is pending or has none. */
export function desktopApiOperation(
  operation: AgentMcpDesktopOperation
): DesktopApiFunction | null {
  return pendingOperations.has(operation) ? null : serviceFunction(operation)
}
