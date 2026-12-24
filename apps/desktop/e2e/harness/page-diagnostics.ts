import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Page } from './pw-compat/page'

/** Uploaded by CI with the junit files (`e2e-results-*`). */
export const DIAGNOSTICS_DIR = fileURLToPath(
  new URL('../../test-results/e2e/diagnostics', import.meta.url)
)

/**
 * What the renderer holds for a note a spec waited on in vain: the note page's last render gates,
 * its TanStack queries, a fresh read of `notes_get` and `notes_get_file`, the tabs and a
 * screenshot. Ids, states and lengths only, never note content. Never throws: a failing spec's
 * own error stays the one reported.
 */
export async function noteDiagnostics(page: Page, noteId: string, label: string): Promise<string> {
  const shot = join(DIAGNOSTICS_DIR, `${label}-${noteId}-${Date.now()}.png`)
  const screenshot = await page.screenshot({ path: shot }).then(
    () => shot,
    (error: unknown) => `screenshot failed: ${String(error)}`
  )
  const state = await page
    .evaluate(async (id) => {
      type Cached = {
        queryKey: unknown[]
        state: {
          status: string
          fetchStatus: string
          data: unknown
          error: { message?: string } | null
          dataUpdatedAt: number
          dataUpdateCount: number
        }
        getObserversCount(): number
      }
      const w = window as unknown as {
        __memryE2eNotePage?: Record<string, unknown>
        __memryE2eNoteEvents?: { kind: string; id: string; at: number; detail?: string }[]
        __memryE2eVaultClients?: Map<string, { getQueryCache(): { findAll(): Cached[] } }>
        __memryE2eFenceResets?: Record<string, unknown>[]
        __memryE2eNoteQueryActions?: { id: string; action: string; data: string; at: number }[]
      }
      const now = Date.now()
      const queries = [...(w.__memryE2eVaultClients ?? new Map()).entries()].flatMap(
        ([vault, client]) =>
          client
            .getQueryCache()
            .findAll()
            .filter((query) => JSON.stringify(query.queryKey).includes(id))
            .map((query) => ({
              vault,
              key: JSON.stringify(query.queryKey),
              status: query.state.status,
              fetchStatus: query.state.fetchStatus,
              data: query.state.data === null ? 'null' : typeof query.state.data,
              error: query.state.error?.message ?? null,
              updatedAgoMs: query.state.dataUpdatedAt ? now - query.state.dataUpdatedAt : null,
              updates: query.state.dataUpdateCount,
              observers: query.getObserversCount()
            }))
      )
      const fenceResets = (w.__memryE2eFenceResets ?? []).slice(-20)
      const timed = (command: string): Promise<string> =>
        Promise.race([
          window.__TAURI_INTERNALS__.invoke(command, { id }).then(
            (value) => (value === null ? 'null' : 'value'),
            (error: unknown) =>
              `error ${String((error as { message?: unknown })?.message ?? error)}`
          ),
          new Promise<string>((resolve) => setTimeout(() => resolve('no answer in 10 s'), 10_000))
        ])
      const [get, getFile] = await Promise.all([timed('notes_get'), timed('notes_get_file')])
      return {
        fresh: { notes_get: get, notes_get_file: getFile },
        queries,
        notePage: w.__memryE2eNotePage ?? null,
        fenceResets,
        noteQueryActions: (w.__memryE2eNoteQueryActions ?? [])
          .filter((entry) => entry.id === id)
          .map((entry) => `${entry.action}:${entry.data}:${now - entry.at}`),
        noteEvents: (w.__memryE2eNoteEvents ?? [])
          .filter((event) => event.id === id)
          .map((event) => ({ ...event, agoMs: now - event.at })),
        noteEventsHeard: (w.__memryE2eNoteEvents ?? []).map(
          (event) => `${event.kind}:${event.id.slice(0, 6)}:${event.detail ?? ''}:${now - event.at}`
        ),
        tabs: [...document.querySelectorAll('[role="tab"][data-group-id]')].map(
          (tab) => `${tab.getAttribute('aria-selected')}:${tab.textContent?.length ?? 0}`
        ),
        titleInputs: document.querySelectorAll('textarea[aria-label="Note title"]').length,
        editors: document.querySelectorAll('[contenteditable="true"]').length
      }
    }, noteId)
    .then(
      (value) => JSON.stringify(value),
      (error: unknown) => `renderer state failed: ${String(error)}`
    )
  return `note diagnostics (${label}, ${noteId}): screenshot ${screenshot}\n${state}`
}
