import { useState, useCallback, useRef, useLayoutEffect, useMemo } from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { Input } from '@/components/ui/input'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Search } from '@/lib/icons'
import { toast } from 'sonner'
import { usePropertyDefinitions } from '@/hooks/use-property-definitions'
import { notesService } from '@/services/notes-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { COLOR_ROWS, TAG_COLORS, COLOR_NAMES } from '@/components/note/tags-row/tag-colors'
import { cn } from '@/lib/utils'
import { getPropertyLabel } from '@/lib/contract-display-names'
import { SettingsHeader, SETTINGS_CARD } from '@/components/settings/settings-primitives'
import { useT } from '@memry/i18n/renderer'
import { usePropertyUsage } from './property-notes-list'
import {
  OPTION_TYPES,
  PropertyDefinitionRow,
  getParsedDefinitionOptions,
  type IndexedPropertyDefinition
} from './property-definition-row'
import type { PropertyUsage } from '@memry/contracts/properties-api'
import type { StatusCategoryKey } from '@memry/contracts/property-types'

export const PROPERTY_VIRTUALIZE_THRESHOLD = 40
const PROPERTY_ROW_HEIGHT_PX = 44
const PROPERTY_VIRTUAL_OVERSCAN = 6
const PROPERTY_VIRTUAL_INITIAL_RECT: Rect = { width: 560, height: 480 }

function getRootFontScale(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1
  const px = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(px) && px > 0 ? px / 16 : 1
}

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(PROPERTY_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

export function PropertiesSettings() {
  const { t } = useT('settings')

  return (
    <div className="flex flex-col text-xs/4">
      <SettingsHeader
        title={t('properties.header.title')}
        subtitle={t('properties.header.subtitle')}
      />
      <PropertyManager />
    </div>
  )
}

interface VirtualizedPropertyListProps {
  items: readonly IndexedPropertyDefinition[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  usage: Map<string, PropertyUsage>
  expandedDef: string | null
  editingOption: { propertyName: string; oldValue: string } | null
  editValue: string
  editInputRef: React.RefObject<HTMLInputElement | null>
  addingOption: string | null
  addingStatusOption: { propertyName: string; categoryKey: StatusCategoryKey } | null
  newOptionName: string
  addInputRef: React.RefObject<HTMLInputElement | null>
  onToggleExpand: (name: string) => void
  onDeleteRequest: (name: string) => void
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

function VirtualizedPropertyList({
  items,
  scrollRef,
  usage,
  expandedDef,
  editingOption,
  editValue,
  editInputRef,
  addingOption,
  addingStatusOption,
  newOptionName,
  addInputRef,
  onToggleExpand,
  onDeleteRequest,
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
}: VirtualizedPropertyListProps): React.JSX.Element {
  const [openMenuDef, setOpenMenuDef] = useState<string | null>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(() => scrollRef.current?.scrollTop ?? 0, [scrollRef])

  const handleMenuOpenChange = useCallback((propertyName: string, open: boolean) => {
    setOpenMenuDef((current) => {
      if (open) return propertyName
      return current === propertyName ? null : current
    })
  }, [])

  const pinnedIndices = useMemo(() => {
    const names = new Set<string>()
    if (expandedDef) names.add(expandedDef)
    if (openMenuDef) names.add(openMenuDef)
    if (editingOption) names.add(editingOption.propertyName)
    if (addingOption) names.add(addingOption)
    if (addingStatusOption) names.add(addingStatusOption.propertyName)
    if (names.size === 0) return []
    const pinned: number[] = []
    for (let i = 0; i < items.length; i++) {
      if (names.has(items[i].def.name)) pinned.push(i)
    }
    return pinned
  }, [items, expandedDef, openMenuDef, editingOption, addingOption, addingStatusOption])

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndices.length === 0) return base
      const merged = new Set(base)
      for (const idx of pinnedIndices) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [pinnedIndices]
  )

  const estimatedRowHeight = useMemo(
    () => Math.round(PROPERTY_ROW_HEIGHT_PX * getRootFontScale()),
    []
  )
  const estimateRowSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight])
  const getItemKey = useCallback((index: number) => items[index]?.def.name ?? index, [items])

  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ): number => {
      const measured = defaultMeasureElement(element, entry, instance)
      if (measured > 0) return measured
      const rectHeight = Math.ceil(element.getBoundingClientRect().height)
      if (rectHeight > 0) return rectHeight
      return estimatedRowHeight
    },
    [estimatedRowHeight]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement,
    estimateSize: estimateRowSize,
    getItemKey,
    measureElement,
    overscan: PROPERTY_VIRTUAL_OVERSCAN,
    rangeExtractor,
    initialRect: PROPERTY_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeScrollElementRect
  })

  // Re-measure visible rows immediately when accordion expansion or inline editors
  // change row height (covers environments like jsdom where ResizeObserver does not
  // fire on DOM mutations). Calling measureElement on mounted nodes preserves cached
  // measurements instead of wiping them back to estimateSize.
  const didMountRef = useRef(false)
  useLayoutEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true
      return
    }
    const container = scrollRef.current
    if (!container) return
    for (const row of container.querySelectorAll<HTMLElement>(
      ':scope > [role="list"] > [data-index]'
    )) {
      virtualizer.measureElement(row)
    }
  }, [expandedDef, editingOption, addingOption, addingStatusOption, scrollRef, virtualizer])

  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized spacer inside SETTINGS_CARD
      role="list"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const parsed = items[virtualRow.index]
        if (!parsed) return null
        const name = parsed.def.name
        const editingOptionValue =
          editingOption && editingOption.propertyName === name ? editingOption.oldValue : null
        const isAddingHere = addingOption === name
        const statusCategoryHere =
          addingStatusOption && addingStatusOption.propertyName === name
            ? addingStatusOption.categoryKey
            : null

        return (
          <div
            key={name}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized row wrapper for absolute positioning
            role="listitem"
            aria-setsize={items.length}
            aria-posinset={virtualRow.index + 1}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className={cn(
              'absolute top-0 start-0 end-0',
              virtualRow.index > 0 && 'border-t border-border'
            )}
            style={{ transform: `translateY(${virtualRow.start}px)` }}
          >
            <PropertyDefinitionRow
              item={parsed}
              used={usage.get(name)}
              isExpanded={expandedDef === name}
              editingOptionValue={editingOptionValue}
              editValue={editingOptionValue !== null ? editValue : ''}
              editInputRef={editInputRef}
              isAddingOption={isAddingHere}
              addingStatusCategory={statusCategoryHere}
              newOptionName={isAddingHere || statusCategoryHere ? newOptionName : ''}
              addInputRef={addInputRef}
              onToggleExpand={onToggleExpand}
              onDeleteRequest={onDeleteRequest}
              onMenuOpenChange={handleMenuOpenChange}
              onStartEdit={onStartEdit}
              onEditChange={onEditChange}
              onConfirmEdit={onConfirmEdit}
              onCancelEdit={onCancelEdit}
              onRemoveOption={onRemoveOption}
              onColorClick={onColorClick}
              onStartAddOption={onStartAddOption}
              onStartAddStatusOption={onStartAddStatusOption}
              onNewOptionNameChange={onNewOptionNameChange}
              onConfirmAddOption={onConfirmAddOption}
              onCancelAddOption={onCancelAddOption}
              onConfirmAddStatusOption={onConfirmAddStatusOption}
              onCancelAddStatusOption={onCancelAddStatusOption}
            />
          </div>
        )
      })}
    </div>
  )
}

function PropertyManager() {
  const { t } = useT('settings')
  const { t: tCommon } = useT('common')
  const { definitions, isLoading, error, refresh } = usePropertyDefinitions()
  const usage = usePropertyUsage()
  const [search, setSearch] = useState('')
  const [expandedDef, setExpandedDef] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [colorEdit, setColorEdit] = useState<{
    propertyName: string
    optionValue: string
  } | null>(null)
  const [editingOption, setEditingOption] = useState<{
    propertyName: string
    oldValue: string
  } | null>(null)
  const [editValue, setEditValue] = useState('')
  const [addingOption, setAddingOption] = useState<string | null>(null)
  const [newOptionName, setNewOptionName] = useState('')
  const [addingStatusOption, setAddingStatusOption] = useState<{
    propertyName: string
    categoryKey: StatusCategoryKey
  } | null>(null)
  const editInputRef = useRef<HTMLInputElement>(null)
  const addInputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Focus the active edit/add inputs when those modes are entered. useLayoutEffect
  // is the right primitive for DOM focus work and is exempt from the
  // unnecessary-effect lints.
  useLayoutEffect(() => {
    if (editingOption && editInputRef.current) {
      editInputRef.current.focus()
      editInputRef.current.select()
    }
  }, [editingOption])

  useLayoutEffect(() => {
    if ((addingOption || addingStatusOption) && addInputRef.current) {
      addInputRef.current.focus()
    }
  }, [addingOption, addingStatusOption])

  // Index definitions once for fast search; `def.options` JSON is parsed lazily
  // per visible row and cached via `getParsedDefinitionOptions`.
  const indexedDefs = useMemo<IndexedPropertyDefinition[]>(
    () =>
      definitions.map((def) => {
        const label = getPropertyLabel(def.name)
        return {
          def,
          label,
          labelLower: label.toLowerCase(),
          hasOptions: OPTION_TYPES.has(def.type)
        }
      }),
    [definitions]
  )

  const defByName = useMemo(() => {
    const map = new Map<string, IndexedPropertyDefinition>()
    for (const item of indexedDefs) map.set(item.def.name, item)
    return map
  }, [indexedDefs])

  const visibleDefs = useMemo(() => {
    const query = search.toLowerCase()
    if (!query) return indexedDefs
    return indexedDefs.filter((item) => item.labelLower.includes(query))
  }, [indexedDefs, search])

  const handleToggleExpand = useCallback((name: string) => {
    setExpandedDef((current) => (current === name ? null : name))
  }, [])

  const handleStartEdit = useCallback((propertyName: string, optionValue: string) => {
    setEditingOption({ propertyName, oldValue: optionValue })
    setEditValue(optionValue)
  }, [])

  const handleCancelEdit = useCallback(() => {
    setEditingOption(null)
  }, [])

  const handleColorClick = useCallback((propertyName: string, optionValue: string) => {
    setColorEdit({ propertyName, optionValue })
  }, [])

  const handleStartAddOption = useCallback((propertyName: string) => {
    setAddingOption(propertyName)
    setNewOptionName('')
  }, [])

  const handleCancelAddOption = useCallback(() => {
    setAddingOption(null)
  }, [])

  const handleStartAddStatusOption = useCallback(
    (propertyName: string, categoryKey: StatusCategoryKey) => {
      setAddingStatusOption({ propertyName, categoryKey })
      setNewOptionName('')
    },
    []
  )

  const handleCancelAddStatusOption = useCallback(() => {
    setAddingStatusOption(null)
  }, [])

  const handleRenameOption = useCallback(
    async (propertyName: string, oldValue: string, newValue: string) => {
      const value = newValue.trim()
      if (!value || value === oldValue) {
        setEditingOption(null)
        return
      }
      // A rename onto another option would merge their notes for good (#3517); the command
      // refuses it too. The field stays open for another name.
      const indexed = defByName.get(propertyName)
      if (indexed && getParsedDefinitionOptions(indexed.def).optionValues.includes(value)) {
        toast.error(t('errors:property.optionExists', { value }))
        return
      }
      try {
        await notesService.renamePropertyOption(propertyName, oldValue, value)
        toast.success(t('properties.toasts.renamed', { oldValue, newValue: value }))
        await refresh()
      } catch (err) {
        trackRendererError('property_option_update', err)
        toast.error(extractErrorMessage(err, t('properties.toasts.renameFailed'), { value }))
      }
      setEditingOption(null)
    },
    [defByName, refresh, t]
  )

  const handleConfirmEditSync = useCallback(
    (propertyName: string, oldValue: string, nextValue: string) => {
      void handleRenameOption(propertyName, oldValue, nextValue)
    },
    [handleRenameOption]
  )

  const handleRemoveOption = useCallback(
    async (propertyName: string, optionValue: string) => {
      try {
        await notesService.removePropertyOption(propertyName, optionValue)
        toast.success(t('properties.toasts.removed', { value: optionValue }))
        await refresh()
      } catch (err) {
        trackRendererError('property_option_update', err)
        toast.error(extractErrorMessage(err, t('properties.toasts.removeFailed')))
      }
    },
    [refresh, t]
  )

  const handleRemoveOptionSync = useCallback(
    (propertyName: string, optionValue: string) => {
      void handleRemoveOption(propertyName, optionValue)
    },
    [handleRemoveOption]
  )

  const handleColorChange = useCallback(
    async (colorName: string) => {
      if (!colorEdit) return
      try {
        await notesService.updateOptionColor(
          colorEdit.propertyName,
          colorEdit.optionValue,
          colorName
        )
        await refresh()
      } catch (err) {
        trackRendererError('property_option_update', err)
        toast.error(extractErrorMessage(err, t('properties.toasts.colorFailed')))
      }
      setColorEdit(null)
    },
    [colorEdit, refresh, t]
  )

  const handleDeleteDefinition = useCallback(async () => {
    if (!deleteTarget) return
    try {
      await notesService.deletePropertyDefinition(deleteTarget)
      toast.success(t('properties.toasts.deleted', { name: getPropertyLabel(deleteTarget) }))
      await refresh()
    } catch (err) {
      trackRendererError('property_definition_delete', err)
      toast.error(extractErrorMessage(err, t('properties.toasts.deleteFailed')))
    }
    setDeleteTarget(null)
  }, [deleteTarget, refresh, t])

  const handleAddOption = useCallback(
    async (propertyName: string) => {
      if (!newOptionName.trim()) return
      const color =
        COLOR_NAMES[((definitions.length + Math.random() * 10) % COLOR_NAMES.length) | 0]
      try {
        await notesService.addPropertyOption(propertyName, {
          value: newOptionName.trim(),
          color
        })
        await refresh()
        setNewOptionName('')
      } catch (err) {
        trackRendererError('property_option_update', err)
        toast.error(extractErrorMessage(err, t('properties.toasts.addFailed')))
      }
      setAddingOption(null)
    },
    [newOptionName, definitions.length, refresh, t]
  )

  const handleConfirmAddOptionSync = useCallback(
    (propertyName: string) => {
      void handleAddOption(propertyName)
    },
    [handleAddOption]
  )

  const handleAddStatusOption = useCallback(
    async (propertyName: string, categoryKey: StatusCategoryKey) => {
      if (!newOptionName.trim()) return
      const color =
        COLOR_NAMES[((definitions.length + Math.random() * 10) % COLOR_NAMES.length) | 0]
      try {
        await notesService.addStatusOption(propertyName, categoryKey, {
          value: newOptionName.trim(),
          color
        })
        await refresh()
        setNewOptionName('')
      } catch (err) {
        trackRendererError('property_option_update', err)
        toast.error(extractErrorMessage(err, t('properties.toasts.addFailed')))
      }
      setAddingStatusOption(null)
    },
    [newOptionName, definitions.length, refresh, t]
  )

  const handleConfirmAddStatusOptionSync = useCallback(
    (propertyName: string, categoryKey: StatusCategoryKey) => {
      void handleAddStatusOption(propertyName, categoryKey)
    },
    [handleAddStatusOption]
  )

  if (isLoading) {
    return <p className="text-xs/4 text-muted-foreground">{t('properties.loading')}</p>
  }

  if (error) {
    return <p className="text-xs/4 text-destructive">{error}</p>
  }

  if (definitions.length === 0) {
    return <p className="text-xs/4 text-muted-foreground">{t('properties.empty')}</p>
  }

  const isVirtualized = visibleDefs.length > PROPERTY_VIRTUALIZE_THRESHOLD

  return (
    <div className="flex flex-col">
      <div className="relative pb-6">
        <Search className="absolute start-3 top-2 w-3.5 h-3.5 text-muted-foreground" />
        <Input
          placeholder={t('properties.filterPlaceholder')}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            if (scrollRef.current) scrollRef.current.scrollTop = 0
          }}
          className="ps-8 h-8 text-xs/4 rounded-lg border-border bg-transparent"
        />
      </div>

      <div
        ref={scrollRef}
        data-testid={isVirtualized ? 'properties-virtual-scroll' : undefined}
        className={cn(
          SETTINGS_CARD,
          isVirtualized && 'max-h-[60vh] overflow-y-auto [scrollbar-gutter:stable]'
        )}
      >
        {visibleDefs.length === 0 ? (
          <p className="text-xs/4 text-muted-foreground py-4 text-center">
            {t('properties.noMatch', { query: search })}
          </p>
        ) : isVirtualized ? (
          <VirtualizedPropertyList
            items={visibleDefs}
            scrollRef={scrollRef}
            usage={usage}
            expandedDef={expandedDef}
            editingOption={editingOption}
            editValue={editValue}
            editInputRef={editInputRef}
            addingOption={addingOption}
            addingStatusOption={addingStatusOption}
            newOptionName={newOptionName}
            addInputRef={addInputRef}
            onToggleExpand={handleToggleExpand}
            onDeleteRequest={setDeleteTarget}
            onStartEdit={handleStartEdit}
            onEditChange={setEditValue}
            onConfirmEdit={handleConfirmEditSync}
            onCancelEdit={handleCancelEdit}
            onRemoveOption={handleRemoveOptionSync}
            onColorClick={handleColorClick}
            onStartAddOption={handleStartAddOption}
            onStartAddStatusOption={handleStartAddStatusOption}
            onNewOptionNameChange={setNewOptionName}
            onConfirmAddOption={handleConfirmAddOptionSync}
            onCancelAddOption={handleCancelAddOption}
            onConfirmAddStatusOption={handleConfirmAddStatusOptionSync}
            onCancelAddStatusOption={handleCancelAddStatusOption}
          />
        ) : (
          visibleDefs.map((parsed) => {
            const name = parsed.def.name
            const editingOptionValue =
              editingOption && editingOption.propertyName === name ? editingOption.oldValue : null
            const isAddingHere = addingOption === name
            const statusCategoryHere =
              addingStatusOption && addingStatusOption.propertyName === name
                ? addingStatusOption.categoryKey
                : null

            return (
              <PropertyDefinitionRow
                key={name}
                item={parsed}
                used={usage.get(name)}
                isExpanded={expandedDef === name}
                editingOptionValue={editingOptionValue}
                editValue={editingOptionValue !== null ? editValue : ''}
                editInputRef={editInputRef}
                isAddingOption={isAddingHere}
                addingStatusCategory={statusCategoryHere}
                newOptionName={isAddingHere || statusCategoryHere ? newOptionName : ''}
                addInputRef={addInputRef}
                onToggleExpand={handleToggleExpand}
                onDeleteRequest={setDeleteTarget}
                onStartEdit={handleStartEdit}
                onEditChange={setEditValue}
                onConfirmEdit={handleConfirmEditSync}
                onCancelEdit={handleCancelEdit}
                onRemoveOption={handleRemoveOptionSync}
                onColorClick={handleColorClick}
                onStartAddOption={handleStartAddOption}
                onStartAddStatusOption={handleStartAddStatusOption}
                onNewOptionNameChange={setNewOptionName}
                onConfirmAddOption={handleConfirmAddOptionSync}
                onCancelAddOption={handleCancelAddOption}
                onConfirmAddStatusOption={handleConfirmAddStatusOptionSync}
                onCancelAddStatusOption={handleCancelAddStatusOption}
              />
            )
          })
        )}
      </div>

      <p className="text-xs/4 text-muted-foreground pt-2">
        {t('properties.summary', { count: visibleDefs.length })}
      </p>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('properties.dialogs.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('properties.dialogs.deleteDescription', {
                name: getPropertyLabel(deleteTarget ?? '')
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('button.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleDeleteDefinition()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {tCommon('button.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!colorEdit} onOpenChange={(open) => !open && setColorEdit(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {t('properties.dialogs.colorTitle', { name: colorEdit?.optionValue ?? '' })}
            </DialogTitle>
          </DialogHeader>
          <div className="py-4 space-y-2">
            {COLOR_ROWS.map((row, rowIndex) => (
              // oxlint-disable-next-line react/no-array-index-key -- COLOR_ROWS is a static palette grid that is never reordered
              <div key={rowIndex} className="flex gap-2 justify-center">
                {row.map((colorName) => {
                  const clrs = TAG_COLORS[colorName]
                  return (
                    <button
                      key={colorName}
                      type="button"
                      onClick={() => void handleColorChange(colorName)}
                      className={cn(
                        'w-7 h-7 rounded-full transition-all hover:scale-110',
                        'focus:outline-none'
                      )}
                      style={{ backgroundColor: clrs.background }}
                      title={colorName}
                      aria-label={colorName}
                    />
                  )
                })}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
