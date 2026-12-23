import { useEffect, useSyncExternalStore } from 'react'
import {
  replaceEqualDeep,
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient
} from '@tanstack/react-query'
import type { HomePage, WidgetInstance } from '@memry/contracts/home-page-api'
import { useVaultScope } from '@/contexts/vault-scope'
import { createLogger } from '@/lib/logger'
import { trackTelemetry } from '@/lib/telemetry'
import { homePagesService, onHomePagesChanged } from '@/services/home-pages-service'

const log = createLogger('Hook:HomeBoards')

const ACTIVE_KEY = 'memry-home-active-board'
const homeBoardsKey = ['home-boards'] as const
const boardSubscriptions = new WeakMap<QueryClient, { users: number; stop: () => void }>()

/**
 * The active board id is shared between hook instances, not private to one.
 *
 * `useHomeBoards` is mounted in more than one place — the Home page, and
 * `HomeTabTitleSync` above the tab tree — and `localStorage` on its own
 * notifies nobody: a write from one instance would leave every other one on the
 * value it read into `useState` at mount, so the tab title would never learn
 * which board the page switched to. A module-level store keeps them on one
 * value, and also keeps two Home panes in a split from drifting apart.
 *
 * `localStorage` stays the source of truth rather than a cached copy: the
 * snapshot is a string (stable for `useSyncExternalStore` by value), a session
 * written by an older build is read unchanged, and a test clearing storage
 * cannot be contradicted by module state that outlives it.
 */
const activeBoardListeners = new Set<() => void>()

const subscribeActiveBoardId = (listener: () => void): (() => void) => {
  activeBoardListeners.add(listener)
  return () => {
    activeBoardListeners.delete(listener)
  }
}

const getStoredActiveBoardId = (): string | null => localStorage.getItem(ACTIVE_KEY)

const setStoredActiveBoardId = (id: string): void => {
  localStorage.setItem(ACTIVE_KEY, id)
  for (const listener of activeBoardListeners) listener()
}

const trackBoardCustomized = (action: string, widgetCount?: number): void => {
  void trackTelemetry('home_board_customized', {
    surface: 'home',
    action,
    ...(widgetCount !== undefined ? { metrics: { itemCount: widgetCount } } : {})
  })
}

const logWriteFailure = (context: Record<string, unknown>, error: Error): void => {
  log.error('Home board write failed', context, error)
}

/**
 * Each mutation's onError owns the report, and Home fires every write under
 * `void`, so the returned promise settles instead of rejecting into an
 * unhandled rejection that carries no board id.
 */
const settled = (write: Promise<unknown>): Promise<void> =>
  write.then(
    () => undefined,
    () => undefined
  )

export function useHomeBoards() {
  const qc = useQueryClient()
  const vaultPath = useVaultScope()
  const {
    data: boards = [],
    isLoading,
    isSuccess
  } = useQuery({
    queryKey: homeBoardsKey,
    queryFn: () => homePagesService.list(),
    // A new empty snapshot lets Home retry a failed seed check, even for [] → [].
    structuralSharing: (previous, next) =>
      Array.isArray(next) && next.length === 0 ? next : replaceEqualDeep(previous, next)
  })

  const activeBoardId = useSyncExternalStore(subscribeActiveBoardId, getStoredActiveBoardId)

  const invalidate = () => qc.invalidateQueries({ queryKey: homeBoardsKey })

  useEffect(() => {
    let subscription = boardSubscriptions.get(qc)
    if (!subscription) {
      const filter = { queryKey: homeBoardsKey }
      const refresh = async (): Promise<void> => {
        const state = qc.getQueryState(homeBoardsKey)
        // Invalidation alone reuses an in-flight first read, even if it took its
        // snapshot before the change. Discard that read before asking again.
        if (state && state.data === undefined && state.fetchStatus !== 'idle') {
          await qc.cancelQueries(filter)
        }
        await qc.invalidateQueries(filter)
      }
      const refetch = (): void => {
        void refresh()
      }
      subscription = { users: 0, stop: onHomePagesChanged(refetch, refetch) }
      boardSubscriptions.set(qc, subscription)
    }
    subscription.users += 1
    return () => {
      subscription.users -= 1
      if (subscription.users === 0) {
        subscription.stop()
        boardSubscriptions.delete(qc)
      }
    }
  }, [qc])

  const createMut = useMutation({
    mutationFn: (name: string) =>
      homePagesService.create({ name, position: boards.length, widgets: [] }),
    onSuccess: () => {
      trackBoardCustomized('create')
      void invalidate()
    },
    onError: (error) => logWriteFailure({ action: 'create' }, error)
  })

  const updateMut = useMutation({
    mutationFn: (input: { id: string; name?: string; widgets?: WidgetInstance[] }) =>
      homePagesService.update(input),
    onSuccess: (_data, input) => {
      trackBoardCustomized(input.widgets ? 'widgets' : 'rename', input.widgets?.length)
      void invalidate()
    },
    onError: (error, input) =>
      logWriteFailure({ action: input.widgets ? 'widgets' : 'rename', boardId: input.id }, error)
  })

  const deleteMut = useMutation({
    // The command answers false when no board had this id, which is not a delete.
    mutationFn: async (id: string) => {
      const { success } = await homePagesService.delete(id)
      if (!success) throw new Error('Home board was not deleted')
    },
    onSuccess: () => {
      trackBoardCustomized('delete')
      void invalidate()
    },
    onError: (error, id) => logWriteFailure({ action: 'delete', boardId: id }, error)
  })

  const reorderMut = useMutation({
    mutationFn: (ids: string[]) => homePagesService.reorder(ids),
    onSuccess: () => {
      trackBoardCustomized('reorder')
      void invalidate()
    },
    onError: (error, ids) => logWriteFailure({ action: 'reorder', boardIds: ids }, error)
  })

  const resolvedActiveId =
    activeBoardId && boards.some((b) => b.id === activeBoardId)
      ? activeBoardId
      : (boards[0]?.id ?? null)

  const activeBoard = boards.find((b) => b.id === resolvedActiveId) ?? null

  return {
    boards,
    activeBoard,
    activeBoardId: resolvedActiveId,
    setActiveBoardId: setStoredActiveBoardId,
    isLoading,
    isSuccess,
    seedBoard: async (name: string, widgets: WidgetInstance[]): Promise<string | null> => {
      if (!vaultPath) throw new Error('Cannot seed Home outside a vault workspace')
      const id = await homePagesService.seedIfEmpty(vaultPath, name, widgets)
      // A peer or another pane may have won without our listener seeing the event.
      void invalidate()
      if (id) {
        trackBoardCustomized('create')
        trackBoardCustomized('widgets', widgets.length)
      }
      return id
    },
    /** Resolves null when the create failed; the failure is already logged. */
    createBoard: (name: string): Promise<HomePage | null> =>
      createMut.mutateAsync(name).catch(() => null),
    renameBoard: (id: string, name: string): Promise<void> =>
      settled(updateMut.mutateAsync({ id, name })),
    deleteBoard: (id: string): Promise<void> => settled(deleteMut.mutateAsync(id)),
    reorderBoards: (ids: string[]): Promise<void> => settled(reorderMut.mutateAsync(ids)),
    updateWidgets: (boardId: string, widgets: WidgetInstance[]): Promise<void> =>
      settled(updateMut.mutateAsync({ id: boardId, widgets }))
  }
}
