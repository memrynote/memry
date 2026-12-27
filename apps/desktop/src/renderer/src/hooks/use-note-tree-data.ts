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

  const queryClient = useQueryClient()
  const [folderTemplateNames, setFolderTemplateNames] = useState<Map<string, string>>(new Map())
  const [notePositions, setNotePositions] = useState<Record<string, number>>({})
  // Stable key of folder paths so a folder-list refetch with the same directories (e.g.
  // startup reread or icon edit) skips re-fetching templates and per-folder configs.
  const folderPathsKey = useMemo(() => folders.map((f) => f.path).join('\0'), [folders])

  useEffect(() => {
    if (!folderPathsKey) return undefined
    const folderPaths = folderPathsKey.split('\0')
    let cancelled = false
    let runId = 0

    const loadFolderTemplateNames = async () => {
      const currentRun = ++runId
      try {
        const templatesResponse = await queryClient.fetchQuery({
          queryKey: TEMPLATES_LIST_KEY,
          queryFn: () => templatesService.list(),
          staleTime: 60_000,
          gcTime: 5 * 60 * 1000
        })
        if (cancelled || currentRun !== runId) return
        const templatesMap = new Map(templatesResponse.templates.map((t) => [t.id, t.name]))

        // Without any templates in the vault, no folder can resolve a template name, so skip
        // N per-folder config IPC reads altogether.
        if (templatesMap.size === 0) {
          setFolderTemplateNames((prev) => (prev.size === 0 ? prev : new Map()))
          return
        }

        const namesMap = new Map<string, string>()
        await Promise.all(
          folderPaths.map(async (folderPath) => {
            try {
              // Deduplicate and cache per-folder config in the vault-scoped QueryClient.
              // `useNoteMetadataEvents` invalidates only the affected path on config updates.
              const config = await queryClient.fetchQuery({
                queryKey: folderConfigQueryKey(folderPath),
                queryFn: () => notesService.getFolderConfig(folderPath),
                staleTime: Infinity,
                gcTime: 5 * 60 * 1000
              })
              if (config?.template) {
                const templateName = templatesMap.get(config.template)
                if (templateName) {
                  namesMap.set(folderPath, templateName)
                }
              }
            } catch {
              // Ignore errors for individual folders
            }
          })
        )

        if (!cancelled && currentRun === runId) {
          setFolderTemplateNames(namesMap)
        }
      } catch (err) {
        log.error('Failed to load folder template names', err)
      }
    }

    void loadFolderTemplateNames()
    // Re-evaluate folder template names whenever any cached folder-config or template list
    // query is invalidated or updated (external `.folder.md` edits, sync, or template changes).
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return
      const isInvalidation = event.action.type === 'invalidate'
      const isManualUpdate = event.action.type === 'success' && event.action.manual === true
      if (!isInvalidation && !isManualUpdate) return
      const key = event.query.queryKey
      const isFolderConfig = key[0] === FOLDER_CONFIGS_KEY[0] && key[1] === FOLDER_CONFIGS_KEY[1]
      const isTemplatesList = key[0] === TEMPLATES_LIST_KEY[0] && key[1] === TEMPLATES_LIST_KEY[1]
      if (isFolderConfig || isTemplatesList) {
        void loadFolderTemplateNames()
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [folderPathsKey, queryClient])

  const [trackedClient, setTrackedClient] = useState(queryClient)
  const [settledNotes, setSettledNotes] = useState<NoteListItem[] | null>(null)
  const [positionsVersion, setPositionsVersion] = useState(0)

  // Track note membership changes in render so same-folder renames patch `notePositions`
  // in place without triggering a full `getAllPositions()` IPC refetch, while vault switches,
  // empty-vault first notes, and cross-folder moves bump `positionsVersion`.
  if (trackedClient !== queryClient) {
    setTrackedClient(queryClient)
    setSettledNotes(null)
    setPositionsVersion((v) => v + 1)
  } else if (!isPageLoading && settledNotes !== fetchedNotes) {
    setSettledNotes(fetchedNotes)
    if (settledNotes !== null) {
      const diff = diffNotesForPositions(settledNotes, fetchedNotes)
      if (diff.membershipChanged) {
        setPositionsVersion((v) => v + 1)
      } else if (diff.renamedPaths.length > 0) {
        setNotePositions((prev) => {
          let changed = false
          let next = prev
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
    computeTargetFolder,
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    hiddenNoteCount: page.hasMore ? Math.max(page.total - notes.length, 0) : 0,
    // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
    isLoadingMore: isPageLoading && notes.length > 0,
    loadMore
  }
}
