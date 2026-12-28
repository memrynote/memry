import {
  memo,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode
} from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { Button } from '@/components/ui/button'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { FileText, Plus, MoreHorizontal, Pencil, Copy, Trash2, Lock } from '@/lib/icons'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { useTemplates } from '@/hooks/use-templates'
import { useTabActions } from '@/contexts/tabs'
import { useSettingsModal } from '@/contexts/settings-modal-context'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import {
  SettingsHeader,
  SettingsGroupHeading,
  SETTINGS_CARD
} from '@/components/settings/settings-primitives'

export const TEMPLATES_VIRTUALIZE_THRESHOLD = 30
const TEMPLATE_ROW_HEIGHT_PX = 44
const TEMPLATE_VIRTUAL_OVERSCAN = 6
const TEMPLATE_VIRTUAL_INITIAL_RECT: Rect = { width: 560, height: 480 }

const ACTIONS_TRIGGER_CLASS =
  'p-1 rounded-sm text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

interface TemplateRowItem {
  id: string
  name: string
  description?: string
  icon?: string | null
  isBuiltIn: boolean
}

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
      cb(TEMPLATE_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

export function TemplatesSettings() {
  const { t } = useT('settings')
  const { t: tCommon } = useT('common')
  const { templates, isLoading, deleteTemplate, duplicateTemplate } = useTemplates()
  const { openTab } = useTabActions()
  const { close: closeSettings } = useSettingsModal()
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)
  const [duplicateName, setDuplicateName] = useState('')
  const [duplicateId, setDuplicateId] = useState<string | null>(null)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const builtInTemplates = useMemo(() => templates.filter((tpl) => tpl.isBuiltIn), [templates])
  const customTemplates = useMemo(() => templates.filter((tpl) => !tpl.isBuiltIn), [templates])
  const customTemplateIds = useMemo(
    () => new Set(customTemplates.map((tpl) => tpl.id)),
    [customTemplates]
  )

  // Clear open menu state if the target template disappears while its menu is open
  // so a deleted row never leaves stale state or traps Radix modal pointer-events.
  if (openMenuId !== null && !customTemplateIds.has(openMenuId)) {
    setOpenMenuId(null)
  }
  const activeMenuId = openMenuId !== null && customTemplateIds.has(openMenuId) ? openMenuId : null

  const handleMenuOpenChange = useCallback((templateId: string, open: boolean) => {
    setOpenMenuId((current) => {
      if (open) return templateId
      return current === templateId ? null : current
    })
  }, [])

  const handleCreateTemplate = useCallback(() => {
    closeSettings()
    openTab({
      type: 'template-editor',
      title: t('templates.newTemplateTitle'),
      icon: 'file-text',
      path: '/templates/new',
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false
    })
  }, [closeSettings, openTab, t])

  const handleEditTemplate = useCallback(
    (id: string, name: string) => {
      setOpenMenuId(null)
      closeSettings()
      openTab({
        type: 'template-editor',
        title: name,
        icon: 'file-text',
        path: `/templates/${id}`,
        entityId: id,
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    },
    [closeSettings, openTab]
  )

  const handleRequestDuplicate = useCallback(
    (id: string, name: string) => {
      setOpenMenuId(null)
      setDuplicateId(id)
      setDuplicateName(t('templates.copySuffix', { name }))
    },
    [t]
  )

  const handleRequestDelete = useCallback((id: string) => {
    setOpenMenuId(null)
    setDeleteConfirm(id)
  }, [])

  const handleDeleteTemplate = useCallback(async () => {
    if (!deleteConfirm) return

    const targetId = deleteConfirm
    const success = await deleteTemplate(targetId)
    if (success) {
      setOpenMenuId((current) => (current === targetId ? null : current))
      toast.success(t('templates.toasts.deleted'))
    } else {
      toast.error(t('templates.toasts.deleteFailed'))
    }
    setDeleteConfirm(null)
  }, [deleteConfirm, deleteTemplate, t])

  const handleDuplicateTemplate = useCallback(async () => {
    if (!duplicateId || !duplicateName.trim()) return

    const result = await duplicateTemplate(duplicateId, duplicateName.trim())
    if (result) {
      toast.success(t('templates.toasts.duplicated'))
    } else {
      toast.error(t('templates.toasts.duplicateFailed'))
    }
    setDuplicateId(null)
    setDuplicateName('')
  }, [duplicateId, duplicateName, duplicateTemplate, t])

  const isVirtualized = customTemplates.length >= TEMPLATES_VIRTUALIZE_THRESHOLD

  return (
    <div className="flex flex-col text-xs/4">
      <SettingsHeader
        title={t('templates.header.title')}
        subtitle={t('templates.header.subtitle')}
      />

      {isLoading ? (
        <div className="text-muted-foreground text-xs/4 py-4">{t('templates.loading')}</div>
      ) : (
        <>
          <TemplateGroup
            label={t('templates.v2.groups.mine')}
            cardRef={isVirtualized ? scrollRef : undefined}
            cardTestId={isVirtualized ? 'templates-virtual-scroll' : undefined}
            cardClassName={
              isVirtualized ? 'max-h-[60vh] overflow-y-auto [scrollbar-gutter:stable]' : undefined
            }
            action={
              <Button
                type="button"
                onClick={handleCreateTemplate}
                variant="outline"
                size="sm"
                className="h-auto gap-1 py-1 px-2 text-xs/4 font-normal shadow-none"
              >
                <Plus className="size-3" />
                {t('templates.v2.new')}
              </Button>
            }
          >
            {customTemplates.length === 0 ? (
              <div className="flex flex-col justify-center gap-0.5 min-h-14 py-3">
                <span className="text-[13px]/4 text-foreground">{t('templates.empty.title')}</span>
                <span className="text-xs/4 text-muted-foreground">
                  {t('templates.empty.description')}
                </span>
              </div>
            ) : isVirtualized ? (
              <VirtualizedTemplateList
                items={customTemplates}
                scrollRef={scrollRef}
                activeMenuId={activeMenuId}
                onSelect={handleEditTemplate}
                onEdit={handleEditTemplate}
                onDuplicate={handleRequestDuplicate}
                onDelete={handleRequestDelete}
                onMenuOpenChange={handleMenuOpenChange}
              />
            ) : (
              customTemplates.map((template) => (
                <TemplateRow
                  key={template.id}
                  template={template}
                  isMenuOpen={activeMenuId === template.id}
                  onSelect={handleEditTemplate}
                  onEdit={handleEditTemplate}
                  onDuplicate={handleRequestDuplicate}
                  onDelete={handleRequestDelete}
                  onMenuOpenChange={handleMenuOpenChange}
                />
              ))
            )}
          </TemplateGroup>

          {builtInTemplates.length > 0 && (
            <TemplateGroup label={t('templates.groups.builtIn')}>
              {builtInTemplates.map((template) => (
                <TemplateRow
                  key={template.id}
                  template={template}
                  isMenuOpen={false}
                  onSelect={handleEditTemplate}
                  onEdit={handleEditTemplate}
                  onDuplicate={handleRequestDuplicate}
                  onDelete={null}
                  onMenuOpenChange={handleMenuOpenChange}
                />
              ))}
            </TemplateGroup>
          )}
        </>
      )}

      <AlertDialog open={!!deleteConfirm} onOpenChange={() => setDeleteConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('templates.dialogs.delete.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('templates.dialogs.delete.description')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('button.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleDeleteTemplate()}
              className="bg-destructive text-destructive-foreground"
            >
              {tCommon('button.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!duplicateId} onOpenChange={() => setDuplicateId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('templates.dialogs.duplicate.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('templates.dialogs.duplicate.description')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-4">
            <Input
              value={duplicateName}
              onChange={(e) => setDuplicateName(e.target.value)}
              placeholder={t('templates.dialogs.duplicate.placeholder')}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the duplicate dialog exists to type a name, so its input takes focus on open
              autoFocus
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('button.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleDuplicateTemplate()}>
              {t('templates.actions.duplicate')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

interface VirtualizedTemplateListProps {
  items: readonly TemplateRowItem[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  activeMenuId: string | null
  onSelect: (id: string, name: string) => void
  onEdit: (id: string, name: string) => void
  onDuplicate: (id: string, name: string) => void
  onDelete: (id: string) => void
  onMenuOpenChange: (id: string, open: boolean) => void
}

function VirtualizedTemplateList({
  items,
  scrollRef,
  activeMenuId,
  onSelect,
  onEdit,
  onDuplicate,
  onDelete,
  onMenuOpenChange
}: VirtualizedTemplateListProps): React.JSX.Element {
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(() => scrollRef.current?.scrollTop ?? 0, [scrollRef])

  const pinnedIndex = useMemo(() => {
    if (!activeMenuId) return -1
    return items.findIndex((item) => item.id === activeMenuId)
  }, [items, activeMenuId])

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndex < 0 || pinnedIndex >= items.length) return base
      if (base.includes(pinnedIndex)) return base
      return [...base, pinnedIndex].toSorted((a, b) => a - b)
    },
    [pinnedIndex, items.length]
  )

  const estimatedRowHeight = useMemo(
    () => Math.round(TEMPLATE_ROW_HEIGHT_PX * getRootFontScale()),
    []
  )
  const estimateSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight])
  const getItemKey = useCallback((index: number) => items[index]?.id ?? index, [items])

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
    estimateSize,
    getItemKey,
    measureElement,
    overscan: TEMPLATE_VIRTUAL_OVERSCAN,
    rangeExtractor,
    initialRect: TEMPLATE_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeScrollElementRect
  })

  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized spacer inside SETTINGS_CARD
      role="list"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const template = items[virtualRow.index]
        if (!template) return null

        return (
          <div
            key={template.id}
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
            <TemplateRow
              template={template}
              isMenuOpen={activeMenuId === template.id}
              onSelect={onSelect}
              onEdit={onEdit}
              onDuplicate={onDuplicate}
              onDelete={onDelete}
              onMenuOpenChange={onMenuOpenChange}
            />
          </div>
        )
      })}
    </div>
  )
}

function TemplateGroup({
  label,
  action,
  cardRef,
  cardTestId,
  cardClassName,
  children
}: {
  label: string
  action?: ReactNode
  cardRef?: React.RefObject<HTMLDivElement | null>
  cardTestId?: string
  cardClassName?: string
  children: ReactNode
}) {
  return (
    <section aria-label={label} className="flex flex-col pb-9">
      <SettingsGroupHeading label={label} action={action} />
      <div ref={cardRef} data-testid={cardTestId} className={cn(SETTINGS_CARD, cardClassName)}>
        {children}
      </div>
    </section>
  )
}

interface TemplateActionsMenuProps {
  templateId: string
  templateName: string
  isOpen: boolean
  onOpenChange: (id: string, open: boolean) => void
  onEdit: (id: string, name: string) => void
  onDuplicate: (id: string, name: string) => void
  onDelete: ((id: string) => void) | null
}

/**
 * Single-active lazy Radix `<DropdownMenu>` trigger: closed rows render a plain
 * button so large template lists pay zero Radix/Popper mount cost until clicked,
 * while lifted `openMenuId` guarantees at most one menu mounts across the list.
 */
function TemplateActionsMenu({
  templateId,
  templateName,
  isOpen,
  onOpenChange,
  onEdit,
  onDuplicate,
  onDelete
}: TemplateActionsMenuProps): React.JSX.Element {
  const { t } = useT('settings')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const wasOpenRef = useRef(false)
  const interactedOutsideRef = useRef(false)
  const handedOffFocusRef = useRef(false)
  const onOpenChangeRef = useRef(onOpenChange)

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange
  }, [onOpenChange])

  // Clear lifted open-menu state if the row unmounts while its menu is open.
  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        onOpenChangeRef.current(templateId, false)
      }
    }
  }, [templateId])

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

  const ariaLabel = t('properties.v2.actionsAria', { name: templateName })

  if (!isOpen) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onOpenChange(templateId, true)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.stopPropagation()
            onOpenChange(templateId, true)
          }
        }}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={false}
        className={ACTIONS_TRIGGER_CLASS}
      >
        <MoreHorizontal className="size-3.5" />
      </button>
    )
  }

  return (
    <DropdownMenu open onOpenChange={(next) => onOpenChange(templateId, next)}>
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          onClick={(e) => e.stopPropagation()}
          aria-label={ariaLabel}
          className={ACTIONS_TRIGGER_CLASS}
        >
          <MoreHorizontal className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onInteractOutside={(e) => {
          if (!(e.target instanceof Node && triggerRef.current?.contains(e.target))) {
            interactedOutsideRef.current = true
          }
        }}
      >
        <DropdownMenuItem
          onClick={() => {
            handedOffFocusRef.current = true
            onEdit(templateId, templateName)
          }}
        >
          <Pencil className="w-4 h-4 me-2" />
          {t('templates.actions.edit')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            handedOffFocusRef.current = true
            onDuplicate(templateId, templateName)
          }}
        >
          <Copy className="w-4 h-4 me-2" />
          {t('templates.actions.duplicate')}
        </DropdownMenuItem>
        {onDelete && (
          <DropdownMenuItem
            onClick={() => {
              handedOffFocusRef.current = true
              onDelete(templateId)
            }}
            className="text-destructive"
          >
            <Trash2 className="w-4 h-4 me-2" />
            {t('templates.actions.delete')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface TemplateRowProps {
  template: TemplateRowItem
  isMenuOpen: boolean
  onSelect: (id: string, name: string) => void
  onEdit: (id: string, name: string) => void
  onDuplicate: (id: string, name: string) => void
  onDelete: ((id: string) => void) | null
  onMenuOpenChange: (id: string, open: boolean) => void
}

const TemplateRow = memo(function TemplateRow({
  template,
  isMenuOpen,
  onSelect,
  onEdit,
  onDuplicate,
  onDelete,
  onMenuOpenChange
}: TemplateRowProps) {
  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- card with nested controls cannot be a native button
      role="button"
      tabIndex={0}
      aria-label={template.name}
      onClick={() => onSelect(template.id, template.name)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(template.id, template.name)
        }
      }}
      className="flex items-center justify-between min-h-11 py-2.5 shrink-0 group cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="flex items-center justify-center size-4 shrink-0 text-xs/4 text-muted-foreground">
          {template.icon ? (
            <NoteIconDisplay
              value={template.icon}
              className="size-3.5"
              customIconClassName="size-3.5"
            />
          ) : (
            <FileText className="size-3.5" />
          )}
        </span>
        <span className="max-w-1/2 shrink-0 truncate text-[13px]/4 text-foreground">
          {template.name}
        </span>
        {template.description && (
          <span className="min-w-0 truncate text-xs/4 text-muted-foreground">
            {template.description}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0 ms-4">
        {template.isBuiltIn ? (
          <Lock className="size-3 text-muted-foreground/60" />
        ) : (
          <TemplateActionsMenu
            templateId={template.id}
            templateName={template.name}
            isOpen={isMenuOpen}
            onOpenChange={onMenuOpenChange}
            onEdit={onEdit}
            onDuplicate={onDuplicate}
            onDelete={onDelete}
          />
        )}
      </div>
    </div>
  )
})
