import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  MoreHorizontal,
  Pencil,
  Trash2,
  ChevronDown,
  ChevronUp,
  Plus,
  AlertTriangle
} from '@/lib/icons'
import { trackRendererLog } from '@/lib/telemetry-diagnostics'
import { getTagColors, tagLabelColor, withAlpha } from '@/components/note/tags-row/tag-colors'
import { getStatusCategoryLabel } from '@/lib/contract-display-names'
import { PROPERTY_TYPE_CONFIG } from '@/components/note/info-section/types'
import { useT } from '@memry/i18n/renderer'
import { PropertyNotesList } from './property-notes-list'
import type { PropertyDefinition } from '@/services/notes-service'
import type { PropertyUsage } from '@memry/contracts/properties-api'
import type {
  SelectOption,
  StatusCategories,
  StatusCategoryKey
} from '@memry/contracts/property-types'

export const STATUS_CATEGORY_ORDER: StatusCategoryKey[] = ['todo', 'in_progress', 'done']

// Only these carry options to manage. Deleting any other definition removes
// nothing from the notes, and the next index pass infers it straight back.
export const OPTION_TYPES = new Set(['status', 'select', 'multiselect'])

// Malformed options JSON in the index DB silently renders as "no options" —
// report once per session so stored-data corruption is at least countable.
let optionsParseFailureReported = false
function reportOptionsParseFailure(): void {
  if (optionsParseFailureReported) return
  optionsParseFailureReported = true
  trackRendererLog('warn', 'property_options_parse_failed', 'Properties')
}

export interface ParsedOptionsResult {
  options: SelectOption[]
  categories: Partial<StatusCategories> | null
  optionCount: number
  optionValues: readonly string[]
}

const EMPTY_PARSED_OPTIONS: ParsedOptionsResult = {
  options: [],
  categories: null,
  optionCount: 0,
  optionValues: []
}

function isSelectOption(item: unknown): item is SelectOption {
  return (
    item !== null &&
    typeof item === 'object' &&
    'value' in item &&
    typeof item.value === 'string' &&
    'color' in item &&
    typeof item.color === 'string'
  )
}

function parseStatusCategoriesObject(value: unknown): Partial<StatusCategories> | null {
  if (value === null || typeof value !== 'object') return null
  const result: Partial<StatusCategories> = {}
  let found = false
  for (const [key, rawCat] of Object.entries(value)) {
    if (key !== 'todo' && key !== 'in_progress' && key !== 'done') continue
    if (
      rawCat !== null &&
      typeof rawCat === 'object' &&
      'label' in rawCat &&
      typeof rawCat.label === 'string' &&
      'options' in rawCat &&
      Array.isArray(rawCat.options)
    ) {
      result[key] = {
        label: rawCat.label,
        options: rawCat.options.filter(isSelectOption)
      }
      found = true
    }
  }
  return found ? result : null
}

/**
 * Parses `def.options` once per definition instead of running two `JSON.parse`
 * calls per row on every search keystroke or expand toggle.
 */
export function parseDefinitionOptions(
  type: string,
  optionsJson: string | null
): ParsedOptionsResult {
  if (!optionsJson) return EMPTY_PARSED_OPTIONS
  try {
    const parsed: unknown = JSON.parse(optionsJson)
    if (Array.isArray(parsed)) {
      const options = parsed.filter(isSelectOption)
      return {
        options,
        categories: null,
        optionCount: options.length,
        optionValues: type === 'status' ? [] : options.map((o) => o.value)
      }
    }
    if (
      type === 'status' &&
      parsed !== null &&
      typeof parsed === 'object' &&
      'categories' in parsed
    ) {
      const categories = parseStatusCategoriesObject(parsed.categories)
      if (!categories) return EMPTY_PARSED_OPTIONS
      let optionCount = 0
      const optionValues: string[] = []
      for (const key of STATUS_CATEGORY_ORDER) {
        const list = categories[key]?.options
        if (!list) continue
        optionCount += list.length
        for (const opt of list) optionValues.push(opt.value)
      }
      return {
        options: [],
        categories,
        optionCount,
        optionValues
      }
    }
    return EMPTY_PARSED_OPTIONS
  } catch {
    reportOptionsParseFailure()
    return EMPTY_PARSED_OPTIONS
  }
}

const parsedOptionsCache = new WeakMap<
  PropertyDefinition,
  { type: string; raw: string | null; result: ParsedOptionsResult }
>()

/**
 * Lazily parses and caches `def.options` per property definition object so
 * offscreen virtualized rows pay zero `JSON.parse` cost and search/expand
 * re-renders never re-parse already-parsed definitions.
 */
export function getParsedDefinitionOptions(def: PropertyDefinition): ParsedOptionsResult {
  const cached = parsedOptionsCache.get(def)
  if (cached && cached.type === def.type && cached.raw === def.options) {
    return cached.result
  }
  const result = parseDefinitionOptions(def.type, def.options)
  parsedOptionsCache.set(def, { type: def.type, raw: def.options, result })
  return result
}

export interface IndexedPropertyDefinition {
  def: PropertyDefinition
  label: string
  labelLower: string
  hasOptions: boolean
}

const ACTIONS_TRIGGER_CLASS =
  'p-1 rounded text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:text-foreground transition-all'

interface PropertyActionsMenuProps {
  propertyName: string
  ariaLabel: string
  deleteLabel: string
  onDelete: (propertyName: string) => void
  onOpenChange?: (propertyName: string, open: boolean) => void
}

/**
 * Lazy Radix `<DropdownMenu>` trigger: closed rows render a plain button so
 * large property lists pay zero Radix/Popper mount cost until clicked.
 * Restores focus to the trigger on Escape/close without stealing focus on
 * outside clicks or when handing focus off to the delete confirmation dialog.
 */
function PropertyActionsMenu({
  propertyName,
  ariaLabel,
  deleteLabel,
  onDelete,
  onOpenChange
}: PropertyActionsMenuProps): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const wasOpenRef = useRef(false)
  const interactedOutsideRef = useRef(false)
  const handedOffFocusRef = useRef(false)
  const onOpenChangeRef = useRef(onOpenChange)

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange
  }, [onOpenChange])

  // Clear pinned-row state if a virtualized row unmounts while its menu is open.
  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        onOpenChangeRef.current?.(propertyName, false)
      }
    }
  }, [propertyName])

  const setOpen = useCallback(
    (next: boolean) => {
      setIsOpen(next)
      onOpenChangeRef.current?.(propertyName, next)
    },
    [propertyName]
  )

  useLayoutEffect(() => {
    if (!wasOpenRef.current && isOpen) {
      interactedOutsideRef.current = false
      handedOffFocusRef.current = false
    } else if (wasOpenRef.current && !isOpen) {
      const active = document.activeElement
      if (
        !interactedOutsideRef.current &&
        !handedOffFocusRef.current &&
        (!active || active === document.body)
      ) {
        triggerRef.current?.focus()
      }
      interactedOutsideRef.current = false
      handedOffFocusRef.current = false
    }
    wasOpenRef.current = isOpen
  }, [isOpen])

  if (!isOpen) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setOpen(true)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.stopPropagation()
            setOpen(true)
          }
        }}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={false}
        className={ACTIONS_TRIGGER_CLASS}
      >
        <MoreHorizontal className="w-3.5 h-3.5" />
      </button>
    )
  }

  return (
    <DropdownMenu open onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          onClick={(e) => e.stopPropagation()}
          aria-label={ariaLabel}
          className={ACTIONS_TRIGGER_CLASS}
        >
          <MoreHorizontal className="w-3.5 h-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onClick={(e) => e.stopPropagation()}
        onInteractOutside={(e) => {
          if (!(e.target instanceof Node && triggerRef.current?.contains(e.target))) {
            interactedOutsideRef.current = true
          }
        }}
      >
        <DropdownMenuItem
          onClick={() => {
            handedOffFocusRef.current = true
            onDelete(propertyName)
          }}
          className="text-destructive focus:text-destructive"
        >
          <Trash2 className="w-4 h-4 me-2" />
          {deleteLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export interface PropertyDefinitionRowProps {
  item: IndexedPropertyDefinition
  used: PropertyUsage | undefined
  isExpanded: boolean
  editingOptionValue: string | null
  editValue: string
  editInputRef: React.RefObject<HTMLInputElement | null>
  isAddingOption: boolean
  addingStatusCategory: StatusCategoryKey | null
  newOptionName: string
  addInputRef: React.RefObject<HTMLInputElement | null>
  onToggleExpand: (name: string) => void
  onDeleteRequest: (name: string) => void
  onMenuOpenChange?: (name: string, open: boolean) => void
  onStartEdit: (propertyName: string, optionValue: string) => void
  onEditChange: (value: string) => void
  onConfirmEdit: (propertyName: string, oldValue: string, nextValue: string) => void
  onCancelEdit: () => void
  onRemoveOption: (propertyName: string, optionValue: string) => void
  onColorClick: (propertyName: string, optionValue: string) => void
  onStartAddOption: (propertyName: string) => void
  onStartAddStatusOption: (propertyName: string, categoryKey: StatusCategoryKey) => void
  onNewOptionNameChange: (value: string) => void
  onConfirmAddOption: (propertyName: string) => void
  onCancelAddOption: () => void
  onConfirmAddStatusOption: (propertyName: string, categoryKey: StatusCategoryKey) => void
  onCancelAddStatusOption: () => void
}

export const PropertyDefinitionRow = memo(function PropertyDefinitionRow({
  item,
  used,
  isExpanded,
  editingOptionValue,
  editValue,
  editInputRef,
  isAddingOption,
  addingStatusCategory,
  newOptionName,
  addInputRef,
  onToggleExpand,
  onDeleteRequest,
  onMenuOpenChange,
  onStartEdit,
  onEditChange,
  onConfirmEdit,
  onCancelEdit,
  onRemoveOption,
  onColorClick,
  onStartAddOption,
  onStartAddStatusOption,
  onNewOptionNameChange,
  onConfirmAddOption,
  onCancelAddOption,
  onConfirmAddStatusOption,
  onCancelAddStatusOption
}: PropertyDefinitionRowProps): React.JSX.Element {
  const { t } = useT('settings')
  const { t: tNotes } = useT('notes')
  const { def, label, hasOptions } = item
  const { options, categories, optionCount } = getParsedDefinitionOptions(def)

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- def.type is a string in the IPC DTO; unknown types fall through to the undefined config handled below
  const config = PROPERTY_TYPE_CONFIG[def.type as keyof typeof PROPERTY_TYPE_CONFIG]
  const typeLabel = tNotes(`properties.types.${def.type}`, {
    defaultValue: config?.label ?? def.type
  })

  return (
    <div>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- row header toggles an accordion; the chevron control inside is the keyboard path */}
      <div
        className="flex items-center justify-between min-h-11 py-2 shrink-0 group cursor-pointer"
        onClick={() => onToggleExpand(def.name)}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {isExpanded ? (
            <ChevronUp className="w-3 h-3 text-muted-foreground shrink-0" />
          ) : (
            <ChevronDown className="w-3 h-3 text-muted-foreground shrink-0" />
          )}
          <span className="text-[13px]/4 text-foreground truncate">{label}</span>
          <span className="text-xs/4 text-muted-foreground shrink-0">{typeLabel}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0 ms-4">
          {used && used.mismatchCount > 0 && (
            <span
              className="flex text-amber-600 dark:text-amber-400"
              title={t('properties.usage.mismatchCount', {
                count: used.mismatchCount,
                type: typeLabel
              })}
            >
              <AlertTriangle className="size-3.5" aria-hidden="true" />
              <span className="sr-only">
                {t('properties.usage.mismatchCount', {
                  count: used.mismatchCount,
                  type: typeLabel
                })}
              </span>
            </span>
          )}
          {hasOptions && (
            <span className="text-xs/4 text-muted-foreground tabular-nums">
              {t('properties.optionCount', { count: optionCount })}
            </span>
          )}
          <span className="text-xs/4 text-muted-foreground tabular-nums">
            {t('properties.usage.noteCount', { count: used?.noteCount ?? 0 })}
          </span>
          {!hasOptions && <span className="size-5.5" aria-hidden="true" />}
          {hasOptions && (
            <PropertyActionsMenu
              propertyName={def.name}
              ariaLabel={t('properties.v2.actionsAria', { name: label })}
              deleteLabel={t('properties.actions.deleteProperty')}
              onDelete={onDeleteRequest}
              onOpenChange={onMenuOpenChange}
            />
          )}
        </div>
      </div>

      {isExpanded && (
        <div className="pb-3">
          {def.type === 'status' && categories
            ? STATUS_CATEGORY_ORDER.map((catKey) => {
                const cat = categories[catKey]
                if (!cat) return null
                return (
                  <div key={catKey} className="mb-2">
                    <div className="flex items-center justify-between py-1">
                      <span className="text-xs/4 text-muted-foreground">
                        {getStatusCategoryLabel(catKey, cat.label)}
                      </span>
                      <button
                        type="button"
                        onClick={() => onStartAddStatusOption(def.name, catKey)}
                        aria-label={t('properties.addOption')}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                    {cat.options.map((opt) => (
                      <OptionRow
                        key={opt.value}
                        option={opt}
                        isEditing={editingOptionValue === opt.value}
                        editValue={editValue}
                        editInputRef={editInputRef}
                        onStartEdit={() => onStartEdit(def.name, opt.value)}
                        onEditChange={onEditChange}
                        onConfirmEdit={() => onConfirmEdit(def.name, opt.value, editValue)}
                        onCancelEdit={onCancelEdit}
                        onRemove={() => onRemoveOption(def.name, opt.value)}
                        onColorClick={() => onColorClick(def.name, opt.value)}
                      />
                    ))}
                    {addingStatusCategory === catKey && (
                      <div className="flex items-center gap-2 ps-5 py-1">
                        <Input
                          ref={addInputRef}
                          value={newOptionName}
                          onChange={(e) => onNewOptionNameChange(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') onConfirmAddStatusOption(def.name, catKey)
                            if (e.key === 'Escape') onCancelAddStatusOption()
                          }}
                          onBlur={() => {
                            if (!newOptionName.trim()) onCancelAddStatusOption()
                          }}
                          placeholder={t('properties.optionNamePlaceholder')}
                          className="h-6 text-[13px]/4 px-1.5 flex-1"
                        />
                      </div>
                    )}
                  </div>
                )
              })
            : options.map((opt) => (
                <OptionRow
                  key={opt.value}
                  option={opt}
                  isEditing={editingOptionValue === opt.value}
                  editValue={editValue}
                  editInputRef={editInputRef}
                  onStartEdit={() => onStartEdit(def.name, opt.value)}
                  onEditChange={onEditChange}
                  onConfirmEdit={() => onConfirmEdit(def.name, opt.value, editValue)}
                  onCancelEdit={onCancelEdit}
                  onRemove={() => onRemoveOption(def.name, opt.value)}
                  onColorClick={() => onColorClick(def.name, opt.value)}
                />
              ))}
          {hasOptions && def.type !== 'status' && (
            <>
              {isAddingOption ? (
                <div className="flex items-center gap-2 ps-5 py-1">
                  <Input
                    ref={addInputRef}
                    value={newOptionName}
                    onChange={(e) => onNewOptionNameChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onConfirmAddOption(def.name)
                      if (e.key === 'Escape') onCancelAddOption()
                    }}
                    onBlur={() => {
                      if (!newOptionName.trim()) onCancelAddOption()
                    }}
                    placeholder={t('properties.optionNamePlaceholder')}
                    className="h-6 text-[13px]/4 px-1.5 flex-1"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onStartAddOption(def.name)}
                  className="flex items-center gap-1.5 ps-5 py-1 text-xs/4 text-muted-foreground hover:text-foreground"
                >
                  <Plus className="w-3 h-3" />
                  {t('properties.addOption')}
                </button>
              )}
            </>
          )}
          <p className="pt-2 pb-1 text-xs/4 text-muted-foreground">
            {t('properties.usage.heading')}
          </p>
          <PropertyNotesList name={def.name} typeLabel={typeLabel} />
        </div>
      )}
    </div>
  )
})

function OptionRow({
  option,
  isEditing,
  editValue,
  editInputRef,
  onStartEdit,
  onEditChange,
  onConfirmEdit,
  onCancelEdit,
  onRemove,
  onColorClick
}: {
  option: SelectOption
  isEditing: boolean
  editValue: string
  editInputRef: React.RefObject<HTMLInputElement | null>
  onStartEdit: () => void
  onEditChange: (value: string) => void
  onConfirmEdit: () => void
  onCancelEdit: () => void
  onRemove: () => void
  onColorClick: () => void
}) {
  const { t } = useT('settings')
  const colors = getTagColors(option.color)

  return (
    <div className="flex items-center gap-2 ps-5 py-1 group/option">
      <button
        type="button"
        onClick={onColorClick}
        className="w-2.5 h-2.5 rounded-full shrink-0 hover:scale-125 transition-transform"
        style={{ backgroundColor: colors.text }}
        title={t('properties.changeColorTitle')}
        aria-label={t('properties.changeColorTitle')}
      />
      {isEditing ? (
        <Input
          ref={editInputRef}
          value={editValue}
          onChange={(e) => onEditChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onConfirmEdit()
            if (e.key === 'Escape') onCancelEdit()
          }}
          onBlur={() => onConfirmEdit()}
          className="h-6 text-[13px]/4 px-1.5 flex-1"
        />
      ) : (
        <span
          className="text-[13px]/4 text-foreground flex-1 truncate rounded-[10px] px-2 py-0.5"
          style={{
            backgroundColor: withAlpha(colors.text, 0.12),
            color: tagLabelColor(colors.text)
          }}
        >
          {option.value}
        </span>
      )}
      <div className="flex items-center gap-0.5 opacity-0 group-hover/option:opacity-100 focus-within:opacity-100 transition-opacity">
        <button
          type="button"
          onClick={onStartEdit}
          className="p-0.5 rounded text-muted-foreground hover:text-foreground"
          title={t('properties.renameTitle')}
        >
          <Pencil className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="p-0.5 rounded text-muted-foreground hover:text-destructive"
          title={t('properties.removeTitle')}
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    </div>
  )
}
