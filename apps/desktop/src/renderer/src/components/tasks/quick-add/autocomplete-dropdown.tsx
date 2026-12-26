import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { useT } from '@memry/i18n/renderer'
import { Calendar, FileText, Flag, Folder } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { isTabKey } from '@/lib/keyboard-event-key'

// ============================================================================
// TYPES
// ============================================================================

export type AutocompleteType = 'date' | 'priority' | 'project' | 'note' | null

export interface AutocompleteOption {
  value: string
  label: string
  icon?: React.ReactNode
}

interface AutocompleteDropdownProps {
  type: AutocompleteType
  options: AutocompleteOption[]
  onSelect: (value: string) => void
  onClose: () => void
  /**
   * Controlled highlight. Pass it when the caller already owns the keyboard —
   * CaptureBar does, because its textarea handler runs before this component's
   * window listener and would otherwise submit on the Enter that should select.
   */
  selectedIndex?: number
  className?: string
  /** The listbox id, for an input's `aria-controls`. */
  id?: string
}

// ============================================================================
// AUTOCOMPLETE HEADER
// ============================================================================

const AUTOCOMPLETE_HEADERS: Record<
  NonNullable<AutocompleteType>,
  { icon: React.ReactNode; labelKey: string }
> = {
  date: { icon: <Calendar className="size-3.5" />, labelKey: 'task.dueDate' },
  priority: { icon: <Flag className="size-3.5" />, labelKey: 'task.priority' },
  project: { icon: <Folder className="size-3.5" />, labelKey: 'task.project' },
  note: { icon: <FileText className="size-3.5" />, labelKey: 'quickAdd.presets.linkNote' }
}

const AutocompleteHeader = ({
  type,
  label
}: {
  type: AutocompleteType
  label: string
}): React.JSX.Element | null => {
  if (!type) return null

  return (
    <div className="flex items-center py-2 px-3 gap-1.5 border-b border-border">
      <span className="text-muted-foreground">{AUTOCOMPLETE_HEADERS[type].icon}</span>
      <span className="text-[12px] text-foreground font-medium leading-4">{label}</span>
    </div>
  )
}

// ============================================================================
// AUTOCOMPLETE OPTION ITEM
// ============================================================================

interface OptionItemProps {
  option: AutocompleteOption
  isSelected: boolean
  showValue?: boolean
  onClick: () => void
}

const OptionItem = ({
  option,
  isSelected,
  showValue = true,
  onClick
}: OptionItemProps): React.JSX.Element => {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseDown={(e) => e.preventDefault()}
      className={cn(
        'w-full flex items-center rounded-[5px] py-1.5 px-2 gap-2 transition-colors',
        isSelected ? 'bg-accent' : 'hover:bg-accent'
      )}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
      role="option"
      aria-selected={isSelected}
    >
      {option.icon && <span className="flex items-center justify-center w-4">{option.icon}</span>}
      <span
        className={cn(
          'text-[12px] leading-4',
          isSelected ? 'text-foreground' : 'text-text-secondary'
        )}
      >
        {option.label}
      </span>
      {showValue && (
        <span className="ms-auto text-[11px] leading-3.5 tabular-nums text-text-tertiary">
          {option.value}
        </span>
      )}
    </button>
  )
}

// ============================================================================
// AUTOCOMPLETE DROPDOWN COMPONENT
// ============================================================================

export const AutocompleteDropdown = ({
  type,
  options,
  onSelect,
  onClose,
  selectedIndex: controlledIndex,
  className,
  id
}: AutocompleteDropdownProps): React.JSX.Element | null => {
  const { t } = useT('tasks')
  const headerLabel = type ? t(AUTOCOMPLETE_HEADERS[type].labelKey) : ''
  const isControlled = controlledIndex !== undefined
  const [internalIndex, setInternalIndex] = useState(0)
  const selectedIndex = isControlled ? controlledIndex : internalIndex
  const listRef = useRef<HTMLDivElement>(null)

  // Reset selection during render whenever the available options change.
  const [storedOptions, setStoredOptions] = useState(options)
  if (storedOptions !== options) {
    setStoredOptions(options)
    setInternalIndex(0)
  }

  // Scroll selected item into view (layout work).
  useLayoutEffect(() => {
    if (listRef.current) {
      const selectedElement = listRef.current.querySelector(`[data-index="${selectedIndex}"]`)
      if (selectedElement) {
        selectedElement.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [selectedIndex])

  // Keyboard navigation
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (options.length === 0) return

      switch (isTabKey(e) ? 'Tab' : e.key) {
        case 'ArrowDown':
          e.preventDefault()
          setInternalIndex((prev) => Math.min(prev + 1, options.length - 1))
          break
        case 'ArrowUp':
          e.preventDefault()
          setInternalIndex((prev) => Math.max(prev - 1, 0))
          break
        case 'Enter':
        case 'Tab':
          e.preventDefault()
          if (options[selectedIndex]) {
            onSelect(options[selectedIndex].value)
          }
          break
        case 'Escape':
          e.preventDefault()
          onClose()
          break
      }
    },
    [options, selectedIndex, onSelect, onClose]
  )

  // Add/remove keyboard listener — skipped while controlled, so the caller's
  // own handler is the only one acting on a key.
  useEffect(() => {
    if (isControlled) return undefined
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown, isControlled])

  // Don't render if no options
  if (options.length === 0) return null

  return (
    <div
      className={cn(
        'absolute top-full start-0 mt-1 w-[220px]',
        'bg-popover rounded-md border border-border shadow-[var(--shadow-card-hover)]',
        'z-50 overflow-clip',
        'text-[12px] leading-4 [font-synthesis:none]',
        'animate-in fade-in-0 zoom-in-95 duration-100',
        className
      )}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
      role="listbox"
      id={id}
      aria-label={headerLabel || undefined}
    >
      {/* Header */}
      <AutocompleteHeader type={type} label={headerLabel} />

      {/* Options */}
      <div ref={listRef} className="flex flex-col p-1 max-h-48 overflow-y-auto">
        {options.map((option, index) => (
          <div key={option.value} data-index={index}>
            <OptionItem
              option={option}
              isSelected={index === selectedIndex}
              showValue={type !== 'project' && type !== 'note'}
              onClick={() => onSelect(option.value)}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

export default AutocompleteDropdown
