/**
 * LinkInput Component
 * Linked-note rows plus a "find or create" search row, on the same icon lane
 * as the task drawer's lists
 */

import { useState, useRef, useEffect, useCallback } from 'react'
import { FileText, X, Loader2, Folder, Plus } from '@/lib/icons'
import { useQuery } from '@tanstack/react-query'
import { useT } from '@memry/i18n/renderer'

import { cn } from '@/lib/utils'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { DRAWER_ROW } from '@/components/tasks/drawer-section'
import type { LinkedNote } from '@/types'

import { useDebouncedValue } from '@/hooks/use-task-filters'
import { searchService } from '@/services/search-service'
import { isTabKey } from '@/lib/keyboard-event-key'

// =============================================================================
// LinkedNoteRow Component
// =============================================================================

interface LinkedNoteRowProps {
  note: LinkedNote
  onRemove: (id: string) => void
}

/** A linked note on the drawer's icon lane; × on hover or focus unlinks it. */
const LinkedNoteRow = ({ note, onRemove }: LinkedNoteRowProps): React.JSX.Element => {
  const { t } = useT('inbox')
  const Icon = note.type === 'folder' ? Folder : FileText

  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA list/listbox pattern on styled rows; native ul/li/select would change layout and behavior
    <div role="listitem" className={cn(DRAWER_ROW, 'group')}>
      {note.emoji ? (
        <NoteIconDisplay
          value={note.emoji}
          badge
          iconColor={note.iconColor}
          badgeClassName="size-[18px] rounded-[5px] text-[11px]"
        />
      ) : (
        <Icon className="size-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1 truncate text-text-primary">{note.title}</span>
      {note.isPending && (
        <span className="shrink-0 text-[11px] leading-4 text-text-tertiary">
          {t('detail.pendingNote')}
        </span>
      )}
      <button
        type="button"
        onClick={() => onRemove(note.id)}
        className="shrink-0 rounded-sm p-0.5 text-text-tertiary opacity-0 transition-opacity hover:text-text-secondary focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100"
        aria-label={t('detail.removeLinkTo', { title: note.title })}
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}

// =============================================================================
// SearchResultItem Component
// =============================================================================

interface SearchResultItemProps {
  note: LinkedNote
  isHighlighted: boolean
  onSelect: (note: LinkedNote) => void
  onMouseEnter: () => void
}

const SearchResultItem = ({
  note,
  isHighlighted,
  onSelect,
  onMouseEnter
}: SearchResultItemProps): React.JSX.Element => {
  const Icon = note.type === 'folder' ? Folder : FileText

  return (
    <button
      type="button"
      onClick={() => onSelect(note)}
      onMouseEnter={onMouseEnter}
      className={cn(
        // The inset (mx-1) comes out of the width: `w-full` plus margins overflowed the list, which then
        // scrolled sideways and on Linux and Windows drew a scrollbar over the one-row list.
        'w-[calc(100%-0.5rem)] flex items-center gap-2 px-3 py-2 mx-1 my-0.5 rounded-sm text-start',
        'transition-colors duration-75',
        isHighlighted ? 'bg-foreground/[0.03]' : 'hover:bg-foreground/[0.03]'
      )}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA list/listbox pattern on styled rows; native ul/li/select would change layout and behavior
      role="option"
      aria-selected={isHighlighted}
    >
      {note.emoji ? (
        <NoteIconDisplay
          value={note.emoji}
          badge
          iconColor={note.iconColor}
          badgeClassName="size-[18px] rounded-[5px] text-[11px]"
        />
      ) : (
        <Icon className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
      )}
      <span className="text-[13px] leading-4 truncate flex-1 text-foreground">{note.title}</span>
    </button>
  )
}

// =============================================================================
// LinkInput Component
// =============================================================================

interface LinkInputProps {
  linkedNotes: LinkedNote[]
  onLinkedNotesChange: (notes: LinkedNote[]) => void
  className?: string
}

export const LinkInput = ({
  linkedNotes,
  onLinkedNotesChange,
  className
}: LinkInputProps): React.JSX.Element => {
  const { t } = useT('inbox')
  const { t: tCommon } = useT('common')
  const [searchQuery, setSearchQuery] = useState('')
  const [isDropdownDismissed, setIsDropdownDismissed] = useState(false)
  const [highlightedIndexState, setHighlightedIndex] = useState(0)

  const inputRef = useRef<HTMLInputElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  // Debounced search query
  const debouncedQuery = useDebouncedValue(searchQuery, 200)

  // Searches the whole vault's index. Electron listed the 50 most recently
  // modified notes and filtered titles here, so an older note was never found
  // and the create row offered a duplicate of it.
  const { data: searchResults = [], isLoading } = useQuery({
    queryKey: ['notes', 'search', 'quick', debouncedQuery],
    queryFn: async () => {
      const query = debouncedQuery.trim()
      if (query.length < 2) return []
      const response = await searchService.quick(query)
      return response.results
        .flatMap((r) =>
          r.metadata.type === 'note'
            ? [
                {
                  id: r.id,
                  title: r.title,
                  type: 'note' as const,
                  emoji: r.metadata.emoji,
                  iconColor: r.metadata.iconColor
                }
              ]
            : []
        )
        .slice(0, 10)
    },
    enabled: debouncedQuery.length >= 2
  })
  // Inside the debounce the typed text has not been searched yet. Electron showed the create row
  // there (`apps/desktop/src/renderer/src/components/inbox-detail/link-input.tsx:131`), so a click
  // on it was lost when the row turned into the spinner, and Enter staged a duplicate of an
  // existing note.
  const isSearching = isLoading || debouncedQuery !== searchQuery

  // Filter out already linked notes
  const availableResults = searchResults.filter(
    (note) => !linkedNotes.find((n) => n.id === note.id)
  )
  const trimmedQuery = searchQuery.trim()
  // Offer creation unless the typed title is already on the board — as a search
  // hit or as a note already staged — so Enter never silently makes a duplicate.
  const canCreateNote =
    !isSearching &&
    trimmedQuery.length >= 2 &&
    !searchResults.some((note) => note.title.toLowerCase() === trimmedQuery.toLowerCase()) &&
    !linkedNotes.some((note) => note.title.toLowerCase() === trimmedQuery.toLowerCase())

  /**
   * The keyboard-navigable list. Create sits *last*, so Enter still links the
   * top match when the query found something — with an empty result list it is
   * index 0 anyway, which is the case where creating is what you meant.
   */
  const options: Array<{ kind: 'create' } | { kind: 'note'; note: LinkedNote }> = [
    ...availableResults.map((note) => ({ kind: 'note' as const, note })),
    ...(canCreateNote ? [{ kind: 'create' as const }] : [])
  ]
  const isDropdownOpen = trimmedQuery.length >= 2 && !isDropdownDismissed
  const highlightedIndex =
    options.length === 0 ? -1 : Math.min(highlightedIndexState, options.length - 1)

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent): void => {
      if (
        containerRef.current &&
        !(e.target instanceof Node && containerRef.current.contains(e.target))
      ) {
        setIsDropdownDismissed(true)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const handleSelectNote = useCallback(
    (note: LinkedNote): void => {
      if (!linkedNotes.find((n) => n.id === note.id)) {
        onLinkedNotesChange([...linkedNotes, note])
      }
      setSearchQuery('')
      setIsDropdownDismissed(false)
      setHighlightedIndex(0)
      inputRef.current?.focus()
    },
    [linkedNotes, onLinkedNotesChange]
  )

  /**
   * Stage a note that does not exist yet. Nothing is written here — a name the
   * user types and then removes must not leave an empty note in the vault, so
   * creation waits for the filing itself.
   */
  const handleCreateNote = useCallback((): void => {
    const title = searchQuery.trim()
    if (!title) return
    onLinkedNotesChange([
      ...linkedNotes,
      { id: `pending:${title}`, title, type: 'note', isPending: true }
    ])
    setSearchQuery('')
    setIsDropdownDismissed(false)
    setHighlightedIndex(0)
    inputRef.current?.focus()
  }, [searchQuery, linkedNotes, onLinkedNotesChange])

  const handleRemoveNote = useCallback(
    (noteId: string): void => {
      onLinkedNotesChange(linkedNotes.filter((n) => n.id !== noteId))
    },
    [linkedNotes, onLinkedNotesChange]
  )

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    setSearchQuery(e.target.value)
    setHighlightedIndex(0)
    setIsDropdownDismissed(false)
  }

  const handleInputFocus = (): void => {
    if (searchQuery.trim().length >= 2) {
      setIsDropdownDismissed(false)
    }
  }

  const activateOption = (index: number): void => {
    const option = options[index]
    if (!option) return
    if (option.kind === 'create') {
      handleCreateNote()
      return
    }
    handleSelectNote(option.note)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (!isDropdownOpen || options.length === 0) {
      if (e.key === 'Escape') {
        setSearchQuery('')
        inputRef.current?.blur()
      }
      return
    }

    switch (isTabKey(e) ? 'Tab' : e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setHighlightedIndex((prev) => (prev < options.length - 1 ? prev + 1 : 0))
        break
      case 'ArrowUp':
        e.preventDefault()
        setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : options.length - 1))
        break
      case 'Enter':
        e.preventDefault()
        activateOption(highlightedIndex)
        break
      case 'Escape':
        e.preventDefault()
        setIsDropdownDismissed(true)
        setSearchQuery('')
        setHighlightedIndex(0)
        break
      case 'Tab':
        if (highlightedIndex >= 0 && highlightedIndex < options.length) {
          e.preventDefault()
          activateOption(highlightedIndex)
        }
        break
    }
  }

  return (
    <div ref={containerRef} className={cn('flex flex-col gap-0.5', className)}>
      {linkedNotes.length > 0 && (
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA list/listbox pattern on styled rows; native ul/li/select would change layout and behavior
        <div className="flex flex-col gap-0.5" role="list" aria-label={t('detail.linkedNotesAria')}>
          {linkedNotes.map((note) => (
            <LinkedNoteRow key={note.id} note={note} onRemove={handleRemoveNote} />
          ))}
        </div>
      )}

      {/* The search is the list's last row: a + on the icon lane and a bare
          input, so it reads as "add another" rather than a boxed field. */}
      <div className="relative">
        <div className={cn(DRAWER_ROW, 'cursor-text focus-within:bg-surface-active/60')}>
          <Plus className="size-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            placeholder={t('detail.linkOrCreateNotePlaceholder')}
            value={searchQuery}
            onChange={handleInputChange}
            onFocus={handleInputFocus}
            onKeyDown={handleKeyDown}
            aria-label={t('detail.searchNotesAria')}
            aria-controls="link-input-listbox"
            aria-expanded={isDropdownOpen}
            aria-haspopup="listbox"
            aria-autocomplete="list"
            autoComplete="off"
            className="min-w-0 flex-1 border-0 bg-transparent p-0 text-text-primary placeholder:text-text-tertiary outline-none focus:outline-none"
          />
        </div>

        {/* Dropdown Results */}
        {isDropdownOpen && (
          <div
            ref={dropdownRef}
            className="absolute z-50 start-[26px] end-0 mt-1 p-0 rounded-md border border-border bg-popover shadow-[0_8px_24px_rgba(0,0,0,0.25)] max-h-48 overflow-y-auto"
            id="link-input-listbox"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA list/listbox pattern on styled rows; native ul/li/select would change layout and behavior
            role="listbox"
          >
            {isSearching ? (
              <div className="flex items-center gap-2 px-3 py-2">
                <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                <span className="text-xs text-muted-foreground">{tCommon('state.searching')}</span>
              </div>
            ) : options.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-3">
                {searchResults.length > 0 ? t('empty.allMatchesLinked') : t('empty.noNotes')}
              </p>
            ) : (
              options.map((option, index) =>
                option.kind === 'create' ? (
                  <button
                    key="create"
                    type="button"
                    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA list/listbox pattern on styled rows; native ul/li/select would change layout and behavior
                    role="option"
                    aria-selected={index === highlightedIndex}
                    data-testid="link-input-create-note"
                    onClick={handleCreateNote}
                    onMouseEnter={() => setHighlightedIndex(index)}
                    className={cn(
                      'w-full flex items-center gap-2.5 px-3 py-2 text-start transition-colors',
                      index === highlightedIndex ? 'bg-muted/60' : 'hover:bg-muted/40'
                    )}
                  >
                    <Plus className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
                    <span className="text-[13px] leading-4 truncate flex-1 text-foreground">
                      {t('detail.createNote', { title: trimmedQuery })}
                    </span>
                  </button>
                ) : (
                  <SearchResultItem
                    key={option.note.id}
                    note={option.note}
                    isHighlighted={index === highlightedIndex}
                    onSelect={handleSelectNote}
                    onMouseEnter={() => setHighlightedIndex(index)}
                  />
                )
              )
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export default LinkInput
