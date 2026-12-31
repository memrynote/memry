import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { FolderKanban, Home } from '@/lib/icons'
import { ProjectIcon } from '@/components/tasks/project-icon'
import { cn } from '@/lib/utils'
import { Picker, usePickerContext, usePickerSearch } from '@/components/ui/picker'
import { ProjectCreateFooter, useProjectQuickCreate } from './use-project-quick-create'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  useSearchScrollReset,
  useVirtualFocusRequest,
  useVirtualRowKeyboardNav
} from './virtual-picker-utils'
import type { Project } from '@/data/tasks-data'
import { useT } from '@memry/i18n/renderer'

// Sentinel value for the "All projects" option (mapped back to null on change).
const ALL_VALUE = '__all__'

export const PROJECT_PICKER_VIRTUALIZE_THRESHOLD = 30
const PROJECT_ROW_HEIGHT_PX = 28
const PROJECT_LIST_PADDING_PX = 4
const PROJECT_VIRTUAL_OVERSCAN = 4
const PROJECT_VIRTUAL_INITIAL_RECT: Rect = { width: 256, height: 288 }
const PROJECT_SEARCH_FIELDS: (keyof Project)[] = ['name']

const observeProjectScrollRect = createObserveScrollElementRect(PROJECT_VIRTUAL_INITIAL_RECT)

export interface ProjectPickerProps {
  /** Selected project id; null = "All projects" scope (only meaningful with includeAllOption). */
  value: string | null
  /** Called with a project id on select, or null when the "All projects" option is chosen. */
  onChange: (projectId: string | null) => void
  projects: Project[]
  /** Render the leading "All projects" (null) option. Default false. */
  includeAllOption?: boolean
  /** Label for the all-option and the empty-trigger text. Default page.projectScope.allProjects. */
  allOptionLabel?: string
  /** Render a search header and filter the list by name. Default false. */
  searchable?: boolean
  /** Show per-project task counts (parent-computed). Default false. */
  showCounts?: boolean
  /** id -> count. Used when showCounts is set; the component does not compute counts. */
  taskCountByProject?: Record<string, number>
  /** Show the built-in create-project footer. Default true (no-op outside tasks context). */
  allowCreate?: boolean
  /** Trailing per-row actions slot (edit/archive/delete menu, edit-on-hover, …). */
  renderItemActions?: (project: Project) => React.ReactNode
  /** The project Tasks opens on; null = "All projects". Read only with onDefaultProjectChange. */
  defaultProjectId?: string | null
  /** Renders a per-row "open here by default" toggle. Called with null for "All projects". */
  onDefaultProjectChange?: (projectId: string | null) => void
  /** 'button' = bordered button+chevron; 'badge' = compact inline color badge (task rows). */
  triggerVariant?: 'button' | 'badge'
  showTriggerIcon?: boolean
  /** Dropdown content width. Defaults to 'auto' for badge, 'trigger' for button. */
  contentWidth?: 'auto' | 'trigger' | number
  /** Trigger text when nothing selected (button variant). */
  placeholder?: string
  /** Greys out the trigger and stops it opening, e.g. while a form is saving. */
  disabled?: boolean
  className?: string
  /** Controlled open state, for a host that opens the picker from the keyboard. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

const ProjectIndicator = ({ project }: { project: Project }): React.JSX.Element => (
  <ProjectIcon
    icon={project.icon}
    className="size-4 shrink-0"
    color={project.color}
    fallback={
      <span
        className="size-3 shrink-0 rounded-full"
        style={{ backgroundColor: project.color }}
        aria-hidden="true"
      />
    }
  />
)

interface DefaultProjectToggleProps {
  name: string
  isDefault: boolean
  onToggle: () => void
}

// Picker rows are <button>s, so this is a span with button semantics rather than
// a nested <button>. stopPropagation keeps activation from selecting the row.
// Uses native `title` + `aria-label` instead of mounting a Radix Tooltip tree per row.
const DefaultProjectToggle = ({
  name,
  isDefault,
  onToggle
}: DefaultProjectToggleProps): React.JSX.Element => {
  const { t: tTasks } = useT('tasks')
  const tooltipText = isDefault
    ? tTasks('page.projectScope.defaultProject')
    : tTasks('page.projectScope.setAsDefault')

  return (
    <span
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
      role="button"
      tabIndex={0}
      aria-pressed={isDefault}
      aria-label={tTasks('page.projectScope.openByDefault', { name })}
      title={tooltipText}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        e.stopPropagation()
        onToggle()
      }}
      className={cn(
        'flex items-center justify-center rounded-sm p-0.5 transition-opacity hover:bg-accent focus-visible:opacity-100 focus-visible:outline-none',
        isDefault ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
      )}
    >
      <Home
        className={cn(
          'size-3',
          isDefault ? 'fill-current text-text-secondary' : 'text-text-tertiary'
        )}
      />
    </span>
  )
}

type ProjectPickerRow =
  | { kind: 'all'; key: string; value: string; label: string }
  | { kind: 'project'; key: string; value: string; project: Project }

interface VirtualizedProjectRowsProps {
  rows: readonly ProjectPickerRow[]
  selectedValue: string | null
  searchQuery: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
  renderDefaultToggle: (projectId: string | null, name: string) => React.ReactNode
  renderItemTrailing: (project: Project) => React.ReactNode
}

function VirtualizedProjectRows({
  rows,
  selectedValue,
  searchQuery,
  scrollRef,
  resetScrollOnMount,
  renderDefaultToggle,
  renderItemTrailing
}: VirtualizedProjectRowsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const didInitialScrollRef = useRef(false)

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const { rowKeys, keyIndexMap } = useMemo(() => {
    const keys: string[] = []
    const byKey = new Map<string, number>()
    for (let i = 0; i < rows.length; i++) {
      const key = rows[i].key
      keys.push(key)
      byKey.set(key, i)
    }
    return { rowKeys: keys, keyIndexMap: byKey }
  }, [rows])

  const selectedRowIndex = selectedValue ? (keyIndexMap.get(selectedValue) ?? -1) : -1

  const { rowHeightPx, listPaddingPx } = useMemo(() => {
    const scale = getRootFontScale()
    return {
      rowHeightPx: Math.round(PROJECT_ROW_HEIGHT_PX * scale),
      listPaddingPx: Math.round(PROJECT_LIST_PADDING_PX * scale)
    }
  }, [])

  const estimateSize = useCallback(() => rowHeightPx, [rowHeightPx])
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, () => rowHeightPx),
    [rowHeightPx]
  )

  const [focusRequest, setFocusRequest] = useVirtualFocusRequest(searchQuery)
  const focusedRowIndex = focusRequest.key ? (keyIndexMap.get(focusRequest.key) ?? -1) : -1

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      const extras: number[] = []
      if (selectedRowIndex >= 0 && selectedRowIndex < rows.length) extras.push(selectedRowIndex)
      if (
        focusedRowIndex >= 0 &&
        focusedRowIndex < rows.length &&
        focusedRowIndex !== selectedRowIndex
      ) {
        extras.push(focusedRowIndex)
      }
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [selectedRowIndex, focusedRowIndex, rows.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: PROJECT_VIRTUAL_OVERSCAN,
    rangeExtractor,
    scrollMargin: listPaddingPx,
    scrollPaddingStart: listPaddingPx,
    scrollPaddingEnd: listPaddingPx,
    initialRect: PROJECT_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeProjectScrollRect
  })

  useVirtualRowKeyboardNav({
    containerRef,
    scrollRef,
    rowKeys,
    keyIndexMap,
    dataKeyAttr: 'data-project-key',
    searchQuery,
    virtualizer,
    focusRequest,
    setFocusRequest
  })

  useLayoutEffect(() => {
    if (didInitialScrollRef.current) return
    didInitialScrollRef.current = true
    if (resetScrollOnMount || searchQuery !== '' || selectedRowIndex <= 6) return
    if ((scrollRef.current?.scrollTop ?? 0) > 0) return
    virtualizer.scrollToIndex(selectedRowIndex, { align: 'center' })
  }, [resetScrollOnMount, searchQuery, selectedRowIndex, scrollRef, virtualizer])

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  return (
    <div
      ref={containerRef}
      data-testid="project-picker-virtual"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const row = rows[virtualRow.index]
        if (!row) return null

        return (
          <div
            key={row.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            {row.kind === 'all' ? (
              <Picker.Item
                value={ALL_VALUE}
                label={row.label}
                icon={
                  <span className="size-2.5 shrink-0 rounded-full border-[1.2px] border-solid border-border" />
                }
                indicator="check"
                trailing={renderDefaultToggle(null, row.label)}
                className="group w-full"
                aria-setsize={rows.length}
                aria-posinset={virtualRow.index + 1}
                data-project-key={row.key}
              />
            ) : (
              <Picker.Item
                value={row.project.id}
                label={row.project.name}
                icon={<ProjectIndicator project={row.project} />}
                indicator="check"
                indicatorColor={row.project.color}
                trailing={renderItemTrailing(row.project)}
                className="group w-full"
                aria-setsize={rows.length}
                aria-posinset={virtualRow.index + 1}
                data-project-key={row.key}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

interface ProjectPickerListProps {
  projects: Project[]
  searchable: boolean
  includeAllOption: boolean
  allOptionLabel: string
  showCounts: boolean
  taskCountByProject?: Record<string, number>
  renderItemActions?: (project: Project) => React.ReactNode
  defaultProjectId?: string | null
  onDefaultProjectChange?: (projectId: string | null) => void
}

// Rendered inside <Picker> so it can read the search query from context.
const ProjectPickerList = ({
  projects,
  searchable,
  includeAllOption,
  allOptionLabel,
  showCounts,
  taskCountByProject,
  renderItemActions,
  defaultProjectId,
  onDefaultProjectChange
}: ProjectPickerListProps): React.JSX.Element => {
  const { t: tTasks } = useT('tasks')
  const { searchQuery, value: contextValue } = usePickerContext()
  const scrollRef = useRef<HTMLDivElement>(null)
  const effectiveQuery = searchable ? searchQuery : ''
  const filtered = usePickerSearch(projects, PROJECT_SEARCH_FIELDS, effectiveQuery)

  // A default that no longer names an active project opens on "All projects".
  const effectiveDefaultId = useMemo(
    () => (defaultProjectId ? (projects.find((p) => p.id === defaultProjectId)?.id ?? null) : null),
    [projects, defaultProjectId]
  )

  const rows = useMemo<ProjectPickerRow[]>(() => {
    const result: ProjectPickerRow[] = []
    if (includeAllOption) {
      result.push({ kind: 'all', key: ALL_VALUE, value: ALL_VALUE, label: allOptionLabel })
    }
    for (const project of filtered) {
      result.push({ kind: 'project', key: project.id, value: project.id, project })
    }
    return result
  }, [includeAllOption, allOptionLabel, filtered])

  const isVirtualized = rows.length >= PROJECT_PICKER_VIRTUALIZE_THRESHOLD
  const resetScrollOnMount = useSearchScrollReset(scrollRef, effectiveQuery, isVirtualized)

  const defaultToggle = useCallback(
    (projectId: string | null, name: string): React.ReactNode => {
      if (!onDefaultProjectChange) return undefined
      const isDefault = effectiveDefaultId === projectId
      return (
        <DefaultProjectToggle
          name={name}
          isDefault={isDefault}
          onToggle={() => onDefaultProjectChange(isDefault ? null : projectId)}
        />
      )
    },
    [effectiveDefaultId, onDefaultProjectChange]
  )

  const itemTrailing = useCallback(
    (project: Project): React.ReactNode => {
      const count = showCounts ? (taskCountByProject?.[project.id] ?? 0) : null
      const toggle = defaultToggle(project.id, project.name)
      const actions = renderItemActions?.(project)
      if (count == null && !toggle && !actions) return undefined
      return (
        <div className="flex items-center gap-1">
          {count != null && count > 0 && (
            <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
          )}
          {toggle}
          {actions}
        </div>
      )
    },
    [showCounts, taskCountByProject, defaultToggle, renderItemActions]
  )

  if (filtered.length === 0 && !includeAllOption) {
    return (
      <Picker.Empty
        icon={<FolderKanban className="size-8" />}
        message={
          projects.length === 0
            ? tTasks('phaseF.componentsTasksProjectsProjectSelector.noProjectsYet')
            : undefined
        }
      />
    )
  }

  const selectedValue = typeof contextValue === 'string' ? contextValue : null

  return (
    <Picker.List ref={scrollRef} className={cn(isVirtualized && 'max-h-72')}>
      {isVirtualized ? (
        <VirtualizedProjectRows
          rows={rows}
          selectedValue={selectedValue}
          searchQuery={effectiveQuery}
          scrollRef={scrollRef}
          resetScrollOnMount={resetScrollOnMount}
          renderDefaultToggle={defaultToggle}
          renderItemTrailing={itemTrailing}
        />
      ) : (
        <>
          {includeAllOption && (
            <Picker.Item
              value={ALL_VALUE}
              label={allOptionLabel}
              icon={
                <span className="size-2.5 shrink-0 rounded-full border-[1.2px] border-solid border-border" />
              }
              indicator="check"
              trailing={defaultToggle(null, allOptionLabel)}
              className="group"
            />
          )}
          {filtered.map((project) => (
            <Picker.Item
              key={project.id}
              value={project.id}
              label={project.name}
              icon={<ProjectIndicator project={project} />}
              indicator="check"
              indicatorColor={project.color}
              trailing={itemTrailing(project)}
              className="group"
            />
          ))}
        </>
      )}
    </Picker.List>
  )
}

export const ProjectPicker = ({
  value,
  onChange,
  projects,
  includeAllOption = false,
  allOptionLabel,
  searchable = false,
  showCounts = false,
  taskCountByProject,
  allowCreate = true,
  renderItemActions,
  defaultProjectId,
  onDefaultProjectChange,
  triggerVariant = 'button',
  showTriggerIcon = true,
  contentWidth,
  placeholder,
  disabled,
  className,
  open,
  onOpenChange
}: ProjectPickerProps): React.JSX.Element => {
  const { t: tTasks } = useT('tasks')
  const availableProjects = useMemo(() => projects.filter((p) => !p.isArchived), [projects])
  const currentProject = value ? availableProjects.find((p) => p.id === value) : undefined

  const { canCreate, openCreate, dialog } = useProjectQuickCreate((id) => onChange(id))
  const showCreate = allowCreate && canCreate

  const resolvedAllLabel = allOptionLabel ?? tTasks('page.projectScope.allProjects')

  const pickerValue = value ?? (includeAllOption ? ALL_VALUE : null)

  const handleValueChange = (val: string): void => {
    const next = val === ALL_VALUE ? null : val
    if (next !== value) onChange(next)
  }

  const resolvedWidth = contentWidth ?? (triggerVariant === 'badge' ? 'auto' : 'trigger')

  const badgeColor = currentProject?.color || '#6B7280'
  const badgeName =
    currentProject?.name ||
    (includeAllOption
      ? resolvedAllLabel
      : tTasks('phaseF.componentsTasksProjectSelect.selectProject'))

  return (
    <>
      <Picker
        value={pickerValue}
        onValueChange={handleValueChange}
        open={open}
        onOpenChange={onOpenChange}
      >
        {triggerVariant === 'badge' ? (
          <Picker.Trigger asChild>
            <button
              type="button"
              className={cn(
                'flex items-center rounded-sm py-0.5 px-2 gap-1.5 cursor-pointer transition-opacity',
                'text-[11px] font-medium leading-3.5',
                'hover:opacity-80 focus-visible:outline-none',
                className
              )}
              style={{ backgroundColor: `${badgeColor}14` }}
              onClick={(e) => e.stopPropagation()}
              disabled={disabled}
              aria-label={`Project: ${badgeName}. Click to change.`}
            >
              <div className="rounded-xs shrink-0 size-2" style={{ backgroundColor: badgeColor }} />
              <div className="min-w-0 truncate" style={{ color: badgeColor }}>
                {badgeName}
              </div>
            </button>
          </Picker.Trigger>
        ) : (
          <Picker.Trigger
            variant="button"
            chevron
            className={className}
            disabled={disabled}
            aria-label={tTasks('phaseF.componentsTasksProjectsProjectSelector.selectProject')}
          >
            {currentProject ? (
              <span className="flex items-center gap-2 min-w-0">
                {showTriggerIcon && <ProjectIndicator project={currentProject} />}
                <span className="truncate">{currentProject.name}</span>
              </span>
            ) : includeAllOption ? (
              <span className="flex items-center gap-2 min-w-0">
                {showTriggerIcon && (
                  <span className="size-2.5 shrink-0 rounded-full border-[1.2px] border-solid border-border" />
                )}
                <span className="truncate text-muted-foreground">{resolvedAllLabel}</span>
              </span>
            ) : (
              <span className="text-muted-foreground">
                {placeholder ??
                  tTasks('phaseF.componentsTasksProjectsProjectSelector.selectProject')}
              </span>
            )}
          </Picker.Trigger>
        )}
        <Picker.Content width={resolvedWidth} align="start">
          {searchable && <Picker.Search placeholder={tTasks('page.projectScope.searchProjects')} />}
          <ProjectPickerList
            projects={availableProjects}
            searchable={searchable}
            includeAllOption={includeAllOption}
            allOptionLabel={resolvedAllLabel}
            showCounts={showCounts}
            taskCountByProject={taskCountByProject}
            renderItemActions={renderItemActions}
            defaultProjectId={defaultProjectId}
            onDefaultProjectChange={onDefaultProjectChange}
          />
          {showCreate && <ProjectCreateFooter onStart={openCreate} />}
        </Picker.Content>
      </Picker>
      {showCreate && dialog}
    </>
  )
}

export default ProjectPicker
