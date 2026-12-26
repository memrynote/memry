import { useDeferredValue, useState, useRef, useEffect } from 'react'
import { Search, FileText, Folder, Link2, X, Loader2 } from '@/lib/icons'

import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { LinkedNote } from '@/types'
import { createLogger } from '@/lib/logger'
import { useT } from '@memry/i18n/renderer'
import { notesService } from '@/services/notes-service'

const log = createLogger('Component:LinkSearch')

interface LinkedItemProps {
  note: LinkedNote
  onRemove: (id: string) => void
}

const LinkedItem = ({ note, onRemove }: LinkedItemProps): React.JSX.Element => {
  const { t } = useT('inbox')
  const handleRemove = (): void => {
    onRemove(note.id)
  }

  const Icon = note.type === 'folder' ? Folder : FileText

  return (
    <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--muted)]/50 group">
      <Link2 className="size-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
      <Icon className="size-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
      <span className="flex-1 text-sm truncate">{note.title}</span>
      <button
        type="button"
        onClick={handleRemove}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring p-0.5 hover:bg-[var(--muted)] rounded transition-opacity"
        aria-label={t('detail.removeLinkTo', { title: note.title })}
      >
        <X className="size-3.5 text-[var(--muted-foreground)]" aria-hidden="true" />
      </button>
    </div>
  )
}

interface SearchResultProps {
  note: LinkedNote
  onSelect: (note: LinkedNote) => void
  isHighlighted: boolean
}

const SearchResult = ({ note, onSelect, isHighlighted }: SearchResultProps): React.JSX.Element => {
  const handleClick = (): void => {
    onSelect(note)
  }

  const Icon = note.type === 'folder' ? Folder : FileText

  return (
    <div
      className={cn(
        'flex items-center gap-2 px-3 py-2 cursor-pointer transition-colors',
        isHighlighted ? 'bg-[var(--muted)]' : 'hover:bg-[var(--muted)]/50'
      )}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handleClick()
        }
      }}
      tabIndex={0}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- row of a custom rich-row listbox; native option cannot render the content
      role="option"
      aria-selected={isHighlighted}
    >
      <Icon className="size-4 text-[var(--muted-foreground)]" aria-hidden="true" />
      <span className="text-sm">{note.title}</span>
    </div>
  )
}

interface LinkSearchProps {
  linkedNotes: LinkedNote[]
  onLinkedNotesChange: (notes: LinkedNote[]) => void
}

const LinkSearch = ({ linkedNotes, onLinkedNotesChange }: LinkSearchProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('inbox')
  const [searchQuery, setSearchQuery] = useState('')
  const [isDropdownOpen, setIsDropdownOpen] = useState(false)
  const [requestedHighlightedIndex, setRequestedHighlightedIndex] = useState(0)
  const [searchResults, setSearchResults] = useState<LinkedNote[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)

  // Debounced search query
  const deferredQuery = useDeferredValue(searchQuery)

  // Search notes when query changes
  useEffect(() => {
    let cancelled = false

    const searchNotes = async (): Promise<void> => {
      if (!deferredQuery.trim()) {
        return
      }

      setIsSearching(true)
      try {
        const response = await notesService.list({
          limit: 50,
          sortBy: 'modified',
          sortOrder: 'desc'
        })
        const query = deferredQuery.trim().toLowerCase()
        const linkedIds = new Set(linkedNotes.map((n) => n.id))
        const notes: LinkedNote[] = response.notes
          .filter((r) => r.title.toLowerCase().includes(query) && !linkedIds.has(r.id))
          .slice(0, 10)
          .map((r) => ({
            id: r.id,
            title: r.title,
            type: 'note' as const
          }))
        if (!cancelled) {
          setSearchResults(notes)
        }
      } catch (error) {
        log.error('Error searching notes', error)
        if (!cancelled) {
          setSearchResults([])
        }
      } finally {
        if (!cancelled) {
          setIsSearching(false)
        }
      }
    }

    void searchNotes()
    return () => {
      cancelled = true
    }
  }, [deferredQuery, linkedNotes])

  // Filtered notes are now just the search results
  const filteredNotes = deferredQuery.trim() ? searchResults : []
  const highlightedIndex =
    filteredNotes.length === 0
      ? -1
      : Math.min(Math.max(requestedHighlightedIndex, 0), filteredNotes.length - 1)

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent): void => {
      if (
        dropdownRef.current &&
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DOM event.target is typed EventTarget; mousedown on document always targets a Node
        !dropdownRef.current.contains(e.target as Node) &&
        inputRef.current &&
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DOM event.target is typed EventTarget; mousedown on document always targets a Node
        !inputRef.current.contains(e.target as Node)
      ) {
        setIsDropdownOpen(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    setSearchQuery(e.target.value)
    setRequestedHighlightedIndex(0)
    setIsDropdownOpen(true)
  }

  const handleInputFocus = (): void => {
    if (searchQuery.trim()) {
      setIsDropdownOpen(true)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (!isDropdownOpen || filteredNotes.length === 0) return

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setRequestedHighlightedIndex((prev) => (prev < filteredNotes.length - 1 ? prev + 1 : prev))
        break
      case 'ArrowUp':
        e.preventDefault()
        setRequestedHighlightedIndex((prev) => (prev > 0 ? prev - 1 : prev))
        break
      case 'Enter':
        e.preventDefault()
        if (filteredNotes[highlightedIndex]) {
          handleSelectNote(filteredNotes[highlightedIndex])
        }
        break
      case 'Escape':
        setIsDropdownOpen(false)
        break
    }
  }

  const handleSelectNote = (note: LinkedNote): void => {
    onLinkedNotesChange([...linkedNotes, note])
    setSearchQuery('')
    setRequestedHighlightedIndex(0)
    setIsDropdownOpen(false)
    inputRef.current?.focus()
  }

  const handleRemoveNote = (id: string): void => {
    onLinkedNotesChange(linkedNotes.filter((note) => note.id !== id))
  }

  return (
    <div className="space-y-3">
      {/* Section Label */}
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium text-[var(--foreground)]">
          {tPhaseF('phaseF.componentsFilingLinkSearch.linkTo')}
        </h3>
        <span className="text-xs text-[var(--muted-foreground)]">
          ({tPhaseF('phaseF.componentsFilingLinkSearch.optional')}
        </span>
      </div>

      {/* Search Input */}
      <div className="relative">
        <Search
          className="absolute start-3 top-1/2 -translate-y-1/2 size-4 text-[var(--muted-foreground)]"
          aria-hidden="true"
        />
        <Input
          ref={inputRef}
          type="text"
          placeholder={tPhaseF('phaseF.componentsFilingLinkSearch.searchNotesToLink')}
          value={searchQuery}
          onChange={handleInputChange}
          onFocus={handleInputFocus}
          onKeyDown={handleKeyDown}
          className="ps-9"
          aria-label={tPhaseF('phaseF.componentsFilingLinkSearch.searchNotesToLink2')}
          aria-expanded={isDropdownOpen}
          aria-haspopup="listbox"
        />

        {/* Dropdown Results */}
        {isDropdownOpen && filteredNotes.length > 0 && (
          <div
            ref={dropdownRef}
            className="absolute top-full start-0 end-0 mt-1 py-1 bg-[var(--background)] border border-[var(--border)] rounded-md shadow-lg z-10 max-h-48 overflow-y-auto"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom rich-row popup list; native select/datalist cannot render these rows
            role="listbox"
          >
            {filteredNotes.map((note, index) => (
              <SearchResult
                key={note.id}
                note={note}
                onSelect={handleSelectNote}
                isHighlighted={index === highlightedIndex}
              />
            ))}
          </div>
        )}

        {/* Loading indicator */}
        {isDropdownOpen && isSearching && (
          <div className="absolute top-full start-0 end-0 mt-1 py-2 px-3 bg-[var(--background)] border border-[var(--border)] rounded-md shadow-lg z-10 flex items-center gap-2">
            <Loader2 className="size-4 animate-spin text-[var(--muted-foreground)]" />
            <p className="text-sm text-[var(--muted-foreground)]">
              {tPhaseF('phaseF.componentsFilingLinkSearch.searching')}
            </p>
          </div>
        )}

        {/* No results message */}
        {isDropdownOpen && searchQuery.trim() && !isSearching && filteredNotes.length === 0 && (
          <div className="absolute top-full start-0 end-0 mt-1 py-2 px-3 bg-[var(--background)] border border-[var(--border)] rounded-md shadow-lg z-10">
            <p className="text-sm text-[var(--muted-foreground)]">
              {tPhaseF('phaseF.componentsFilingLinkSearch.noNotesFound')}
            </p>
          </div>
        )}
      </div>

      {/* Linked Notes List */}
      {linkedNotes.length > 0 ? (
        <div
          className="space-y-1"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- list wrapper with custom row components; native ul would change the layout
          role="list"
          aria-label={tPhaseF('phaseF.componentsFilingLinkSearch.linkedNotes')}
        >
          {linkedNotes.map((note) => (
            <LinkedItem key={note.id} note={note} onRemove={handleRemoveNote} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-[var(--muted-foreground)]/70 italic">
          {tPhaseF('phaseF.componentsFilingLinkSearch.noLinksAdded')}
        </p>
      )}
    </div>
  )
}

export { LinkSearch }
