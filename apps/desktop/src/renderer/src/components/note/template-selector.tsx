/**
 * TemplateSelector Component
 *
 * A refined, editorial-style dialog for selecting a template when creating a new note.
 * Lazy-loads templates only while open (`autoLoad: isOpen`) and threshold-gates
 * `@tanstack/react-virtual` virtualization when template lists grow large.
 */

import { useState, useMemo, useCallback, useRef, useLayoutEffect, useEffect } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SelectableListSection, SelectableListItem } from '@/components/ui/selectable-list'
import { LabeledCheckbox } from '@/components/ui/labeled-checkbox'
import { PrimaryActionButton } from '@/components/ui/primary-action-button'
import { Search, Lock, Sparkles, PenLine } from '@/lib/icons'
import { useTemplates } from '@/hooks/use-templates'
import type { TemplateListItem } from '@/services/templates-service'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  ownsArrowKeys,
  useSearchScrollReset
} from '@/components/tasks/virtual-picker-utils'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'

export const TEMPLATE_SELECTOR_VIRTUALIZE_THRESHOLD = 30
const TEMPLATE_ROW_HEIGHT_PX = 58
const TEMPLATE_VIRTUAL_OVERSCAN = 5
const TEMPLATE_VIRTUAL_INITIAL_RECT: Rect = { width: 532, height: 340 }

const observeTemplateScrollRect = createObserveScrollElementRect(TEMPLATE_VIRTUAL_INITIAL_RECT)

interface TemplateSelectorProps {
  /** Whether the dialog is open */
  isOpen: boolean
  /** Callback when dialog is closed */
  onClose: () => void
  /** Callback when a template is selected */
  onSelect: (templateId: string | null) => void
  /** Current folder path (for "Set as folder default" option) */
  folderPath?: string
  /** Callback when "Set as folder default" is selected */
  onSetFolderDefault?: (templateId: string) => void
  /** Whether this is a journal context (shows "Set as journal default" option) */
  isJournalContext?: boolean
  /** Current journal default template ID */
  journalDefaultTemplateId?: string | null
  /** Callback when "Set as journal default" is selected */
  onSetJournalDefault?: (templateId: string) => void
  /** Apply-to-existing-note mode: hides default checkboxes, relabels primary button */
  applyMode?: boolean
}

interface VirtualizedTemplateSectionItemsProps {
  templates: readonly TemplateListItem[]
  selectedId: string | null
  search: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
  navScrollSeq: number
  isBuiltInSection?: boolean
  precedingCount?: number
}

function VirtualizedTemplateSectionItems({
  templates,
  selectedId,
  search,
  scrollRef,
  resetScrollOnMount,
  navScrollSeq,
  isBuiltInSection = false,
  precedingCount = 0
}: VirtualizedTemplateSectionItemsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)

  const measureScrollMargin = useCallback(() => {
    const container = containerRef.current
    const scroller = scrollRef.current
    if (!container || !scroller) return
    const scrollerRect = scroller.getBoundingClientRect()
    if (scrollerRect.height > 0) {
      const containerRect = container.getBoundingClientRect()
      const margin = Math.max(
        0,
        Math.round(containerRect.top - scrollerRect.top + scroller.scrollTop)
      )
      setScrollMargin((prev) => (Math.abs(prev - margin) >= 1 ? margin : prev))
    }
  }, [scrollRef])

  useLayoutEffect(() => {
    measureScrollMargin()
  }, [measureScrollMargin, search, templates.length, precedingCount])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    const container = containerRef.current
    const scroller = scrollRef.current
    if (!container || !scroller) return undefined
    const observer = new ResizeObserver(measureScrollMargin)
    observer.observe(container)
    observer.observe(scroller)
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild)
    if (container.parentElement) observer.observe(container.parentElement)
    return () => observer.disconnect()
  }, [scrollRef, measureScrollMargin])

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const selectedIndex = useMemo(() => {
    if (!selectedId) return -1
    return templates.findIndex((template) => template.id === selectedId)
  }, [templates, selectedId])

  const rowHeightPx = useMemo(() => Math.round(TEMPLATE_ROW_HEIGHT_PX * getRootFontScale()), [])
  const estimateSize = useCallback(() => rowHeightPx, [rowHeightPx])
  const getItemKey = useCallback((index: number) => templates[index]?.id ?? index, [templates])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, () => rowHeightPx),
    [rowHeightPx]
  )

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (selectedIndex < 0 || selectedIndex >= templates.length) return base
      if (base.includes(selectedIndex)) return base
      return [...base, selectedIndex].toSorted((a, b) => a - b)
    },
    [selectedIndex, templates.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: templates.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: TEMPLATE_VIRTUAL_OVERSCAN,
    scrollMargin,
    rangeExtractor,
    initialRect: TEMPLATE_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeTemplateScrollRect
  })

  const prevSearchRef = useRef(search)
  useLayoutEffect(() => {
    if (prevSearchRef.current === search) return
    prevSearchRef.current = search
    virtualizer.scrollToOffset(0)
  }, [search, virtualizer])

  const prevNavSeqRef = useRef(navScrollSeq)
  useLayoutEffect(() => {
    if (prevNavSeqRef.current === navScrollSeq) return
    prevNavSeqRef.current = navScrollSeq
    if (selectedIndex >= 0 && selectedIndex < templates.length) {
      if (selectedIndex === 0 && !isBuiltInSection) {
        virtualizer.scrollToOffset(0)
        if (scrollRef.current) scrollRef.current.scrollTop = 0
      } else {
        virtualizer.scrollToIndex(selectedIndex, { align: 'auto' })
      }
    }
  }, [navScrollSeq, selectedIndex, templates.length, isBuiltInSection, virtualizer, scrollRef])

  return (
    <div
      ref={containerRef}
      data-testid="template-selector-virtual"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const template = templates[virtualRow.index]
        if (!template) return null

        return (
          <div
            key={template.id}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0 pb-0.5"
            style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
          >
            <SelectableListItem
              id={template.id}
              label={template.name}
              description={template.description}
              icon={template.icon}
              badge={
                isBuiltInSection ? (
                  <Lock className="w-3 h-3 text-muted-foreground/40 flex-shrink-0" />
                ) : undefined
              }
            />
          </div>
        )
      })}
    </div>
  )
}

export function TemplateSelector({
  isOpen,
  onClose,
  onSelect,
  folderPath,
  onSetFolderDefault,
  isJournalContext = false,
  journalDefaultTemplateId,
  onSetJournalDefault,
  applyMode = false
}: TemplateSelectorProps) {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')
  const { templates, isLoading } = useTemplates({ autoLoad: isOpen })
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>('blank')
  const [setAsFolderDefault, setSetAsFolderDefault] = useState(false)
  const [setAsJournalDefault, setSetAsJournalDefault] = useState(false)
  const [builtInCollapsed, setBuiltInCollapsed] = useState(true)
  const [navScrollSeq, setNavScrollSeq] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Filter templates based on search
  const filteredTemplates = useMemo(() => {
    if (!search.trim()) return templates

    const searchLower = search.toLowerCase()
    return templates.filter(
      (template) =>
        template.name.toLowerCase().includes(searchLower) ||
        template.description?.toLowerCase().includes(searchLower)
    )
  }, [templates, search])

  // Separate built-in and custom templates
  const builtInTemplates = useMemo(
    () => filteredTemplates.filter((template) => template.isBuiltIn),
    [filteredTemplates]
  )
  const customTemplates = useMemo(
    () => filteredTemplates.filter((template) => !template.isBuiltIn),
    [filteredTemplates]
  )

  const navigableTemplates = useMemo(
    () => (builtInCollapsed ? customTemplates : [...customTemplates, ...builtInTemplates]),
    [builtInCollapsed, customTemplates, builtInTemplates]
  )

  const virtualizeCustom = customTemplates.length >= TEMPLATE_SELECTOR_VIRTUALIZE_THRESHOLD
  const virtualizeBuiltIn = builtInTemplates.length >= TEMPLATE_SELECTOR_VIRTUALIZE_THRESHOLD
  const resetCustomScrollOnMount = useSearchScrollReset(scrollRef, search, virtualizeCustom)
  const resetBuiltInScrollOnMount = useSearchScrollReset(scrollRef, search, virtualizeBuiltIn)

  const prevNonVirtNavSeqRef = useRef(navScrollSeq)
  useLayoutEffect(() => {
    if (prevNonVirtNavSeqRef.current === navScrollSeq) return
    prevNonVirtNavSeqRef.current = navScrollSeq
    const scroller = scrollRef.current
    if (!scroller) return
    if (selectedId && customTemplates[0]?.id === selectedId) {
      scroller.scrollTop = 0
    }
    const selectedEl = scroller.querySelector<HTMLElement>('[data-selected="true"]')
    if (
      selectedEl &&
      !selectedEl.closest('[data-testid="template-selector-virtual"]') &&
      typeof selectedEl.scrollIntoView === 'function'
    ) {
      selectedEl.scrollIntoView({ block: 'nearest' })
    }
  }, [navScrollSeq, selectedId, customTemplates])

  const commitSelect = useCallback(
    (targetId: string | null) => {
      onSelect(targetId)

      // Set as folder default if checkbox is checked
      if (setAsFolderDefault && targetId && onSetFolderDefault) {
        onSetFolderDefault(targetId)
      }

      // Set as journal default if checkbox is checked
      if (setAsJournalDefault && targetId && onSetJournalDefault) {
        onSetJournalDefault(targetId)
      }

      // Reset state
      setSearch('')
      setSelectedId('blank')
      setSetAsFolderDefault(false)
      setSetAsJournalDefault(false)
      setBuiltInCollapsed(true)
    },
    [setAsFolderDefault, setAsJournalDefault, onSelect, onSetFolderDefault, onSetJournalDefault]
  )

  const handleSelect = useCallback(() => {
    commitSelect(selectedId)
  }, [commitSelect, selectedId])

  const handleClose = useCallback(() => {
    setSearch('')
    setSelectedId('blank')
    setSetAsFolderDefault(false)
    setSetAsJournalDefault(false)
    setBuiltInCollapsed(true)
    onClose()
  }, [onClose])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.key === 'Process') return
      const count = navigableTemplates.length
      const hasModifier = e.altKey || e.ctrlKey || e.metaKey

      if (!hasModifier && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (count === 0) return
        e.preventDefault()
        const currentIndex = selectedId
          ? navigableTemplates.findIndex((tpl) => tpl.id === selectedId)
          : -1
        const nextIndex =
          e.key === 'ArrowDown'
            ? currentIndex === -1
              ? 0
              : (currentIndex + 1) % count
            : currentIndex === -1
              ? count - 1
              : (currentIndex - 1 + count) % count
        setSelectedId(navigableTemplates[nextIndex].id)
        setNavScrollSeq((seq) => seq + 1)
        return
      }

      if (!hasModifier && (e.key === 'Home' || e.key === 'End') && !ownsArrowKeys(e.target)) {
        if (count === 0) return
        e.preventDefault()
        setSelectedId(navigableTemplates[e.key === 'Home' ? 0 : count - 1].id)
        setNavScrollSeq((seq) => seq + 1)
        return
      }

      if (
        e.key === 'Enter' &&
        e.target instanceof HTMLInputElement &&
        e.target.type !== 'checkbox'
      ) {
        e.preventDefault()
        if (count === 0) return
        const resolvedId =
          selectedId && navigableTemplates.some((tpl) => tpl.id === selectedId)
            ? selectedId
            : navigableTemplates[0].id
        commitSelect(resolvedId)
      }
    },
    [navigableTemplates, selectedId, commitSelect]
  )

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent
        onKeyDown={handleKeyDown}
        className={cn(
          'sm:max-w-[580px] flex flex-col p-0 gap-0',
          'bg-background',
          'border-border/60',
          'shadow-2xl shadow-stone-900/10 dark:shadow-black/40'
        )}
      >
        {/* Decorative header accent */}
        <div className="absolute top-0 start-0 end-0 h-1 bg-gradient-to-r from-amber-600/80 via-orange-500/60 to-amber-600/80" />

        {/* Header with editorial styling */}
        <DialogHeader className="px-6 pt-7 pb-4 relative">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-100 to-orange-100 dark:from-amber-900/40 dark:to-orange-900/30 flex items-center justify-center border border-amber-200/50 dark:border-amber-800/30 shadow-sm">
              <PenLine className="w-5 h-5 text-amber-700 dark:text-amber-400" />
            </div>
            <div>
              <DialogTitle className="text-xl font-semibold tracking-tight text-foreground">
                {applyMode ? t('templateSelector.applyTitle') : t('templateSelector.title')}
              </DialogTitle>
              <DialogDescription className="text-muted-foreground text-sm mt-0.5">
                {applyMode
                  ? t('templateSelector.applyDescription')
                  : t('templateSelector.description')}
              </DialogDescription>
            </div>
          </div>

          {/* Decorative flourish */}
          <div className="absolute end-6 top-6 opacity-[0.04] dark:opacity-[0.03]">
            <svg width="80" height="80" viewBox="0 0 80 80" fill="currentColor">
              <path d="M40 0C40 22.0914 22.0914 40 0 40C22.0914 40 40 57.9086 40 80C40 57.9086 57.9086 40 80 40C57.9086 40 40 22.0914 40 0Z" />
            </svg>
          </div>
        </DialogHeader>

        {/* Search input with refined styling */}
        <div className="px-6 pb-4">
          <div className="relative group">
            <Search className="absolute start-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground/50 transition-colors group-focus-within:text-amber-600 dark:group-focus-within:text-amber-500" />
            <Input
              placeholder={t('templateSelector.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={cn(
                'ps-10 h-11',
                'bg-card/50',
                'border-border',
                'focus:border-amber-400 dark:focus:border-amber-600',
                'placeholder:text-muted-foreground/50',
                'transition-all duration-200'
              )}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- deliberate focus on open of a dialog/inline editor/search field the user just invoked
              autoFocus
            />
          </div>
        </div>

        {/* Template list */}
        <div ref={scrollRef} className="h-[340px] min-h-24 px-6 overflow-y-auto">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-3">
              <div className="w-8 h-8 border-2 border-amber-200 dark:border-amber-800 border-t-amber-500 dark:border-t-amber-500 rounded-full animate-spin" />
              <span className="text-sm">{t('templateSelector.loading')}</span>
            </div>
          ) : filteredTemplates.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
              <Search className="w-10 h-10 opacity-30" />
              <span className="text-sm">{t('templateSelector.empty')}</span>
            </div>
          ) : (
            <div className="space-y-6 py-2 pb-4">
              {/* Custom templates first */}
              {customTemplates.length > 0 && (
                <SelectableListSection
                  title={t('templateSelector.myTemplates')}
                  count={customTemplates.length}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                >
                  {virtualizeCustom ? (
                    <VirtualizedTemplateSectionItems
                      templates={customTemplates}
                      selectedId={selectedId}
                      search={search}
                      scrollRef={scrollRef}
                      resetScrollOnMount={resetCustomScrollOnMount}
                      navScrollSeq={navScrollSeq}
                    />
                  ) : (
                    customTemplates.map((template) => (
                      <SelectableListItem
                        key={template.id}
                        id={template.id}
                        label={template.name}
                        description={template.description}
                        icon={template.icon}
                      />
                    ))
                  )}
                </SelectableListSection>
              )}

              {/* Built-in templates - collapsible, hidden by default */}
              {builtInTemplates.length > 0 && (
                <SelectableListSection
                  title={t('templateSelector.essentials')}
                  icon={<Sparkles className="w-3.5 h-3.5" />}
                  count={builtInTemplates.length}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  collapsible
                  defaultCollapsed
                  collapsed={builtInCollapsed}
                  onCollapsedChange={setBuiltInCollapsed}
                >
                  {virtualizeBuiltIn ? (
                    <VirtualizedTemplateSectionItems
                      templates={builtInTemplates}
                      selectedId={selectedId}
                      search={search}
                      scrollRef={scrollRef}
                      resetScrollOnMount={resetBuiltInScrollOnMount}
                      navScrollSeq={navScrollSeq}
                      isBuiltInSection
                      precedingCount={customTemplates.length}
                    />
                  ) : (
                    builtInTemplates.map((template) => (
                      <SelectableListItem
                        key={template.id}
                        id={template.id}
                        label={template.name}
                        description={template.description}
                        icon={template.icon}
                        badge={<Lock className="w-3 h-3 text-muted-foreground/40 flex-shrink-0" />}
                      />
                    ))
                  )}
                </SelectableListSection>
              )}
            </div>
          )}
        </div>

        {/* Footer with refined actions */}
        <div className={cn('px-6 py-4 border-t', 'bg-muted/30', 'border-border/60')}>
          <div className="flex items-center justify-between">
            {/* Set as default checkboxes */}
            <div className="flex flex-col gap-1.5">
              {!applyMode && (
                <>
                  {/* Folder default checkbox - for notes */}
                  {folderPath && onSetFolderDefault && (
                    <LabeledCheckbox
                      checked={setAsFolderDefault}
                      onCheckedChange={setSetAsFolderDefault}
                      label={t('templateSelector.setFolderDefault')}
                    />
                  )}
                  {/* Journal default checkbox - for journal context */}
                  {isJournalContext &&
                    onSetJournalDefault &&
                    selectedId &&
                    selectedId !== 'blank' && (
                      <LabeledCheckbox
                        checked={setAsJournalDefault}
                        onCheckedChange={setSetAsJournalDefault}
                        label={
                          journalDefaultTemplateId === selectedId
                            ? 'Current journal default'
                            : 'Set as journal default'
                        }
                        disabled={journalDefaultTemplateId === selectedId}
                      />
                    )}
                  {/* Empty div for spacing when no checkbox is shown */}
                  {!folderPath &&
                    !onSetFolderDefault &&
                    (!isJournalContext || !onSetJournalDefault) && <div />}
                </>
              )}
            </div>

            <div className="flex gap-2.5">
              <Button variant="outline" onClick={handleClose} className="px-4">
                {tCommon('button.cancel')}
              </Button>
              <PrimaryActionButton onClick={handleSelect}>
                <PenLine className="w-4 h-4" />
                {applyMode
                  ? t('templateSelector.applyToNote')
                  : isJournalContext
                    ? t('templateSelector.useTemplate')
                    : t('templateSelector.createNote')}
              </PrimaryActionButton>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export default TemplateSelector
