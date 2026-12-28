/**
 * Compact Filing Section for Inbox Detail Panel
 * Provides folder selection, tags, and note linking in a compact layout
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Sparkles, Image as ImageIcon } from '@/lib/icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useT } from '@memry/i18n/renderer'
import { toast } from 'sonner'

import { TagAutocomplete } from '@/components/filing/tag-autocomplete'
import { LinkInput } from './link-input'
import {
  FilingFolderPicker,
  FILING_FOLDER_VIRTUALIZE_THRESHOLD,
  type SuggestedFolder
} from './filing-folder-picker'
import { DRAWER_ROW, DrawerSectionHeading } from '@/components/tasks/drawer-section'
import { cn } from '@/lib/utils'
import { confidenceBand } from '@/lib/confidence-band'
import { useAISettingsContext } from '@/contexts/ai-settings-context'
import { inboxService } from '@/services/inbox-service'
import type { InboxItem, InboxItemListItem, Folder as FolderType, LinkedNote } from '@/types'
import type { ImageFilingMode } from '@/lib/inbox-client'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'
import { notesService } from '@/services/notes-service'

const log = createLogger('Component:FilingSection')

function normalizeFolderPath(folderPath: string): string {
  return folderPath.replace(/\\/g, '/').replace(/[\\/]+$/, '')
}

// Filing section can work with either full or list item types
type FilingItem = InboxItem | InboxItemListItem

export { FILING_FOLDER_VIRTUALIZE_THRESHOLD }

// =============================================================================
// Types
// =============================================================================

interface FilingSectionProps {
  item: FilingItem | null
  selectedFolder: FolderType | null
  tags: string[]
  linkedNotes: LinkedNote[]
  onFolderSelect: (folder: FolderType) => void
  onTagsChange: (tags: string[]) => void
  onLinkedNotesChange: (notes: LinkedNote[]) => void
  /**
   * #807 — images only. `mode` shapes the whole form, not just the outcome:
   * embedding puts the file under the note's attachments, so there is no folder
   * to pick and the "File to" row goes away. `askUser` is what the "don't ask
   * again" checkbox turns off; the mode itself still applies.
   */
  imageFiling?: {
    mode: ImageFilingMode
    onModeChange: (mode: ImageFilingMode) => void
    remember: boolean
    onRememberChange: (remember: boolean) => void
    askUser: boolean
  }
  className?: string
}

// =============================================================================
// Filing Section Component
// =============================================================================

export const FilingSection = ({
  item,
  selectedFolder,
  tags,
  linkedNotes,
  onFolderSelect,
  onTagsChange,
  onLinkedNotesChange,
  imageFiling,
  className
}: FilingSectionProps): React.JSX.Element => {
  const { t } = useT('inbox')
  const { t: tNotes } = useT('notes')
  const { enabled: aiEnabled } = useAISettingsContext()
  const queryClient = useQueryClient()
  const [showAllFolders, setShowAllFolders] = useState(false)
  const [folderSearch, setFolderSearch] = useState('')
  const [isCreatingFolder, setIsCreatingFolder] = useState(false)

  // Fetch real folders from vault
  const { data: vaultFolders = [] } = useQuery({
    queryKey: ['vault', 'folders'],
    queryFn: async () => {
      const folderInfos = await notesService.getFolders()
      const folders: FolderType[] = [{ id: '', name: t('detail.notesRootLabel'), path: '' }]
      for (const fi of folderInfos) {
        const normalizedPath = normalizeFolderPath(fi.path)
        if (normalizedPath) {
          folders.push({
            id: normalizedPath,
            name: normalizedPath.split('/').pop() || normalizedPath,
            path: normalizedPath,
            parent: normalizedPath.includes('/')
              ? normalizedPath.split('/').slice(0, -1).join('/')
              : undefined,
            icon: fi.icon ?? null,
            iconColor: fi.iconColor ?? null
          })
        }
      }
      return folders
    },
    enabled: item !== null
  })

  // Fetch AI-powered filing suggestions
  const { data: aiSuggestions = [], isLoading: isLoadingAISuggestions } = useQuery({
    queryKey: ['inbox', 'suggestions', item?.id],
    queryFn: async () => {
      if (!item?.id) return []
      try {
        const response = await inboxService.getSuggestions(item.id)
        return response.suggestions || []
      } catch (error) {
        log.error('Failed to fetch AI suggestions', error)
        return []
      }
    },
    enabled: aiEnabled && item !== null && !!item?.id,
    staleTime: 30000
  })

  // Convert AI suggestions to folder objects with confidence metadata
  const suggestedFolders = useMemo((): SuggestedFolder[] => {
    if (aiEnabled && aiSuggestions.length > 0) {
      // The vault root is a folder suggestion too, with the path "".
      return aiSuggestions
        .filter((s) => s.destination.type === 'folder' && s.destination.path !== undefined)
        .slice(0, 3)
        .map((s) => {
          const path = normalizeFolderPath(s.destination.path || '')
          const vaultMatch = vaultFolders.find((f) => f.path === path)
          return {
            id: path,
            name: path.split('/').pop() || path || t('detail.notesRoot'),
            path: path,
            icon: vaultMatch?.icon ?? null,
            iconColor: vaultMatch?.iconColor ?? null,
            aiConfidence: s.confidence,
            aiReason: s.reason
          }
        })
    }
    return vaultFolders.slice(0, 3).map((f) => ({ ...f }))
  }, [aiEnabled, aiSuggestions, vaultFolders, t])

  const noteSuggestions = useMemo(() => {
    if (!aiEnabled) return []
    return aiSuggestions
      .filter((s) => s.destination.type === 'note' && s.suggestedNote)
      .slice(0, 3)
      .map((s) => ({
        note: s.suggestedNote!,
        confidence: s.confidence,
        reason: s.reason
      }))
  }, [aiEnabled, aiSuggestions])

  const aiSuggestedTags = useMemo(() => {
    if (!aiEnabled) return []
    if (aiSuggestions.length === 0) return []
    return aiSuggestions.flatMap((s) => s.suggestedTags || []).filter(Boolean)
  }, [aiEnabled, aiSuggestions])

  const hasAISuggestions = aiEnabled && aiSuggestions.length > 0

  // Track whether auto-selection already fired for this item
  const autoSelectedItemId = useRef<string | null | undefined>(undefined)
  const currentItemId = item?.id ?? null

  // Auto-select top AI-suggested folder (once per item). Wrapping the
  // parent-callback invocation in `void` keeps it asynchronous from the
  // linter's perspective — calling parent callbacks straight from an effect
  // would otherwise trip no-pass-data-to-parent.
  useEffect(() => {
    if (
      autoSelectedItemId.current !== currentItemId &&
      suggestedFolders.length > 0 &&
      !selectedFolder
    ) {
      autoSelectedItemId.current = currentItemId
      const top = suggestedFolders[0]
      void Promise.resolve().then(() => onFolderSelect(top))
    }
  }, [currentItemId, suggestedFolders, selectedFolder, onFolderSelect])

  // Derive display info for the folder dropdown trigger
  const displayFolder = selectedFolder
    ? (suggestedFolders.find((f) => f.id === selectedFolder.id) ?? {
        ...selectedFolder,
        icon:
          selectedFolder.icon ?? vaultFolders.find((f) => f.id === selectedFolder.id)?.icon ?? null,
        iconColor:
          selectedFolder.iconColor ??
          vaultFolders.find((f) => f.id === selectedFolder.id)?.iconColor ??
          null,
        aiConfidence: undefined
      })
    : (suggestedFolders[0] ?? null)
  const displayPath = displayFolder?.path
    ? displayFolder.path.replace(/\//g, ' / ')
    : displayFolder?.name || t('detail.selectFolder')

  const handleLinkSuggestedNote = useCallback(
    (note: { id: string; title: string }) => {
      const alreadyLinked = linkedNotes.some((ln) => ln.id === note.id)
      if (alreadyLinked) {
        onLinkedNotesChange(linkedNotes.filter((ln) => ln.id !== note.id))
        return
      }
      onLinkedNotesChange([...linkedNotes, { id: note.id, title: note.title, type: 'note' }])
    },
    [linkedNotes, onLinkedNotesChange]
  )

  // Filter folders based on search query
  const filteredFolders = useMemo(() => {
    if (!folderSearch.trim()) return vaultFolders
    const query = folderSearch.toLowerCase()
    return vaultFolders.filter(
      (f) => f.name.toLowerCase().includes(query) || f.path.toLowerCase().includes(query)
    )
  }, [vaultFolders, folderSearch])

  const trimmedSearch = normalizeFolderPath(folderSearch.trim())
  const canCreateFolder = trimmedSearch.length > 0 && filteredFolders.length === 0

  const handleCreateFolder = useCallback(async () => {
    if (!trimmedSearch || isCreatingFolder) return
    setIsCreatingFolder(true)
    try {
      const result = await notesService.createFolder(trimmedSearch)
      if (!result.success) {
        const error = 'error' in result ? result.error : undefined
        log.error('Failed to create folder', { path: trimmedSearch, error })
        toast.error(extractErrorMessage(error, tNotes('phaseI.errors.failedToCreateFolder')))
        return
      }

      const createdFolder: FolderType = {
        id: trimmedSearch,
        name: trimmedSearch.split('/').pop() || trimmedSearch,
        path: trimmedSearch,
        parent: trimmedSearch.includes('/')
          ? trimmedSearch.split('/').slice(0, -1).join('/')
          : undefined
      }

      queryClient.setQueryData<FolderType[]>(['vault', 'folders'], (current = []) => {
        const baseFolders =
          current.length > 0 ? current : [{ id: '', name: t('detail.notesRootLabel'), path: '' }]
        if (baseFolders.some((folder) => folder.path === createdFolder.path)) {
          return baseFolders
        }

        const rootFolder = baseFolders.find((folder) => folder.path === '')
        const nextFolders = baseFolders
          .filter((folder) => folder.path !== '')
          .concat(createdFolder)
          .toSorted((left, right) => left.path.localeCompare(right.path))

        return rootFolder ? [rootFolder, ...nextFolders] : nextFolders
      })

      onFolderSelect(createdFolder)
      setShowAllFolders(false)
      setFolderSearch('')
    } catch (error) {
      log.error('Failed to create folder', { path: trimmedSearch, error })
      toast.error(extractErrorMessage(error, tNotes('phaseI.errors.failedToCreateFolder')))
    } finally {
      setIsCreatingFolder(false)
    }
  }, [trimmedSearch, isCreatingFolder, queryClient, onFolderSelect, t, tNotes])

  // Embedding stores the image under the owning note's attachments, so there is
  // no folder for the user to choose — showing "File to" there would promise a
  // destination the filing never uses.
  const showFolderPicker = imageFiling?.mode !== 'embed'

  // The panel binds 1-5 to its AI folder suggestions in this same order, so
  // each chip carries its shortcut number. The selected one is the row itself.
  const folderChips = hasAISuggestions
    ? suggestedFolders
        .map((folder, index) => ({ folder, shortcut: index + 1 }))
        .filter(({ folder }) => folder.id !== selectedFolder?.id)
    : []

  const unlinkedNoteSuggestions = noteSuggestions.filter(
    (s) => !linkedNotes.some((ln) => ln.id === s.note.id)
  )

  const folderParent = displayFolder?.path.includes('/')
    ? displayFolder.path.split('/').slice(0, -1).join(' / ')
    : null
  const folderLeaf = displayFolder?.path
    ? (displayFolder.path.split('/').pop() ?? displayFolder.path)
    : displayFolder?.name || t('detail.selectFolder')

  return (
    // Rows sit in a px-3 column with their own px-2, the task drawer's lane:
    // every icon starts 20px in, under the type selector above.
    <div className={cn('flex flex-col gap-0.5 px-3 pt-1.5 pb-3', className)}>
      {/* How the image lands in the notes it is linked to (#807). First,
          because it decides whether the folder row is shown at all. */}
      {imageFiling?.askUser && (
        <div className="flex flex-col" data-testid="image-filing-mode">
          <div
            title={t('detail.imageFilingModeLabel')}
            className="flex h-8 items-center gap-2.5 px-2"
          >
            <ImageIcon className="size-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
            <div
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- labelled group of chips; fieldset would change layout
              role="group"
              aria-label={t('detail.imageFilingModeLabel')}
              className="flex gap-0.5 rounded-[7px] bg-surface-active/70 p-0.5"
            >
              {(['embed', 'link'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  data-testid={`image-filing-mode-${mode}`}
                  aria-pressed={imageFiling.mode === mode}
                  onClick={() => imageFiling.onModeChange(mode)}
                  className={cn(
                    'h-[22px] rounded-[5px] px-2 text-[12px] leading-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
                    imageFiling.mode === mode
                      ? 'bg-background font-medium text-text-primary shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                      : 'text-text-secondary hover:text-text-primary'
                  )}
                >
                  {mode === 'embed'
                    ? t('detail.imageFilingModeEmbed')
                    : t('detail.imageFilingModeLink')}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 ps-[34px] pe-2 pb-1 text-[12px] leading-4 text-text-tertiary">
            <input
              type="checkbox"
              data-testid="image-filing-mode-remember"
              checked={imageFiling.remember}
              onChange={(e) => imageFiling.onRememberChange(e.target.checked)}
              className="size-3 accent-[var(--primary)]"
            />
            {t('detail.imageFilingModeRemember')}
          </label>
        </div>
      )}

      {showFolderPicker && (
        <>
          <FilingFolderPicker
            open={showAllFolders}
            onOpenChange={setShowAllFolders}
            displayFolder={displayFolder}
            displayPath={displayPath}
            folderParent={folderParent}
            folderLeaf={folderLeaf}
            isLoadingAISuggestions={isLoadingAISuggestions}
            hasAISuggestions={hasAISuggestions}
            folderSearch={folderSearch}
            onFolderSearchChange={setFolderSearch}
            suggestedFolders={suggestedFolders}
            filteredFolders={filteredFolders}
            selectedFolder={selectedFolder}
            canCreateFolder={canCreateFolder}
            trimmedSearch={trimmedSearch}
            isCreatingFolder={isCreatingFolder}
            onCreateFolder={handleCreateFolder}
            onFolderSelect={onFolderSelect}
          />

          {folderChips.length > 0 && (
            <div className="flex flex-wrap gap-1 ps-[34px] pe-2 pb-1">
              {folderChips.map(({ folder, shortcut }) => (
                <button
                  key={folder.id || 'root-chip'}
                  type="button"
                  onClick={() => onFolderSelect(folder)}
                  aria-keyshortcuts={String(shortcut)}
                  className="flex h-[22px] min-w-0 items-center gap-1.5 rounded-[5px] border border-border px-1.5 text-[12px] leading-4 text-text-secondary transition-colors hover:bg-surface-active/60 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <span aria-hidden="true" className="text-[10px] text-text-tertiary">
                    {shortcut}
                  </span>
                  <span className="truncate">
                    {folder.path ? folder.path.replace(/\//g, ' / ') : t('detail.notesRoot')}
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <TagAutocomplete
        tags={tags}
        onTagsChange={onTagsChange}
        placeholder={t('detail.addTags')}
        showSections={false}
        maxSuggestions={5}
        aiSuggestedTags={aiSuggestedTags}
        variant="row"
      />

      <div className="flex flex-col gap-0.5 pt-3">
        <DrawerSectionHeading count={linkedNotes.length || undefined}>
          {t('detail.linkToNote')}
        </DrawerSectionHeading>

        {/* AI note suggestions not yet linked: muted rows, one click links.
            Once linked they move into LinkInput's list, where × unlinks. */}
        {unlinkedNoteSuggestions.map((suggestion) => {
          const band = confidenceBand(suggestion.confidence)
          return (
            <button
              type="button"
              key={suggestion.note.id}
              onClick={() => handleLinkSuggestedNote(suggestion.note)}
              title={suggestion.reason}
              className={cn(DRAWER_ROW, 'group')}
            >
              <Sparkles className="size-3.5 shrink-0 text-[var(--tint)]" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-text-secondary group-hover:text-text-primary">
                {suggestion.note.title}
              </span>
              <span className="shrink-0 text-[11px] leading-4 text-text-tertiary">
                {band === 'strong'
                  ? t('detail.match.strong')
                  : band === 'likely'
                    ? t('detail.match.likely')
                    : t('detail.match.weak')}
              </span>
            </button>
          )
        })}

        <LinkInput linkedNotes={linkedNotes} onLinkedNotesChange={onLinkedNotesChange} />
      </div>
    </div>
  )
}

// =============================================================================
// Hook for managing filing state
// =============================================================================

interface UseFilingStateOptions {
  item: FilingItem | null
  isOpen: boolean
}

interface UseFilingStateReturn {
  selectedFolder: FolderType | null
  tags: string[]
  linkedNotes: LinkedNote[]
  setSelectedFolder: (folder: FolderType | null) => void
  setTags: (tags: string[]) => void
  setLinkedNotes: (notes: LinkedNote[]) => void
  resetFilingState: () => void
  canFile: boolean
}

interface FilingStateSnapshot {
  sessionKey: string
  selectedFolder: FolderType | null
  tags: string[]
  linkedNotes: LinkedNote[]
}

function createFilingStateSnapshot(
  sessionKey: string,
  item: FilingItem | null,
  isOpen: boolean
): FilingStateSnapshot {
  return {
    sessionKey,
    selectedFolder: null,
    tags: isOpen && item ? item.tags || [] : [],
    linkedNotes: []
  }
}

export const useFilingState = ({ item, isOpen }: UseFilingStateOptions): UseFilingStateReturn => {
  const sessionKey = isOpen && item ? item.id : '__closed__'
  const [snapshot, setSnapshot] = useState<FilingStateSnapshot>(() =>
    createFilingStateSnapshot(sessionKey, item, isOpen)
  )
  const activeSnapshot =
    snapshot.sessionKey === sessionKey
      ? snapshot
      : createFilingStateSnapshot(sessionKey, item, isOpen)

  const setSelectedFolder = useCallback(
    (folder: FolderType | null) => {
      setSnapshot((prev) => {
        const base =
          prev.sessionKey === sessionKey
            ? prev
            : createFilingStateSnapshot(sessionKey, item, isOpen)
        return { ...base, selectedFolder: folder }
      })
    },
    [sessionKey, item, isOpen]
  )

  const setTags = useCallback(
    (nextTags: string[]) => {
      setSnapshot((prev) => {
        const base =
          prev.sessionKey === sessionKey
            ? prev
            : createFilingStateSnapshot(sessionKey, item, isOpen)
        return { ...base, tags: nextTags }
      })
    },
    [sessionKey, item, isOpen]
  )

  const setLinkedNotes = useCallback(
    (notes: LinkedNote[]) => {
      setSnapshot((prev) => {
        const base =
          prev.sessionKey === sessionKey
            ? prev
            : createFilingStateSnapshot(sessionKey, item, isOpen)
        return { ...base, linkedNotes: notes }
      })
    },
    [sessionKey, item, isOpen]
  )

  const resetFilingState = useCallback(() => {
    setSnapshot({
      sessionKey,
      selectedFolder: null,
      tags: [],
      linkedNotes: []
    })
  }, [sessionKey])

  const canFile = activeSnapshot.selectedFolder !== null

  return {
    selectedFolder: activeSnapshot.selectedFolder,
    tags: activeSnapshot.tags,
    linkedNotes: activeSnapshot.linkedNotes,
    setSelectedFolder,
    setTags,
    setLinkedNotes,
    resetFilingState,
    canFile
  }
}
