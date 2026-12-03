/**
 * Loads the two lists the canvas tree is built from and keeps them live.
 *
 * Canvases and folders are separate rows in separate tables, so they are
 * fetched together and replaced together: a folder row landing a tick after
 * its canvases would flash every one of them at the root before snapping back.
 *
 * @module components/sidebar/canvas-tree/use-canvas-tree
 */

import * as React from 'react'
import {
  canvasService,
  onCanvasCreated,
  onCanvasUpdated,
  onCanvasDeleted,
  type CanvasSummary
} from '@/services/canvas-service'
import {
  canvasFolderService,
  onCanvasFolderCreated,
  onCanvasFolderUpdated,
  onCanvasFolderDeleted,
  type CanvasFolder
} from '@/services/canvas-folder-service'
import { onSyncedRecords } from '@/services/sync-service'
import { createLogger } from '@/lib/logger'

const log = createLogger('SpatialCanvas')

/** How long a burst of tree events is coalesced — see `scheduleRefresh`. */
const TREE_REFRESH_COALESCE_MS = 50

/** The event shape the folder-updated subscription hands back, as far as this needs it. */
interface FolderUpdatedEvent {
  folder?: { path?: string }
  previousPath?: string
}

/**
 * The path change a folder-updated event describes, or `null` when the update
 * left the path alone (an icon change) or the event carried nothing.
 *
 * Typed permissively on purpose: this reads a payload that crosses IPC, and a
 * listener that threw here would take the refresh down with it.
 */
function folderPathChangeOf(
  event: FolderUpdatedEvent | undefined
): { from: string; to: string } | null {
  const from = event?.previousPath
  const to = event?.folder?.path
  if (!from || !to || from === to) return null
  return { from, to }
}

const folderDepth = (path: string): number => path.split('/').filter(Boolean).length

/**
 * The path changes between two reads of the folder rows, matched by id, deepest
 * old path first. A pulled folder rename or move names only the id, so this is
 * the only place its old path is known. Deepest first because each change
 * re-keys the old path's descendants too: a parent going first would carry a
 * child that moved elsewhere in the same pull along with it.
 */
function folderPathChanges(
  previous: ReadonlyMap<string, string>,
  folders: readonly CanvasFolder[]
): Array<{ from: string; to: string }> {
  const changes: Array<{ from: string; to: string }> = []
  for (const folder of folders) {
    const from = previous.get(folder.id)
    if (from !== undefined && from !== folder.path) changes.push({ from, to: folder.path })
  }
  return changes.toSorted((a, b) => folderDepth(b.from) - folderDepth(a.from))
}

export interface CanvasTreeOptions {
  /**
   * A folder row changed path — renamed, or moved to another parent. Anything
   * keyed by folder path (expansion state) has to be re-keyed, or the folder the
   * user was working in collapses under them.
   */
  onFolderPathChanged?: (from: string, to: string) => void
}

export interface CanvasTreeData {
  /** The canvases the tree shows — every canvas not owned by a note. */
  canvases: CanvasSummary[]
  /**
   * Note-owned canvases (`/whiteboard` boards). Not rows — they live in their
   * note — but still files under a folder path, so a folder delete takes them
   * too and its confirmation has to count them.
   */
  ownedCanvases: CanvasSummary[]
  folders: CanvasFolder[]
  isLoading: boolean
  hasError: boolean
  refresh: () => Promise<void>
}

export function useCanvasTree({ onFolderPathChanged }: CanvasTreeOptions = {}): CanvasTreeData {
  const [canvases, setCanvases] = React.useState<CanvasSummary[]>([])
  const [ownedCanvases, setOwnedCanvases] = React.useState<CanvasSummary[]>([])
  const [folders, setFolders] = React.useState<CanvasFolder[]>([])
  const [isLoading, setIsLoading] = React.useState(true)
  const [hasError, setHasError] = React.useState(false)

  // Held in a ref so a caller passing an inline closure cannot make the
  // subscriptions tear down and re-attach on every render.
  const pathChangedRef = React.useRef(onFolderPathChanged)
  React.useEffect(() => {
    pathChangedRef.current = onFolderPathChanged
  }, [onFolderPathChanged])

  /** Each folder row's path as of the last read, by id. */
  const folderPaths = React.useRef<ReadonlyMap<string, string>>(new Map())

  const refresh = React.useCallback(async () => {
    try {
      const [canvasResult, folderResult] = await Promise.all([
        canvasService.list(),
        canvasFolderService.list()
      ])
      // A note-owned canvas lives in its note, not in the tree. Split here, at
      // the source, so every visible tree number — the section count, folder
      // badges, the filter threshold — is about rows the user can see.
      const visible: CanvasSummary[] = []
      const owned: CanvasSummary[] = []
      for (const canvas of canvasResult.canvases) {
        if (canvas.ownerNoteId) owned.push(canvas)
        else visible.push(canvas)
      }
      setCanvases(visible)
      setOwnedCanvases(owned)
      for (const { from, to } of folderPathChanges(folderPaths.current, folderResult.folders)) {
        pathChangedRef.current?.(from, to)
      }
      folderPaths.current = new Map(folderResult.folders.map((folder) => [folder.id, folder.path]))
      setFolders(folderResult.folders)
      setHasError(false)
    } catch (err) {
      log.error('Failed to load the canvas tree', err)
      setHasError(true)
    } finally {
      setIsLoading(false)
    }
  }, [])

  React.useEffect(() => {
    // The first read finds no earlier path to compare, so it never reaches
    // `onFolderPathChanged`; the ref rule traces the call through `refresh`.
    // oxlint-disable-next-line react/set-state-in-effect, react-you-might-not-need-an-effect/no-pass-ref-to-parent -- IPC read on mount; refresh sets state after the await
    void refresh()
  }, [refresh])

  /**
   * Coalesces a burst of tree events into two re-reads at most.
   *
   * Deleting a folder emits one `canvas:deleted` per canvas it took with it
   * (`ipc/canvas-folder-handlers`) on top of the folder event, so a folder of
   * fifty canvases would go from the single refresh it used to cost to
   * fifty-one — each of them a pair of IPC list calls, for a tree whose final
   * shape is the same either way.
   *
   * LEADING edge, deliberately, after a trailing-only version turned
   * `canvas-management.e2e` red: a refresh landing while a row is being renamed
   * closes the inline field, and merely deferring the refresh by this many ms
   * moved it out of the quiet gap after the event and into the window where the
   * user is typing. Refreshing on the first event of a burst keeps the timing
   * every existing interaction was built against; only the events that arrive
   * behind it are merged into one trailing catch-up.
   *
   * So this never schedules a refresh an event would not already have caused,
   * and never delays the first one.
   */
  const refreshWindow = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshQueued = React.useRef(false)
  const scheduleRefresh = React.useCallback(() => {
    if (refreshWindow.current) {
      refreshQueued.current = true
      return
    }
    void refresh()
    refreshWindow.current = setTimeout(() => {
      refreshWindow.current = null
      if (!refreshQueued.current) return
      refreshQueued.current = false
      void refresh()
    }, TREE_REFRESH_COALESCE_MS)
  }, [refresh])

  // All six events, because either half of the tree can change on its own: a
  // folder can be created, renamed or deleted with no canvas touched, and a
  // canvas can move between folders with no folder row touched. The folder
  // events come only from local commands, so a folder another device created,
  // renamed, moved or deleted arrives as a pulled `canvas_folder` record, which
  // carries an id and no path: it refreshes the tree, and `refresh` reports the
  // path change it finds by id.
  React.useEffect(() => {
    const unsubscribes = [
      onCanvasCreated(scheduleRefresh),
      onCanvasUpdated(scheduleRefresh),
      onCanvasDeleted(scheduleRefresh),
      onCanvasFolderCreated(scheduleRefresh),
      onCanvasFolderUpdated((event) => {
        // The path change is reported as it arrives, not on the coalesced edge:
        // callers re-key state on it, and a rename must not sit behind a burst.
        const change = folderPathChangeOf(event)
        if (change) pathChangedRef.current?.(change.from, change.to)
        scheduleRefresh()
      }),
      onCanvasFolderDeleted(scheduleRefresh),
      onSyncedRecords(['canvas_folder'], scheduleRefresh)
    ]
    return () => {
      unsubscribes.forEach((unsubscribe) => unsubscribe())
      if (refreshWindow.current) clearTimeout(refreshWindow.current)
    }
  }, [scheduleRefresh])

  return { canvases, ownedCanvases, folders, isLoading, hasError, refresh }
}
