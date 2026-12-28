import { useMemo, useRef, useState } from 'react'
import { Search, Folder, Check, ChevronRight, ChevronDown, Plus } from '@/lib/icons'

import { Input } from '@/components/ui/input'
import { useSearchScrollReset } from '@/components/tasks/virtual-picker-utils'
import { cn } from '@/lib/utils'
import type { Folder as FolderType } from '@/types'
import { useT } from '@memry/i18n/renderer'
import {
  FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD,
  FolderItem,
  VirtualizedFolderRows,
  handleStaticListboxKeyDown,
  type AIFolderType
} from './folder-selector-virtual-list'

export { FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD }

interface FolderSectionProps {
  title: string
  folders: AIFolderType[]
  selectedId: string | null
  scrollRef: React.RefObject<HTMLDivElement | null>
  onSelect: (folder: FolderType) => void
}

const FolderSection = ({
  title,
  folders,
  selectedId,
  scrollRef,
  onSelect
}: FolderSectionProps): React.JSX.Element | null => {
  if (folders.length === 0) return null

  const isVirtualized = folders.length > FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD

  return (
    <div className="space-y-1">
      <h4 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70 px-1">
        {title}
      </h4>
      <div
        className="space-y-0.5"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom rich-row popup list; native select/datalist cannot render these rows
        role="listbox"
        tabIndex={-1}
        aria-label={title}
        onKeyDown={isVirtualized ? undefined : handleStaticListboxKeyDown}
      >
        {isVirtualized ? (
          <VirtualizedFolderRows
            folders={folders}
            selectedId={selectedId}
            searchQuery=""
            scrollRef={scrollRef}
            resetScrollOnMount={false}
            onSelect={onSelect}
          />
        ) : (
          folders.map((folder) => (
            <FolderItem
              key={folder.id}
              folder={folder}
              isSelected={selectedId === folder.id}
              onSelect={onSelect}
            />
          ))
        )}
      </div>
    </div>
  )
}

interface FolderSelectorProps {
  folders: FolderType[]
  suggestedFolders: AIFolderType[]
  recentFolders: AIFolderType[]
  selectedFolder: FolderType | null
  onSelect: (folder: FolderType) => void
}

const FolderSelector = ({
  folders,
  suggestedFolders,
  recentFolders,
  selectedFolder,
  onSelect
}: FolderSelectorProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('inbox')
  const [searchQuery, setSearchQuery] = useState('')
  const [isAllExpanded, setIsAllExpanded] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const createOptionRef = useRef<HTMLDivElement>(null)

  const trimmedSearch = searchQuery.trim()

  const filteredFolders = useMemo(() => {
    if (!trimmedSearch) return folders
    const query = trimmedSearch.toLowerCase()
    return folders.filter(
      (folder) =>
        folder.name.toLowerCase().includes(query) || folder.path.toLowerCase().includes(query)
    )
  }, [folders, trimmedSearch])

  const isSearching = trimmedSearch.length > 0
  const isSearchVirtualized =
    isSearching && filteredFolders.length > FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD
  const isAllVirtualized =
    !isSearching && isAllExpanded && folders.length > FOLDER_SELECTOR_VIRTUALIZE_THRESHOLD

  const resetSearchScrollOnMount = useSearchScrollReset(scrollRef, searchQuery, isSearchVirtualized)

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    setSearchQuery(e.target.value)
  }

  const handleToggleAll = (): void => {
    setIsAllExpanded((prev) => !prev)
  }

  const handleSelectNewFolder = (): void => {
    const newFolder: FolderType = {
      id: trimmedSearch,
      name: trimmedSearch.split('/').pop() || trimmedSearch,
      path: trimmedSearch
    }
    onSelect(newFolder)
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-medium text-foreground">
          {tPhaseF('phaseF.componentsFilingFolderSelector.chooseFolder')}
        </h3>
        <span className="text-red-500">*</span>
      </div>

      {selectedFolder && (
        <div
          className={cn(
            'flex items-center gap-2 px-3 py-2 rounded-md',
            'bg-primary/10 border border-primary/20',
            'animate-in fade-in-0 duration-[var(--duration-fast)]',
            'motion-reduce:animate-none'
          )}
        >
          <Folder className="size-4 text-primary" aria-hidden="true" />
          <span className="text-sm font-medium text-primary">{selectedFolder.path}</span>
          <Check className="size-4 text-primary ms-auto" aria-hidden="true" />
        </div>
      )}

      <div className="relative">
        <Search
          className="absolute start-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="text"
          placeholder={tPhaseF('phaseF.componentsFilingFolderSelector.searchFolders')}
          value={searchQuery}
          onChange={handleSearchChange}
          className="ps-9"
          aria-label={tPhaseF('phaseF.componentsFilingFolderSelector.searchFolders2')}
        />
      </div>

      <div ref={scrollRef} className="space-y-4 max-h-[280px] overflow-y-auto">
        {isSearching ? (
          <div
            className="space-y-0.5"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom rich-row popup list; native select/datalist cannot render these rows
            role="listbox"
            tabIndex={-1}
            aria-label={tPhaseF('phaseF.componentsFilingFolderSelector.searchResults')}
            onKeyDown={isSearchVirtualized ? undefined : handleStaticListboxKeyDown}
          >
            {isSearchVirtualized ? (
              <VirtualizedFolderRows
                folders={filteredFolders}
                selectedId={selectedFolder?.id ?? null}
                searchQuery={searchQuery}
                scrollRef={scrollRef}
                resetScrollOnMount={resetSearchScrollOnMount}
                onSelect={onSelect}
                footerOptionRef={createOptionRef}
                hasFooterOption={Boolean(trimmedSearch)}
              />
            ) : filteredFolders.length > 0 ? (
              filteredFolders.map((folder) => (
                <FolderItem
                  key={folder.id}
                  folder={folder}
                  isSelected={selectedFolder?.id === folder.id}
                  onSelect={onSelect}
                />
              ))
            ) : null}

            {trimmedSearch && (
              <div
                ref={createOptionRef}
                className={cn(
                  'flex items-center gap-2 px-3 py-2 rounded-md cursor-pointer',
                  'transition-all duration-[var(--duration-instant)] ease-[var(--ease-out)]',
                  selectedFolder?.path === trimmedSearch
                    ? 'bg-primary text-primary-foreground'
                    : 'hover:bg-muted border border-dashed border-muted-foreground/30'
                )}
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- row of a custom rich-row listbox; native option cannot render the content
                role="option"
                aria-selected={selectedFolder?.path === trimmedSearch}
                aria-setsize={isSearchVirtualized ? filteredFolders.length + 1 : undefined}
                aria-posinset={isSearchVirtualized ? filteredFolders.length + 1 : undefined}
                tabIndex={0}
                onClick={handleSelectNewFolder}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    handleSelectNewFolder()
                  }
                }}
              >
                <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-sm">
                  {tPhaseF('phaseF.componentsFilingFolderSelector.create')}
                  <span className="font-medium">{trimmedSearch}</span>"
                </span>
                {selectedFolder?.path === trimmedSearch && (
                  <Check className="size-4 shrink-0" aria-hidden="true" />
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            <FolderSection
              title={tPhaseF('phaseF.componentsFilingFolderSelector.suggested')}
              folders={suggestedFolders}
              selectedId={selectedFolder?.id || null}
              scrollRef={scrollRef}
              onSelect={onSelect}
            />

            <FolderSection
              title={tPhaseF('phaseF.componentsFilingFolderSelector.recent')}
              folders={recentFolders}
              selectedId={selectedFolder?.id || null}
              scrollRef={scrollRef}
              onSelect={onSelect}
            />

            <div className="space-y-1">
              <button
                type="button"
                onClick={handleToggleAll}
                className={cn(
                  'flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1',
                  'text-muted-foreground/70 hover:text-muted-foreground',
                  'transition-colors duration-[var(--duration-instant)]'
                )}
                aria-expanded={isAllExpanded}
              >
                {isAllExpanded ? (
                  <ChevronDown className="size-3" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3" aria-hidden="true" />
                )}

                {tPhaseF('phaseF.componentsFilingFolderSelector.allFolders')}
              </button>
              {isAllExpanded && (
                <div
                  className="space-y-0.5"
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom rich-row popup list; native select/datalist cannot render these rows
                  role="listbox"
                  tabIndex={-1}
                  aria-label={tPhaseF('phaseF.componentsFilingFolderSelector.allFolders2')}
                  onKeyDown={isAllVirtualized ? undefined : handleStaticListboxKeyDown}
                >
                  {isAllVirtualized ? (
                    <VirtualizedFolderRows
                      folders={folders}
                      selectedId={selectedFolder?.id ?? null}
                      searchQuery=""
                      scrollRef={scrollRef}
                      resetScrollOnMount={false}
                      onSelect={onSelect}
                    />
                  ) : (
                    folders.map((folder) => (
                      <FolderItem
                        key={folder.id}
                        folder={folder}
                        isSelected={selectedFolder?.id === folder.id}
                        onSelect={onSelect}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export { FolderSelector }
