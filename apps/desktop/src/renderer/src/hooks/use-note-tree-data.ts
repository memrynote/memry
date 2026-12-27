import { useMemo, useState, useEffect, useCallback, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useSidebarSortMode } from './use-sidebar-sort-mode'
import { useSidebarTreeViewOptions } from './use-sidebar-tree-view-options'
import {
  useNotesList,
  useNoteFoldersQuery,
  useNoteMutations,
  type NoteListItem
} from '@/hooks/use-notes-query'
import {
  diffNotesForPositions,
  FOLDER_CONFIGS_KEY,
  folderConfigQueryKey,
  parentFolderOf,
  TEMPLATES_LIST_KEY
} from './note-cache-patch'
import { notesService } from '@/services/notes-service'
import { templatesService } from '@/services/templates-service'
import {
  buildTreeFromNotes,
  collectPairedNotes,
  hideVaultFiles,
  pairFolderNotes,
  type TreeStructure
} from '@/components/notes-tree-utils'
import { createLogger } from '@/lib/logger'
import { trackWorkspaceLoad } from '@/lib/workspace-load-tracker'
import { useVaultConfig } from './use-vault-config'

const log = createLogger('Hook:NoteTreeData')

/**
 * How many notes one sidebar page pulls.
 *
 * The ceiling stays deliberately bounded: the tree needs the whole array in the
 * renderer to build folder structure, and this list is invalidated and refetched
 * on every note create/update/rename/move, so an unbounded fetch would make a
 * huge vault pay for the entire note set on every keystroke-driven write. What
 * changes here is that the overflow is now reported and reachable on demand
 * instead of being dropped without a trace.
 */
export const NOTE_TREE_PAGE_SIZE = 10000

interface LoadedPage {
  notes: NoteListItem[]
  total: number
  hasMore: boolean
}

const EMPTY_PAGE: LoadedPage = { notes: [], total: 0, hasMore: false }

export interface NoteTreeData {
  notes: NoteListItem[]
  isLoading: boolean
  error: Error | null
  folders: ReturnType<typeof useNoteFoldersQuery>['folders']
  createFolder: ReturnType<typeof useNoteFoldersQuery>['createFolder']
  setFolderIcon: ReturnType<typeof useNoteFoldersQuery>['setFolderIcon']
  setFolderIconColor: ReturnType<typeof useNoteFoldersQuery>['setFolderIconColor']
  refreshFolders: ReturnType<typeof useNoteFoldersQuery>['refetch']
  mutations: ReturnType<typeof useNoteMutations>
  /** What the tree draws: view options applied, each note `X.md` folded into its folder `X/`. */
  tree: TreeStructure
  /** Folder path to the note `tree` folded into that folder's row. */
  pairedNotes: Map<string, NoteListItem>
  /**
   * Same order as `tree`, but with the files `sidebar.showFiles` hides still in
   * it, and with no note folded into a folder. Reordering writes positions over this list, so a hidden file keeps its
   * slot between the notes the user did drag.
   */
  unfilteredTree: TreeStructure
  /** `sidebar.showFiles`: false means `tree` leaves non-markdown files out. */
  showFiles: boolean
  noteMap: Map<string, NoteListItem>
  notePositions: Record<string, number>
  setNotePositions: React.Dispatch<React.SetStateAction<Record<string, number>>>
  folderTemplateNames: Map<string, string>
  setFolderTemplateNames: React.Dispatch<React.SetStateAction<Map<string, string>>>
  /** Lazily loads and caches a single folder's template name on demand (e.g. context menu open). */
  ensureFolderTemplateName: (folderPath: string) => void
  computeTargetFolder: (selectedIds: string[]) => string
  /** Notes in the vault that the pages fetched so far do not cover. */
  hiddenNoteCount: number
  /** True while a `loadMore()` page is in flight and the current tree is still shown. */
  isLoadingMore: boolean
  /** Pull one more page into the tree. No-op once nothing is hidden. */
  loadMore: () => void
}

export function useNoteTreeData(): NoteTreeData {
  const [limit, setLimit] = useState(NOTE_TREE_PAGE_SIZE)
  const { mode: sortMode } = useSidebarSortMode('collections')
  const { notesFirst, showFiles } = useSidebarTreeViewOptions()
  // Journal entries join the tree only when the user shows the journal folder.
  const includeJournals = useVaultConfig()?.journalShowInSidebar === true

  // `fields: 'tree'` — the sidebar renders path/title/modified/tags/emoji/
  // localOnly/fileType and nothing else, so main skips the snippet and the
  // mime/size pair. At a 10k-note ceiling those are the bulk of the payload,
  // and this list is refetched on every note create/update/rename/move.
  const {
    notes: fetchedNotes,
    total,
    hasMore,
    isLoading: isPageLoading,
    error
  } = useNotesList({ limit, fields: 'tree', ...(includeJournals ? { includeJournals } : {}) })

  // Raising the ceiling changes the query key, so TanStack starts a fresh entry
  // with no data and `isLoading` flips back to true. Hold the page already on
  // screen so "load more" grows the tree instead of collapsing it to a skeleton.
  const loadedPageRef = useRef<LoadedPage>(EMPTY_PAGE)
  const queryClient = useQueryClient()
  const [trackedClient, setTrackedClient] = useState(queryClient)
  const [settledNotes, setSettledNotes] = useState<NoteListItem[] | null>(null)
  const [positionsVersion, setPositionsVersion] = useState(0)
  const [folderRefreshBatch, setFolderRefreshBatch] = useState<readonly string[]>([])
  const [folderTemplateNames, setFolderTemplateNames] = useState<Map<string, string>>(new Map())
  const [notePositions, setNotePositions] = useState<Record<string, number>>({})
  // Only folders whose context menu has been opened (or whose template was explicitly set)
  // fetch `notes_get_folder_config`, avoiding an O(folders) boot IPC storm on large vaults.
  const requestedFoldersRef = useRef<Set<string>>(new Set())
  const pendingPositionFoldersRef = useRef<Set<string>>(new Set())
  const folderRefreshSeqRef = useRef<Map<string, number>>(new Map())
  const positionsGenerationRef = useRef(0)
  const templateLoadRunRef = useRef(0)
  const mountedRef = useRef(true)

  // Reset vault-scoped refs and cached page before reading `loadedPageRef` when switching clients.
  if (trackedClient !== queryClient) {
    setTrackedClient(queryClient)
    // oxlint-disable-next-line react/refs -- reset vault-scoped refs synchronously on QueryClient switch
    loadedPageRef.current = EMPTY_PAGE
    // oxlint-disable-next-line react/refs -- reset vault-scoped tracking ref on QueryClient switch
    requestedFoldersRef.current = new Set()
    // oxlint-disable-next-line react/refs -- reset pending folder position queue on QueryClient switch
    pendingPositionFoldersRef.current = new Set()
    // oxlint-disable-next-line react/refs -- reset per-folder sequence map on QueryClient switch
    folderRefreshSeqRef.current = new Map()
    // oxlint-disable-next-line react/refs -- invalidate in-flight per-folder position fetches on QueryClient switch
    positionsGenerationRef.current += 1
    setSettledNotes(null)
    setFolderTemplateNames(new Map())
    setNotePositions({})
    setFolderRefreshBatch([])
    setPositionsVersion((v) => v + 1)
  }

  // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
  if (!isPageLoading && loadedPageRef.current.notes !== fetchedNotes) {
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    loadedPageRef.current = { notes: fetchedNotes, total, hasMore }
  }
  const page = loadedPageRef.current
  const notes = page.notes

  const loadMore = useCallback(() => {
    setLimit((current) => current + NOTE_TREE_PAGE_SIZE)
  }, [])

  const mutations = useNoteMutations()
  const {
    folders,
    createFolder,
    setFolderIcon,
    setFolderIconColor,
    refetch: refreshFolders
  } = useNoteFoldersQuery()

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const hydrateFolderTemplates = useCallback(
    async (paths: readonly string[]) => {
      if (paths.length === 0) return
      const currentRun = ++templateLoadRunRef.current
      try {
        const templatesResponse = await queryClient.fetchQuery({
          queryKey: TEMPLATES_LIST_KEY,
          queryFn: () => templatesService.list(),
          staleTime: 60_000,
          gcTime: 5 * 60 * 1000
        })
        if (!mountedRef.current || currentRun !== templateLoadRunRef.current) return
        const templatesMap = new Map(templatesResponse.templates.map((t) => [t.id, t.name]))

        if (templatesMap.size === 0) {
          setFolderTemplateNames((prev) => {
            if (prev.size === 0) return prev
            let changed = false
            const next = new Map(prev)
            for (const folderPath of paths) {
              if (next.delete(folderPath)) changed = true
            }
            return changed ? next : prev
          })
          return
        }

        const resolvedEntries = await Promise.all(
          paths.map(async (folderPath): Promise<[string, string | null]> => {
            try {
              const config = await queryClient.fetchQuery({
                queryKey: folderConfigQueryKey(folderPath),
                queryFn: () => notesService.getFolderConfig(folderPath),
                staleTime: Infinity,
                gcTime: 5 * 60 * 1000
              })
              if (config?.template) {
                return [folderPath, templatesMap.get(config.template) ?? null]
              }
              return [folderPath, null]
            } catch {
              return [folderPath, null]
            }
          })
        )

        if (!mountedRef.current || currentRun !== templateLoadRunRef.current) return
        setFolderTemplateNames((prev) => {
          let changed = false
          const next = new Map(prev)
          for (const [folderPath, templateName] of resolvedEntries) {
            if (templateName) {
              if (next.get(folderPath) !== templateName) {
                next.set(folderPath, templateName)
                changed = true
              }
            } else if (next.delete(folderPath)) {
              changed = true
            }
          }
          return changed ? next : prev
        })
      } catch (err) {
        log.error('Failed to load folder template names', err)
      }
    },
    [queryClient]
  )

  const ensureFolderTemplateName = useCallback(
    (folderPath: string) => {
      if (!folderPath) return
      requestedFoldersRef.current.add(folderPath)
      void hydrateFolderTemplates([folderPath])
    },
    [hydrateFolderTemplates]
  )

  // Re-evaluate already-requested folders whenever a cached folder-config or template list
  // query is invalidated or updated (external `.folder.md` edits, sync, or template changes).
  useEffect(() => {
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return
      const isInvalidation = event.action.type === 'invalidate'
      const isManualUpdate = event.action.type === 'success' && event.action.manual === true
      if (!isInvalidation && !isManualUpdate) return
      const key = event.query.queryKey
      const isFolderConfig = key[0] === FOLDER_CONFIGS_KEY[0] && key[1] === FOLDER_CONFIGS_KEY[1]
      const isTemplatesList = key[0] === TEMPLATES_LIST_KEY[0] && key[1] === TEMPLATES_LIST_KEY[1]
      if (isTemplatesList) {
        const targets = [...requestedFoldersRef.current]
        if (targets.length > 0) void hydrateFolderTemplates(targets)
      } else if (isFolderConfig) {
        const folderPath = typeof key[2] === 'string' ? key[2] : null
        if (folderPath) {
          if (requestedFoldersRef.current.has(folderPath)) {
            void hydrateFolderTemplates([folderPath])
          }
        } else {
          const targets = [...requestedFoldersRef.current]
          if (targets.length > 0) void hydrateFolderTemplates(targets)
        }
      }
    })
    return () => {
      unsubscribe()
    }
  }, [queryClient, hydrateFolderTemplates])

  // Track note membership changes in render so same-folder renames and deletes patch
  // `notePositions` in place with 0 IPCs, single creates/moves enqueue only the affected
  // folders for independent `getPositions(folder)` refreshes, and vault switches /
  // empty-vault first notes / bulk deltas fall back to `getAllPositions()`.
  if (trackedClient === queryClient && !isPageLoading && settledNotes !== fetchedNotes) {
    setSettledNotes(fetchedNotes)
    if (settledNotes !== null) {
      const diff = diffNotesForPositions(settledNotes, fetchedNotes)
      if (diff.membershipChanged) {
        // oxlint-disable-next-line react/refs -- invalidate in-flight per-folder refreshes when scheduling full getAllPositions
        positionsGenerationRef.current += 1
        // oxlint-disable-next-line react/refs -- clear queued per-folder refreshes superseded by full getAllPositions
        pendingPositionFoldersRef.current.clear()
        setPositionsVersion((v) => v + 1)
      } else {
        if (diff.renamedPaths.length > 0 || diff.removedPaths.length > 0) {
          setNotePositions((prev) => {
            let changed = false
            let next = prev
            for (const removedPath of diff.removedPaths) {
              if (!(removedPath in next)) continue
              if (!changed) {
                next = { ...prev }
                changed = true
              }
              delete next[removedPath]
            }
            for (const { oldPath, newPath } of diff.renamedPaths) {
              if (!(oldPath in next)) continue
              if (!changed) {
                next = { ...prev }
                changed = true
              }
              next[newPath] = next[oldPath]
              delete next[oldPath]
            }
            return changed ? next : prev
          })
        }
        if (diff.affectedFolders.length > 0) {
          for (const folder of diff.affectedFolders) {
            // oxlint-disable-next-line react/refs -- accumulate dirty folders across batched renders before effect flush
            pendingPositionFoldersRef.current.add(folder)
          }
          setFolderRefreshBatch(diff.affectedFolders)
        }
      }
    }
  }

  useEffect(() => {
    if (positionsVersion < 0) return undefined
    let cancelled = false
    const fetchPositions = async () => {
      try {
        const result = await trackWorkspaceLoad(notesService.getAllPositions())
        if (!cancelled && result.success) {
          setNotePositions(result.positions)
        }
      } catch (err) {
        log.error('Failed to fetch positions', err)
      }
    }
    void fetchPositions()
    return () => {
      cancelled = true
    }
  }, [positionsVersion])

  // Each dirty folder runs an independent `getPositions(folder)` keyed by per-folder sequence
  // and vault generation so back-to-back events for different folders never cancel each other.
  useEffect(() => {
    const generation = positionsGenerationRef.current
    const loadFolder = async (folderPath: string, nextSeq: number): Promise<void> => {
      try {
        const res = await notesService.getPositions(folderPath)
        if (
          !mountedRef.current ||
          positionsGenerationRef.current !== generation ||
          folderRefreshSeqRef.current.get(folderPath) !== nextSeq ||
          !res.success
        ) {
          return
        }
        setNotePositions((prev) => {
          let changed = false
          let next = prev
          const nextByPath = new Map(res.positions.map((row) => [row.path, row.position]))
          for (const key of Object.keys(next)) {
            if (!key.endsWith('/') && parentFolderOf(key) === folderPath && !nextByPath.has(key)) {
              if (!changed) {
                next = { ...prev }
                changed = true
              }
              delete next[key]
            }
          }
          for (const [path, position] of nextByPath) {
            if (next[path] !== position) {
              if (!changed) {
                next = { ...prev }
                changed = true
              }
              next[path] = position
            }
          }
          return changed ? next : prev
        })
      } catch (err) {
        log.error('Failed to fetch folder positions', { folderPath, err })
      }
    }

    const foldersToFetch = new Set([...pendingPositionFoldersRef.current, ...folderRefreshBatch])
    pendingPositionFoldersRef.current.clear()
    for (const folderPath of foldersToFetch) {
      const nextSeq = (folderRefreshSeqRef.current.get(folderPath) ?? 0) + 1
      folderRefreshSeqRef.current.set(folderPath, nextSeq)
      void loadFolder(folderPath, nextSeq)
    }
  }, [folderRefreshBatch])

  const unfilteredTree = useMemo(() => {
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    return buildTreeFromNotes(notes, folders, notePositions, sortMode, notesFirst)
  }, [notes, folders, notePositions, sortMode, notesFirst])

  const tree = useMemo(
    () => pairFolderNotes(showFiles ? unfilteredTree : hideVaultFiles(unfilteredTree)),
    [unfilteredTree, showFiles]
  )

  const pairedNotes = useMemo(() => collectPairedNotes(tree), [tree])

  const noteMap = useMemo(() => {
    const map = new Map<string, NoteListItem>()
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    notes.forEach((note) => map.set(note.id, note))
    return map
  }, [notes])

  const computeTargetFolder = useMemo(() => {
    return (selectedIds: string[]): string => {
      if (selectedIds.length === 0) return ''

      const selectedId = selectedIds[0]

      if (selectedId.startsWith('folder-')) {
        return selectedId.replace('folder-', '')
      }

      const note = noteMap.get(selectedId)
      if (note) {
        const parts = note.path.split('/')
        parts.pop()
        return parts.join('/')
      }

      return ''
    }
  }, [noteMap])

  // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
  return {
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    notes,
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    isLoading: isPageLoading && notes.length === 0,
    error,
    folders,
    createFolder,
    setFolderIcon,
    setFolderIconColor,
    refreshFolders,
    mutations,
    tree,
    pairedNotes,
    unfilteredTree,
    showFiles,
    noteMap,
    notePositions,
    setNotePositions,
    folderTemplateNames,
    setFolderTemplateNames,
    ensureFolderTemplateName,
    computeTargetFolder,
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    hiddenNoteCount: page.hasMore ? Math.max(page.total - notes.length, 0) : 0,
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    isLoadingMore: isPageLoading && notes.length > 0,
    loadMore
  }
}
