/**
 * Move to Folder Dialog
 *
 * Modal dialog for moving notes and folders to a different folder.
 * Features:
 * - AI-powered folder suggestions
 * - Search/filter folders
 * - Create new folder option
 * - Keyboard navigation (arrows, enter, escape, number keys)
 * - Threshold-gated virtualization with O(F) pre-indexed rows
 */

import { folderViewService } from '@/services/folder-view-service'
import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Folder, Plus, Sparkles, Search } from '@/lib/icons'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { cn } from '@/lib/utils'
import { isDescendantOrSelf } from '@/components/notes-tree-utils'
import { ownsArrowKeys, useSearchScrollReset } from '@/components/tasks/virtual-picker-utils'
import { notesService } from '@/services/notes-service'
import { useAISettingsContext } from '@/contexts/ai-settings-context'
import { useT } from '@memry/i18n/renderer'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'
import { toast } from 'sonner'
import {
  MOVE_TO_FOLDER_VIRTUALIZE_THRESHOLD,
  RegularFolderButton,
  VirtualizedRegularFolders,
  type MoveFolderItem
} from './move-to-folder-list'

const log = createLogger('Component:MoveToFolderDialog')

export { MOVE_TO_FOLDER_VIRTUALIZE_THRESHOLD }

// ============================================================================
// Types
// ============================================================================

interface MoveToFolderDialogProps {
  /** Whether the dialog is open */
  open: boolean
  /** Callback when dialog should close */
  onOpenChange: (open: boolean) => void
  /** Note ID(s) to move - first one is used for AI suggestions */
  noteIds: string[]
  /** Folders being moved. They and their descendants are not offered as targets. */
  folderPaths?: string[]
  /** Current folder of the items, disabled in the list. Omit when they have none in common. */
  currentFolder?: string
  /** Callback when move is confirmed */
  onMove: (targetFolder: string) => void
  /** Optional: Note title for display (single note) */
  noteTitle?: string
}

const NO_FOLDERS: string[] = []

// ============================================================================
// Component
// ============================================================================

export function MoveToFolderDialog({
  open,
  onOpenChange,
  noteIds,
  folderPaths = NO_FOLDERS,
  currentFolder,
  onMove,
  noteTitle
}: MoveToFolderDialogProps): React.JSX.Element {
  const sessionKey = `${noteIds.join(',')}:${folderPaths.join(',')}:${currentFolder}:${noteTitle ?? ''}`

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <MoveToFolderDialogSession
          key={sessionKey}
          noteIds={noteIds}
          folderPaths={folderPaths}
          currentFolder={currentFolder}
          onMove={onMove}
          onOpenChange={onOpenChange}
          noteTitle={noteTitle}
        />
      ) : null}
    </Dialog>
  )
}

interface MoveToFolderDialogSessionProps {
  onOpenChange: (open: boolean) => void
  noteIds: string[]
  folderPaths: string[]
  currentFolder: string | undefined
  onMove: (targetFolder: string) => void
  noteTitle?: string
}

function MoveToFolderDialogSession({
  onOpenChange,
  noteIds,
  folderPaths,
  currentFolder,
  onMove,
  noteTitle
}: MoveToFolderDialogSessionProps): React.JSX.Element {
  const { t: tPhaseF } = useT('notes')
  // State
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [isMoving, setIsMoving] = useState(false)
  const { enabled: aiEnabled } = useAISettingsContext()

  // Refs
  const inputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Fetch all folders
  const { data: allFolders = [], isLoading: isLoadingFolders } = useQuery({
    queryKey: ['notes', 'folders'],
    queryFn: () => notesService.getFolders(),
    enabled: true
  })

  // Fetch AI suggestions for the first selected note
  const { data: suggestionsData, isLoading: isLoadingSuggestions } = useQuery({
    queryKey: ['folderView', 'folder-suggestions', noteIds[0]],
    queryFn: async () => {
      if (!noteIds[0]) return { suggestions: [] }
      return folderViewService.getFolderSuggestions(noteIds[0])
    },
    enabled: aiEnabled && noteIds.length > 0
  })

  const suggestions = useMemo(
    () => (aiEnabled ? (suggestionsData?.suggestions ?? []) : []),
    [aiEnabled, suggestionsData]
  )

  // Build folder items list in a single O(F) pass, keeping suggestions and
  // regular items pre-partitioned so render indexing is O(1) without indexOf().
  const { folderItems, suggestionItems, regularItems, regularStartIndex } = useMemo(() => {
    const suggested: MoveFolderItem[] = []
    const regular: MoveFolderItem[] = []
    const query = searchQuery.toLowerCase()
    const iconByPath = new Map(allFolders.map((f) => [f.path, f.icon ?? null]))
    const iconColorByPath = new Map(allFolders.map((f) => [f.path, f.iconColor ?? null]))
    // A folder cannot move into itself or anything below it.
    const isMovedFolder = (path: string): boolean =>
      folderPaths.some((folder) => isDescendantOrSelf(folder, path))

    const suggestionPaths = new Set<string>()
    if (!searchQuery && suggestions.length > 0) {
      for (const s of suggestions) {
        suggestionPaths.add(s.path)
        if (s.path === currentFolder || isMovedFolder(s.path)) continue
        suggested.push({
          path: s.path,
          displayName: s.path || 'Notes (root)',
          icon: iconByPath.get(s.path) ?? null,
          iconColor: iconColorByPath.get(s.path) ?? null,
          isSuggestion: true,
          confidence: s.confidence,
          reason: s.reason
        })
      }
    }

    const filteredFolders = allFolders
      .map((f) => f.path)
      .filter((path) => {
        if (query && !path.toLowerCase().includes(query)) return false
        return !isMovedFolder(path)
      })
      .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))

    // Add root if it matches search or no search
    if (!query || 'notes (root)'.includes(query) || 'root'.includes(query)) {
      if (!(!searchQuery && suggestionPaths.has(''))) {
        regular.push({
          path: '',
          displayName: 'Notes (root)',
          isRoot: true
        })
      }
    }

    for (const path of filteredFolders) {
      if (!searchQuery && suggestionPaths.has(path)) continue
      regular.push({
        path,
        displayName: path,
        icon: iconByPath.get(path) ?? null,
        iconColor: iconColorByPath.get(path) ?? null
      })
    }

    return {
      folderItems: [...suggested, ...regular],
      suggestionItems: suggested,
      regularItems: regular,
      regularStartIndex: suggested.length
    }
  }, [allFolders, suggestions, searchQuery, currentFolder, folderPaths])

  // Check if search query could be a new folder
  const canCreateFolder = useMemo(() => {
    if (!searchQuery.trim()) return false
    const lowerQuery = searchQuery.toLowerCase()
    return !allFolders.some((f) => f.path.toLowerCase() === lowerQuery)
  }, [searchQuery, allFolders])

  const isVirtualized = regularItems.length >= MOVE_TO_FOLDER_VIRTUALIZE_THRESHOLD
  const resetScrollOnMount = useSearchScrollReset(scrollRef, searchQuery, isVirtualized)

  // Get the selected folder item
  const selectedItem = folderItems[selectedIndex]

  // Scroll selected non-virtualized item (or suggestion/create row) into view
  useEffect(() => {
    const selectedElement = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]')
    if (
      selectedElement &&
      !selectedElement.closest('[data-testid="move-to-folder-virtual-list"]') &&
      typeof selectedElement.scrollIntoView === 'function'
    ) {
      selectedElement.scrollIntoView({ block: 'nearest' })
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- selectedIndex is the trigger: scroll the newly selected row into view
  }, [selectedIndex])

  // Handle move action
  const handleMove = useCallback(
    async (targetFolder: string): Promise<void> => {
      if (targetFolder === currentFolder) return

      setIsMoving(true)
      try {
        onMove(targetFolder)
        onOpenChange(false)
      } finally {
        setIsMoving(false)
      }
    },
    // oxlint-disable-next-line react/memo-dependencies -- false positive: onMove/onOpenChange/searchQuery are read inside the callback
    [currentFolder, onMove, onOpenChange]
  )

  const handleSelectFolder = useCallback(
    (targetFolder: string): void => {
      void handleMove(targetFolder)
    },
    [handleMove]
  )

  // Handle create folder and move
  const handleCreateAndMove = useCallback(async (): Promise<void> => {
    if (!canCreateFolder) return

    const path = searchQuery.trim()
    setIsMoving(true)
    try {
      const result = await notesService.createFolder(path)
      if (!result.success) {
        const error = 'error' in result ? result.error : undefined
        log.error('Failed to create folder for move', { path, error })
        toast.error(extractErrorMessage(error, tPhaseF('phaseI.errors.failedToCreateFolder')))
        return
      }
      onMove(path)
      onOpenChange(false)
    } catch (error) {
      log.error('Failed to create folder for move', { path, error })
      toast.error(extractErrorMessage(error, tPhaseF('phaseI.errors.failedToCreateFolder')))
    } finally {
      setIsMoving(false)
    }
    // oxlint-disable-next-line react/memo-dependencies -- false positive: onMove/onOpenChange/searchQuery are read inside the callback
  }, [canCreateFolder, searchQuery, onMove, onOpenChange, tPhaseF])

  // Handle keyboard navigation
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent): void => {
      const itemCount = folderItems.length + (canCreateFolder ? 1 : 0)

      switch (e.key) {
        case 'ArrowDown':
          if (itemCount === 0) return
          e.preventDefault()
          setSelectedIndex((prev) => (prev + 1) % itemCount)
          break

        case 'ArrowUp':
          if (itemCount === 0) return
          e.preventDefault()
          setSelectedIndex((prev) => (prev - 1 + itemCount) % itemCount)
          break

        case 'Home':
          if (itemCount === 0 || ownsArrowKeys(e.target)) return
          e.preventDefault()
          setSelectedIndex(0)
          break

        case 'End':
          if (itemCount === 0 || ownsArrowKeys(e.target)) return
          e.preventDefault()
          setSelectedIndex(itemCount - 1)
          break

        case 'Enter':
          e.preventDefault()
          if (canCreateFolder && selectedIndex === folderItems.length) {
            void handleCreateAndMove()
          } else if (selectedItem && selectedItem.path !== currentFolder) {
            void handleMove(selectedItem.path)
          }
          break

        case 'Escape':
          e.preventDefault()
          onOpenChange(false)
          break

        // Number keys for quick selection (1-5 for suggestions)
        case '1':
        case '2':
        case '3':
        case '4':
        case '5':
          if (!searchQuery) {
            const num = parseInt(e.key, 10) - 1
            if (num < folderItems.length && folderItems[num].isSuggestion) {
              e.preventDefault()
              void handleMove(folderItems[num].path)
            }
          }
          break
      }
    },
    [
      folderItems,
      canCreateFolder,
      selectedIndex,
      selectedItem,
      currentFolder,
      onOpenChange,
      searchQuery,
      handleCreateAndMove,
      handleMove
    ]
  )

  // Dialog title
  const itemCount = noteIds.length + folderPaths.length
  const title =
    itemCount > 1
      ? tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.moveItems', { count: itemCount })
      : noteTitle
        ? `Move "${noteTitle}"`
        : 'Move to Folder'

  const isLoading = isLoadingFolders || (!searchQuery && aiEnabled && isLoadingSuggestions)
  const currentFolderBadge = tPhaseF(
    'phaseF.componentsFolderViewMoveToFolderDialog.currentFolderBadge'
  )

  return (
    <DialogContent className="sm:max-w-md" onKeyDown={handleKeyDown}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>

      {/* Search Input */}
      <div className="relative">
        <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          ref={inputRef}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- focus moves here only after an explicit user action opens this editor/dialog/search field
          autoFocus
          placeholder={tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.searchFolders')}
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value)
            setSelectedIndex(0)
          }}
          className="ps-9"
        />
      </div>

      {/* Folder List */}
      <div ref={scrollRef} className="h-[300px] -mx-2 overflow-y-auto">
        <div ref={listRef} className="px-2 space-y-1">
          {isLoading ? (
            <div className="flex items-center justify-center h-20 text-muted-foreground">
              {tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.loadingFolders')}
            </div>
          ) : (
            <>
              {/* AI Suggestions Section */}
              {!searchQuery && suggestionItems.length > 0 && (
                <div className="mb-2">
                  <div className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground">
                    <Sparkles className="h-3 w-3" />

                    {tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.suggested')}
                  </div>
                  {suggestionItems.map((item, index) => {
                    const isSelected = selectedIndex === index
                    const isCurrent = item.path === currentFolder

                    return (
                      <button
                        key={`suggestion-${item.path}`}
                        type="button"
                        data-selected={isSelected}
                        disabled={isCurrent}
                        onClick={() => void (!isCurrent && handleMove(item.path))}
                        className={cn(
                          'w-full flex items-center gap-2 px-2 py-2 rounded-md text-start',
                          'transition-colors',
                          isSelected && !isCurrent && 'bg-accent',
                          isCurrent && 'opacity-50 cursor-not-allowed',
                          !isSelected && !isCurrent && 'hover:bg-muted/50'
                        )}
                      >
                        <span className="text-xs text-muted-foreground w-4 text-center">
                          {index + 1}
                        </span>
                        {item.icon ? (
                          <NoteIconDisplay value={item.icon} badge iconColor={item.iconColor} />
                        ) : (
                          <Folder className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                        )}
                        <span className="flex-1 truncate">{item.displayName}</span>
                        {item.confidence && item.confidence > 0.7 && (
                          <span className="text-xs text-amber-500">
                            {tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.bestMatch')}
                          </span>
                        )}
                        {isCurrent && (
                          <span className="text-xs text-muted-foreground">
                            {currentFolderBadge}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}

              {/* All Folders Section */}
              <div>
                {!searchQuery && (
                  <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                    {tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.allFolders')}
                  </div>
                )}
                {isVirtualized ? (
                  <VirtualizedRegularFolders
                    items={regularItems}
                    regularStartIndex={regularStartIndex}
                    selectedIndex={selectedIndex}
                    currentFolder={currentFolder}
                    searchQuery={searchQuery}
                    currentFolderBadge={currentFolderBadge}
                    scrollRef={scrollRef}
                    resetScrollOnMount={resetScrollOnMount}
                    onSelect={handleSelectFolder}
                  />
                ) : (
                  regularItems.map((item, index) => {
                    const actualIndex = regularStartIndex + index
                    return (
                      <RegularFolderButton
                        key={`folder-${item.path}`}
                        item={item}
                        isSelected={selectedIndex === actualIndex}
                        isCurrent={item.path === currentFolder}
                        searchQuery={searchQuery}
                        currentFolderBadge={currentFolderBadge}
                        onSelect={handleSelectFolder}
                      />
                    )
                  })
                )}

                {/* Empty state */}
                {regularItems.length === 0 && !canCreateFolder && (
                  <div className="flex items-center justify-center h-20 text-muted-foreground text-sm">
                    {tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.noFoldersMatchQuery', {
                      query: searchQuery
                    })}
                  </div>
                )}
              </div>

              {/* Create New Folder Option */}
              {canCreateFolder && (
                <div className="border-t pt-2 mt-2">
                  <button
                    type="button"
                    data-selected={selectedIndex === folderItems.length}
                    onClick={() => void handleCreateAndMove()}
                    className={cn(
                      'w-full flex items-center gap-2 px-2 py-2 rounded-md text-start',
                      'transition-colors text-primary',
                      selectedIndex === folderItems.length && 'bg-accent',
                      selectedIndex !== folderItems.length && 'hover:bg-muted/50'
                    )}
                  >
                    <Plus className="h-4 w-4 flex-shrink-0" />
                    <span className="flex-1 truncate">
                      {tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.createFolderNamed', {
                        name: searchQuery.trim()
                      })}
                    </span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isMoving}>
          {tPhaseF('phaseF.componentsFolderViewMoveToFolderDialog.cancel')}
        </Button>
        <Button
          onClick={() => {
            if (canCreateFolder && selectedIndex === folderItems.length) {
              void handleCreateAndMove()
            } else if (selectedItem && selectedItem.path !== currentFolder) {
              void handleMove(selectedItem.path)
            }
          }}
          disabled={
            isMoving || (!canCreateFolder && (!selectedItem || selectedItem.path === currentFolder))
          }
        >
          {isMoving ? 'Moving...' : 'Move'}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

export default MoveToFolderDialog
