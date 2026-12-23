/**
 * TagAutocomplete Component
 * Inline tag input with dropdown showing AI suggestions, matching tags, and create option.
 */

import { foldTag } from '@memry/shared/tag-fold'
import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { Hash, Plus, X } from '@/lib/icons'

import { cn } from '@/lib/utils'
import { useAllTags } from '@/hooks/use-all-tags'
import { useTags } from '@/hooks/use-tags'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { COLOR_NAMES, getTagColors, tagLabelColor } from '@/components/note/tags-row/tag-colors'
import { useT } from '@memry/i18n/renderer'
import { isTabKey } from '@/lib/keyboard-event-key'

function getColorForTag(tagName: string): string {
  // Case-insensitive: #Work and #work fall back to the same color
  const name = foldTag(tagName)
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash)
  }
  return COLOR_NAMES[Math.abs(hash) % COLOR_NAMES.length]
}

// =============================================================================
// TagPill — inline pill for selected tags
// =============================================================================

const TagPill = ({
  tag,
  color,
  icon,
  onRemove,
  removeLabel
}: {
  tag: string
  color?: string
  icon?: string | null
  /** Row variant only: shows a remove button on hover/focus. */
  onRemove?: () => void
  removeLabel?: string
}): React.JSX.Element => {
  const colors = getTagColors(color ?? '', tag)

  return (
    <li
      className={cn(
        'group/tag inline-flex items-center gap-1 tag-pill-enter motion-reduce:animate-none',
        onRemove
          ? 'h-5 rounded-[5px] ps-[7px] pe-[7px] text-[12px] font-medium leading-4 focus-within:pe-[3px] hover:pe-[3px]'
          : 'rounded-[10px] py-0.5 px-2 text-[11px] leading-3.5'
      )}
      style={{ backgroundColor: `${colors.text}15`, color: tagLabelColor(colors.text) }}
    >
      {icon ? <NoteIconDisplay value={icon} className="size-3 text-[11px] leading-none" /> : null}
      {tag}
      {onRemove && (
        // Collapsed to zero width until the pill is hovered or the button is
        // focused, so keyboard users can still reach it.
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onRemove()
          }}
          aria-label={removeLabel}
          className="flex size-0 items-center justify-center overflow-hidden rounded-[3px] opacity-0 transition-opacity hover:bg-current/15 focus-visible:size-3.5 focus-visible:opacity-100 focus-visible:outline-none group-hover/tag:size-3.5 group-hover/tag:opacity-100"
        >
          <X className="size-2.5" aria-hidden="true" />
        </button>
      )}
    </li>
  )
}

// =============================================================================
// TagAutocomplete Component
// =============================================================================

interface TagAutocompleteProps {
  tags: string[]
  onTagsChange: (tags: string[]) => void
  placeholder?: string
  showSections?: boolean
  maxSuggestions?: number
  autoFocus?: boolean
  aiSuggestedTags?: string[]
  className?: string
  dropdownPlacement?: 'top' | 'bottom'
  /**
   * `field` (default): labelled section with a bordered input box.
   * `row`: the task drawer's label-less property row. A `#` icon on the drawer's
   * icon lane, removable pills, and a `+` that opens the input in place.
   */
  variant?: 'field' | 'row'
}

const LISTBOX_ID = 'tag-autocomplete-listbox'
const NO_SUGGESTED_TAGS: string[] = []

export const TagAutocomplete = ({
  tags,
  onTagsChange,
  placeholder = 'Add tags...',
  showSections: _showSections = true,
  maxSuggestions = 8,
  autoFocus = false,
  aiSuggestedTags = NO_SUGGESTED_TAGS,
  className,
  dropdownPlacement = 'bottom',
  variant = 'field'
}: TagAutocompleteProps): React.JSX.Element => {
  const { t: tPhaseF } = useT('inbox')
  const [inputValue, setInputValue] = useState('')
  const [isDropdownOpen, setIsDropdownOpen] = useState(false)
  const [requestedHighlightedIndex, setRequestedHighlightedIndex] = useState(0)
  const [isFocused, setIsFocused] = useState(false)

  const inputRef = useRef<HTMLInputElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const { searchTags, getPopularTags, getChildTags } = useAllTags()
  const { tags: tagDefs } = useTags()

  // Saved color + icon per tag name, so suggestions and selected pills reflect
  // the user's chosen color/icon rather than a hashed default.
  const metaByName = useMemo(() => new Map(tagDefs.map((d) => [foldTag(d.name), d])), [tagDefs])

  const trimmedInput = inputValue.trim()

  const hierarchyContext = useMemo(() => {
    const lastSlash = trimmedInput.lastIndexOf('/')
    if (lastSlash === -1) return null
    return {
      prefix: trimmedInput.slice(0, lastSlash),
      leafQuery: trimmedInput.slice(lastSlash + 1)
    }
  }, [trimmedInput])

  const hasTagCi = useCallback(
    (name: string) => tags.some((t) => foldTag(t) === foldTag(name)),
    [tags]
  )

  const availableAiTags = useMemo(
    () => aiSuggestedTags.filter((t) => !hasTagCi(t)),
    [aiSuggestedTags, hasTagCi]
  )

  const matchingTags = useMemo(() => {
    if (!trimmedInput) return []
    if (hierarchyContext) {
      return getChildTags(hierarchyContext.prefix, hierarchyContext.leafQuery || undefined).filter(
        (t) => !hasTagCi(t.name)
      )
    }
    return searchTags(trimmedInput).filter((t) => !hasTagCi(t.name))
  }, [trimmedInput, hierarchyContext, searchTags, getChildTags, hasTagCi])

  const popularTags = useMemo(
    () => getPopularTags(maxSuggestions).filter((t) => !hasTagCi(t.name)),
    [getPopularTags, maxSuggestions, hasTagCi]
  )

  const exactMatchExists = useMemo(
    () =>
      trimmedInput
        ? hasTagCi(trimmedInput) ||
          matchingTags.some((t) => foldTag(t.name) === foldTag(trimmedInput))
        : true,
    [trimmedInput, hasTagCi, matchingTags]
  )

  // Build flat list for keyboard navigation
  const flatItems = useMemo(() => {
    const items: Array<{
      type: 'ai' | 'match' | 'popular' | 'create'
      value: string
      count?: number
    }> = []

    if (!trimmedInput && availableAiTags.length > 0) {
      availableAiTags.slice(0, 2).forEach((t) => items.push({ type: 'ai', value: t }))
    }

    if (trimmedInput) {
      matchingTags
        .slice(0, maxSuggestions)
        .forEach((t) => items.push({ type: 'match', value: t.name, count: t.count }))
    } else {
      popularTags
        .slice(0, 5)
        .forEach((t) => items.push({ type: 'popular', value: t.name, count: t.count }))
    }

    if (trimmedInput && !exactMatchExists) {
      items.push({ type: 'create', value: trimmedInput })
    }

    return items
  }, [trimmedInput, availableAiTags, matchingTags, popularTags, maxSuggestions, exactMatchExists])

  const highlightedIndex =
    flatItems.length === 0
      ? -1
      : Math.min(Math.max(requestedHighlightedIndex, 0), flatItems.length - 1)

  // Close on click outside
  useEffect(() => {
    const handler = (e: MouseEvent): void => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- DOM event.target is typed EventTarget; mousedown on document always targets a Node
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  useEffect(() => {
    if (!autoFocus) return undefined

    const focusTimeout = setTimeout(() => inputRef.current?.focus(), 100)
    return () => clearTimeout(focusTimeout)
  }, [autoFocus])

  const addTag = useCallback(
    (tag: string): void => {
      const trimmed = tag.trim()
      if (trimmed && !tags.some((t) => foldTag(t) === foldTag(trimmed))) {
        onTagsChange([...tags, trimmed])
      }
      setInputValue('')
      setRequestedHighlightedIndex(0)
      inputRef.current?.focus()
    },
    [tags, onTagsChange]
  )

  const removeTag = useCallback(
    (tag: string): void => {
      onTagsChange(tags.filter((t) => t !== tag))
    },
    [tags, onTagsChange]
  )

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const value = e.target.value

    // Space or comma creates tag
    if (value.endsWith(' ') || value.includes(',')) {
      const tagToAdd = value.replace(',', '').trim()
      if (tagToAdd) {
        addTag(tagToAdd)
      }
      return
    }

    setInputValue(value)
    setRequestedHighlightedIndex(0)
    if (!isDropdownOpen) setIsDropdownOpen(true)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    // Escape closes dropdown first, then lets panel handle it
    if (e.key === 'Escape') {
      if (isDropdownOpen) {
        e.preventDefault()
        e.stopPropagation()
        setIsDropdownOpen(false)
        return
      }
      return
    }

    if (isDropdownOpen && flatItems.length > 0) {
      switch (isTabKey(e) ? 'Tab' : e.key) {
        case 'ArrowDown':
          e.preventDefault()
          setRequestedHighlightedIndex((prev) => (prev < flatItems.length - 1 ? prev + 1 : 0))
          return
        case 'ArrowUp':
          e.preventDefault()
          setRequestedHighlightedIndex((prev) => (prev > 0 ? prev - 1 : flatItems.length - 1))
          return
        case 'Enter':
          e.preventDefault()
          if (highlightedIndex >= 0 && highlightedIndex < flatItems.length) {
            addTag(flatItems[highlightedIndex].value)
          } else if (trimmedInput) {
            addTag(trimmedInput)
          }
          return
        case 'Tab':
          if (highlightedIndex >= 0 && highlightedIndex < flatItems.length) {
            e.preventDefault()
            addTag(flatItems[highlightedIndex].value)
          }
          return
      }
    }

    if (e.key === 'Enter' && trimmedInput) {
      e.preventDefault()
      addTag(trimmedInput)
    } else if (e.key === 'Backspace' && !inputValue && tags.length > 0) {
      removeTag(tags[tags.length - 1])
    }
  }

  // Render helpers for dropdown sections
  const renderAiSection = (): React.JSX.Element | null => {
    if (trimmedInput || availableAiTags.length === 0) return null
    const aiItems = availableAiTags.slice(0, 2)
    const startIdx = 0

    return (
      <div className="flex flex-col py-1">
        <div className="flex items-center py-0.5 px-2">
          <span className="text-[11px] [letter-spacing:0.05em] uppercase text-text-tertiary font-medium leading-3.5">
            {tPhaseF('phaseF.componentsFilingTagAutocomplete.suggested')}
          </span>
        </div>
        {aiItems.map((tag, i) => {
          const idx = startIdx + i
          return (
            <button
              key={tag}
              type="button"
              onClick={() => addTag(tag)}
              onMouseEnter={() => setRequestedHighlightedIndex(idx)}
              className={cn(
                'flex items-center gap-2 rounded-sm py-2 px-3 mx-1 my-0.5 text-start transition-colors',
                highlightedIndex === idx ? 'bg-[var(--tint)]/[0.03]' : 'hover:bg-foreground/[0.03]'
              )}
            >
              <span className="inline-flex items-center rounded-[10px] py-0.5 px-2 bg-[var(--tint)]/[0.08] text-[var(--tint)] text-[11px] leading-3.5">
                {tag}
              </span>
              <span className="text-[10px] leading-3 text-[var(--tint)]/40">
                {tPhaseF('phaseF.componentsFilingTagAutocomplete.ai')}
              </span>
            </button>
          )
        })}
      </div>
    )
  }

  const renderMatchingSection = (): React.JSX.Element | null => {
    const aiCount = !trimmedInput ? availableAiTags.slice(0, 2).length : 0
    const itemsToShow = trimmedInput
      ? matchingTags.slice(0, maxSuggestions)
      : popularTags.slice(0, 5)
    if (itemsToShow.length === 0) return null

    const sectionLabel = hierarchyContext
      ? `Sub-tags of ${hierarchyContext.prefix}`
      : trimmedInput
        ? 'Matching'
        : 'Popular'

    return (
      <div className={cn('flex flex-col py-1', aiCount > 0 && 'border-t border-border/40')}>
        <div className="flex items-center py-0.5 px-2">
          <span className="text-[11px] [letter-spacing:0.05em] uppercase text-text-tertiary font-medium leading-3.5">
            {sectionLabel}
          </span>
        </div>
        {itemsToShow.map((tag, i) => {
          const idx = aiCount + i
          const colors = getTagColors(tag.color ?? '', tag.name)
          const icon = metaByName.get(foldTag(tag.name))?.icon
          return (
            <button
              key={tag.name}
              type="button"
              onClick={() => addTag(tag.name)}
              onMouseEnter={() => setRequestedHighlightedIndex(idx)}
              className={cn(
                'flex items-center gap-2 rounded-sm py-2 px-3 mx-1 my-0.5 text-start transition-colors',
                highlightedIndex === idx ? 'bg-foreground/[0.03]' : 'hover:bg-foreground/[0.03]'
              )}
            >
              <span
                className="inline-flex items-center gap-1 rounded-[10px] py-0.5 px-2 text-[11px] leading-3.5"
                style={{ backgroundColor: `${colors.text}15`, color: tagLabelColor(colors.text) }}
              >
                {icon ? (
                  <NoteIconDisplay value={icon} className="size-3 text-[11px] leading-none" />
                ) : null}
                {tag.name}
              </span>
            </button>
          )
        })}
      </div>
    )
  }

  const renderCreateFooter = (): React.JSX.Element | null => {
    if (!trimmedInput || exactMatchExists) return null
    const colors = getTagColors(getColorForTag(trimmedInput))
    const idx = flatItems.length - 1

    return (
      <button
        type="button"
        onClick={() => addTag(trimmedInput)}
        onMouseEnter={() => setRequestedHighlightedIndex(idx)}
        className={cn(
          'flex items-center w-full py-2 px-3 gap-1.5 border-t border-border/40 text-start transition-colors',
          highlightedIndex === idx ? 'bg-foreground/[0.03]' : 'hover:bg-foreground/[0.03]'
        )}
      >
        <Plus className="size-3 text-muted-foreground/30" aria-hidden="true" />
        <span className="text-[11px] leading-3.5 text-muted-foreground/30">
          {tPhaseF('phaseF.componentsFilingTagAutocomplete.create')}
        </span>
        <span
          className="inline-flex items-center rounded-md py-px px-1.5 text-[11px] leading-3.5"
          style={{ backgroundColor: `${colors.text}15`, color: tagLabelColor(colors.text) }}
        >
          {trimmedInput}
        </span>
      </button>
    )
  }

  const showDropdown = isDropdownOpen && flatItems.length > 0

  const renderInput = (inputClassName: string, inputPlaceholder: string): React.JSX.Element => (
    <input
      ref={inputRef}
      type="text"
      placeholder={tags.length === 0 ? inputPlaceholder : ''}
      value={inputValue}
      onChange={handleInputChange}
      onKeyDown={handleKeyDown}
      onFocus={() => {
        setIsDropdownOpen(true)
        setIsFocused(true)
      }}
      onBlur={() => {
        setIsFocused(false)
        setTimeout(() => setIsDropdownOpen(false), 150)
      }}
      role="combobox"
      aria-label={tPhaseF('phaseF.componentsFilingTagAutocomplete.addTags')}
      aria-expanded={isDropdownOpen}
      aria-haspopup="listbox"
      aria-controls={LISTBOX_ID}
      aria-autocomplete="list"
      autoComplete="off"
      className={inputClassName}
    />
  )

  const renderDropdown = (positionClassName: string): React.JSX.Element | null =>
    showDropdown ? (
      <div
        ref={dropdownRef}
        id={LISTBOX_ID}
        className={cn(
          'absolute z-50 p-0 rounded-md border border-border bg-popover shadow-[0_8px_24px_rgba(0,0,0,0.25)] max-h-64 overflow-x-hidden overflow-y-auto',
          positionClassName,
          dropdownPlacement === 'top' ? 'bottom-full mb-1' : 'mt-1'
        )}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom rich-row popup list; native select/datalist cannot render these rows
        role="listbox"
        aria-label={tPhaseF('phaseF.componentsFilingTagAutocomplete.tagSuggestions')}
      >
        {renderAiSection()}
        {renderMatchingSection()}
        {renderCreateFooter()}
      </div>
    ) : null

  if (variant === 'row') {
    const addLabel = tPhaseF('phaseF.componentsFilingTagAutocomplete.addTags')
    // The input stays mounted (focus target for `+`) but takes no room until
    // it is in use, so a filled row ends on `+` rather than on empty space.
    const isInputOpen = tags.length === 0 || isFocused || inputValue !== ''

    return (
      <div ref={containerRef} className={cn('relative', className)}>
        {/* Pointer convenience only: the `+` button and the input itself are
            the keyboard paths into the field. */}
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- click-to-focus convenience; the input inside is the keyboard path */}
        <div
          title={tPhaseF('phaseF.componentsFilingTagAutocomplete.tags')}
          onClick={() => inputRef.current?.focus()}
          className="flex cursor-text items-start gap-2.5 rounded-md py-1 px-2 transition-colors duration-150 hover:bg-surface-active/60 focus-within:bg-surface-active/60"
        >
          <Hash className="mt-[3px] size-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
          <menu
            className="flex min-h-5 min-w-0 flex-1 flex-wrap items-center gap-1"
            aria-label={tPhaseF('phaseF.componentsFilingTagAutocomplete.selectedTags')}
          >
            {tags.map((tag) => {
              const def = metaByName.get(foldTag(tag))
              return (
                <TagPill
                  key={tag}
                  tag={tag}
                  color={def?.color}
                  icon={def?.icon}
                  onRemove={() => removeTag(tag)}
                  removeLabel={tPhaseF('phaseF.componentsFilingTagAutocomplete.removeTag', {
                    tag
                  })}
                />
              )
            })}
            {!isInputOpen && (
              <li className="flex">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    inputRef.current?.focus()
                  }}
                  aria-label={addLabel}
                  className="flex size-5 items-center justify-center rounded-[5px] text-text-tertiary transition-colors hover:bg-foreground/[0.06] hover:text-text-secondary focus-visible:outline-none"
                >
                  <Plus className="size-2.5" aria-hidden="true" />
                </button>
              </li>
            )}
            <li className={cn('flex', isInputOpen ? 'min-w-[60px] flex-1' : 'w-0 overflow-hidden')}>
              {renderInput(
                'w-full bg-transparent border-0 p-0 text-[13px] leading-5 text-text-primary placeholder:text-text-tertiary outline-none focus:outline-none',
                addLabel
              )}
            </li>
          </menu>
        </div>
        {/* Starts on the pills' edge, past the icon lane. */}
        {renderDropdown('start-[34px] end-0')}
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className={cn('flex flex-col gap-2 py-4 px-5 border-b border-border', className)}
    >
      <span className="text-[11px] [letter-spacing:0.05em] uppercase text-text-tertiary font-medium leading-3.5">
        {tPhaseF('phaseF.componentsFilingTagAutocomplete.tags')}
      </span>

      <div className="relative">
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- click-to-focus convenience; the input inside is the keyboard path */}
        <menu
          className={cn(
            'flex items-center flex-wrap rounded-md py-2 px-3 gap-1.5 bg-foreground/[0.02] border transition-colors cursor-text',
            isFocused ? 'border-[var(--accent-purple)]/30' : 'border-border'
          )}
          onClick={() => inputRef.current?.focus()}
          aria-label={tPhaseF('phaseF.componentsFilingTagAutocomplete.selectedTags')}
        >
          {tags.map((tag) => {
            const def = metaByName.get(foldTag(tag))
            return <TagPill key={tag} tag={tag} color={def?.color} icon={def?.icon} />
          })}
          {renderInput(
            'flex-1 min-w-[60px] bg-transparent border-0 p-0 text-xs text-foreground placeholder:text-muted-foreground/30 outline-none focus:outline-none',
            placeholder
          )}
        </menu>

        {renderDropdown('w-full')}
      </div>
    </div>
  )
}
