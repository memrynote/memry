import { useState, useCallback, useRef, useLayoutEffect, useMemo } from 'react'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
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
import {
  Search,
  MoreHorizontal,
  Pencil,
  Trash2,
  ChevronDown,
  ChevronUp,
  Plus,
  AlertTriangle
} from '@/lib/icons'
import { toast } from 'sonner'
import { usePropertyDefinitions } from '@/hooks/use-property-definitions'
import { notesService } from '@/services/notes-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { trackRendererError, trackRendererLog } from '@/lib/telemetry-diagnostics'
import {
  getTagColors,
  tagLabelColor,
  withAlpha,
  COLOR_ROWS,
  TAG_COLORS,
  COLOR_NAMES
} from '@/components/note/tags-row/tag-colors'
import { cn } from '@/lib/utils'
import { getPropertyLabel, getStatusCategoryLabel } from '@/lib/contract-display-names'
import { SettingsHeader, SETTINGS_CARD } from '@/components/settings/settings-primitives'
import { PROPERTY_TYPE_CONFIG } from '@/components/note/info-section/types'
import { useT } from '@memry/i18n/renderer'
import { PropertyNotesList, usePropertyUsage } from './property-notes-list'
import type {
  SelectOption,
  StatusCategories,
  StatusCategoryKey
} from '@memry/contracts/property-types'

const STATUS_CATEGORY_ORDER: StatusCategoryKey[] = ['todo', 'in_progress', 'done']

// Only these carry options to manage. Deleting any other definition removes
// nothing from the notes, and the next index pass infers it straight back.
const OPTION_TYPES = new Set(['status', 'select', 'multiselect'])

// Malformed options JSON in the index DB silently renders as "no options" —
// report once per session so stored-data corruption is at least countable.
let optionsParseFailureReported = false
function reportOptionsParseFailure(): void {
  if (optionsParseFailureReported) return
  optionsParseFailureReported = true
  trackRendererLog('warn', 'property_options_parse_failed', 'Properties')
}

function parseOptions(optionsJson: string | null): SelectOption[] {
  if (!optionsJson) return []
  try {
    const parsed = JSON.parse(optionsJson)
    if (Array.isArray(parsed)) return parsed
    return []
  } catch {
    reportOptionsParseFailure()
    return []
  }
}

function parseCategories(optionsJson: string | null): StatusCategories | null {
  if (!optionsJson) return null
  try {
    const parsed = JSON.parse(optionsJson)
    if (parsed?.categories) return parsed.categories
    return null
  } catch {
    reportOptionsParseFailure()
    return null
  }
}

/** Every option a select, multi-select or status definition lists. */
function optionValues(def: { type: string; options: string | null }): string[] {
  if (def.type !== 'status') return parseOptions(def.options).map((o) => o.value)
  const categories = parseCategories(def.options)
  if (!categories) return []
  return STATUS_CATEGORY_ORDER.flatMap((key) =>
    (categories[key]?.options ?? []).map((o) => o.value)
  )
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

function PropertyManager() {
  const { t } = useT('settings')
  const { t: tCommon } = useT('common')
  const { t: tNotes } = useT('notes')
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

  const visibleDefs = useMemo(
    () =>
      definitions.filter((d) =>
        getPropertyLabel(d.name).toLowerCase().includes(search.toLowerCase())
      ),
    [definitions, search]
  )

  const handleRenameOption = useCallback(
    async (propertyName: string, oldValue: string, newValue: string) => {
      const value = newValue.trim()
      if (!value || value === oldValue) {
        setEditingOption(null)
        return
      }
      // A rename onto another option would merge their notes for good (#3517); the command
      // refuses it too. The field stays open for another name.
      const def = definitions.find((d) => d.name === propertyName)
      if (def && optionValues(def).includes(value)) {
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
    [definitions, refresh, t]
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
        COLOR_NAMES[((visibleDefs.length + Math.random() * 10) % COLOR_NAMES.length) | 0]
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
    [newOptionName, visibleDefs.length, refresh, t]
  )

  const handleAddStatusOption = useCallback(
    async (propertyName: string, categoryKey: StatusCategoryKey) => {
      if (!newOptionName.trim()) return
      const color =
        COLOR_NAMES[((visibleDefs.length + Math.random() * 10) % COLOR_NAMES.length) | 0]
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
    [newOptionName, visibleDefs.length, refresh, t]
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

  return (
    <div className="flex flex-col">
      <div className="relative pb-6">
        <Search className="absolute start-3 top-2 w-3.5 h-3.5 text-muted-foreground" />
        <Input
          placeholder={t('properties.filterPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="ps-8 h-8 text-xs/4 rounded-lg border-border bg-transparent"
        />
      </div>

      <div className={cn(SETTINGS_CARD, 'max-h-[60vh] overflow-y-auto')}>
        {visibleDefs.length === 0 && (
          <p className="text-xs/4 text-muted-foreground py-4 text-center">
            {t('properties.noMatch', { query: search })}
          </p>
        )}
        {visibleDefs.map((def) => {
          const isExpanded = expandedDef === def.name
          const hasOptions = OPTION_TYPES.has(def.type)
          const used = usage.get(def.name)
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- def.type is a string in the IPC DTO; unknown types fall through to the undefined config handled below
          const config = PROPERTY_TYPE_CONFIG[def.type as keyof typeof PROPERTY_TYPE_CONFIG]
          const options = parseOptions(def.options)
          const categories = def.type === 'status' ? parseCategories(def.options) : null
          const optionCount = categories
            ? STATUS_CATEGORY_ORDER.reduce(
                (sum, key) => sum + (categories[key]?.options.length ?? 0),
                0
              )
            : options.length
          const typeLabel = tNotes(`properties.types.${def.type}`, {
            defaultValue: config?.label ?? def.type
          })

          return (
            <div key={def.name}>
              {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- row header toggles an accordion; the chevron control inside is the keyboard path */}
              <div
                className="flex items-center justify-between min-h-11 py-2 shrink-0 group cursor-pointer"
                onClick={() => setExpandedDef(isExpanded ? null : def.name)}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {isExpanded ? (
                    <ChevronUp className="w-3 h-3 text-muted-foreground shrink-0" />
                  ) : (
                    <ChevronDown className="w-3 h-3 text-muted-foreground shrink-0" />
                  )}
                  <span className="text-[13px]/4 text-foreground truncate">
                    {getPropertyLabel(def.name)}
                  </span>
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
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          onClick={(e) => e.stopPropagation()}
                          aria-label={t('properties.v2.actionsAria', {
                            name: getPropertyLabel(def.name)
                          })}
                          className="p-1 rounded text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:text-foreground transition-all"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onClick={() => setDeleteTarget(def.name)}
                          className="text-destructive focus:text-destructive"
                        >
                          <Trash2 className="w-4 h-4 me-2" />
                          {t('properties.actions.deleteProperty')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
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
                                onClick={() => {
                                  setAddingStatusOption({
                                    propertyName: def.name,
                                    categoryKey: catKey
                                  })
                                  setNewOptionName('')
                                }}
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
                                propertyName={def.name}
                                isEditing={
                                  editingOption?.propertyName === def.name &&
                                  editingOption?.oldValue === opt.value
                                }
                                editValue={editValue}
                                editInputRef={editInputRef}
                                onStartEdit={() => {
                                  setEditingOption({
                                    propertyName: def.name,
                                    oldValue: opt.value
                                  })
                                  setEditValue(opt.value)
                                }}
                                onEditChange={setEditValue}
                                onConfirmEdit={() =>
                                  void handleRenameOption(def.name, opt.value, editValue)
                                }
                                onCancelEdit={() => setEditingOption(null)}
                                onRemove={() => void handleRemoveOption(def.name, opt.value)}
                                onColorClick={() =>
                                  setColorEdit({
                                    propertyName: def.name,
                                    optionValue: opt.value
                                  })
                                }
                              />
                            ))}
                            {addingStatusOption?.propertyName === def.name &&
                              addingStatusOption.categoryKey === catKey && (
                                <div className="flex items-center gap-2 ps-5 py-1">
                                  <Input
                                    ref={addInputRef}
                                    value={newOptionName}
                                    onChange={(e) => setNewOptionName(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter')
                                        void handleAddStatusOption(def.name, catKey)
                                      if (e.key === 'Escape') setAddingStatusOption(null)
                                    }}
                                    onBlur={() => {
                                      if (!newOptionName.trim()) setAddingStatusOption(null)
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
                          propertyName={def.name}
                          isEditing={
                            editingOption?.propertyName === def.name &&
                            editingOption?.oldValue === opt.value
                          }
                          editValue={editValue}
                          editInputRef={editInputRef}
                          onStartEdit={() => {
                            setEditingOption({ propertyName: def.name, oldValue: opt.value })
                            setEditValue(opt.value)
                          }}
                          onEditChange={setEditValue}
                          onConfirmEdit={() =>
                            void handleRenameOption(def.name, opt.value, editValue)
                          }
                          onCancelEdit={() => setEditingOption(null)}
                          onRemove={() => void handleRemoveOption(def.name, opt.value)}
                          onColorClick={() =>
                            setColorEdit({ propertyName: def.name, optionValue: opt.value })
                          }
                        />
                      ))}
                  {hasOptions && def.type !== 'status' && (
                    <>
                      {addingOption === def.name ? (
                        <div className="flex items-center gap-2 ps-5 py-1">
                          <Input
                            ref={addInputRef}
                            value={newOptionName}
                            onChange={(e) => setNewOptionName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleAddOption(def.name)
                              if (e.key === 'Escape') setAddingOption(null)
                            }}
                            onBlur={() => {
                              if (!newOptionName.trim()) setAddingOption(null)
                            }}
                            placeholder={t('properties.optionNamePlaceholder')}
                            className="h-6 text-[13px]/4 px-1.5 flex-1"
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setAddingOption(def.name)
                            setNewOptionName('')
                          }}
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
        })}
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

function OptionRow({
  option,
  propertyName: _propertyName,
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
  propertyName: string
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
