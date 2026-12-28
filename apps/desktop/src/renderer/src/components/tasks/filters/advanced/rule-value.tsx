import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import type { TaskFilterRule } from '@memry/domain-tasks/filtering'
import { foldTag } from '@memry/shared/tag-fold'
import { useT } from '@memry/i18n/renderer'
import { Picker, usePickerContext } from '@/components/ui/picker'
import { priorityConfig, type Priority, type Task } from '@/data/task-model'
import { dueDateFilterLabel, type Project } from '@/data/tasks-data'
import type { TaskNoteIndex } from '@/lib/task-note-index'
import { isValuelessOp } from '@/lib/task-filter-rules'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  useSearchScrollReset,
  useVirtualFocusRequest,
  useVirtualRowKeyboardNav
} from '@/components/tasks/virtual-picker-utils'
import { cn } from '@/lib/utils'
import { TagPanel } from '../filter-panels/tag-panel'
import { LocationPanel } from '../filter-panels/location-panel'
import { ruleValueLabels } from './rule-labels'

const K = 'filters.advanced'

export const RULE_VALUE_VIRTUALIZE_THRESHOLD = 30
const RULE_OPTION_ROW_HEIGHT_PX = 28
const RULE_OPTION_SECTION_HEIGHT_PX = 24
const RULE_OPTION_LIST_PADDING_PX = 4
const RULE_OPTION_VIRTUAL_OVERSCAN = 4
const RULE_OPTION_INITIAL_RECT: Rect = { width: 232, height: 288 }

const observeRuleOptionScrollRect = createObserveScrollElementRect(RULE_OPTION_INITIAL_RECT)

const PRIORITIES: readonly Priority[] = ['urgent', 'high', 'medium', 'low', 'none']
const DUE_VALUES = [
  'overdue',
  'today',
  'tomorrow',
  'this-week',
  'next-week',
  'this-month',
  'none',
  'custom'
] as const

export interface RuleValueContext {
  tasks: Task[]
  projects: Project[]
  noteIndex?: TaskNoteIndex
}

interface RuleValueProps extends RuleValueContext {
  rule: TaskFilterRule
  onChange: (rule: TaskFilterRule) => void
}

const toggle = <T extends string>(list: readonly T[], value: T): T[] =>
  list.includes(value) ? list.filter((v) => v !== value) : [...list, value]

/** The value cell of a rule row: its chosen values, and the picker that edits them. */
export function RuleValue({
  rule,
  onChange,
  tasks,
  projects,
  noteIndex
}: RuleValueProps): React.JSX.Element {
  const { t } = useT('tasks')
  const [open, setOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

  const options = useMemo(() => optionsFor(rule.field, projects, t), [rule.field, projects, t])

  if (isValuelessOp(rule.op)) {
    return <div className="h-[26px] flex-1 rounded-[5px] bg-muted/40" />
  }

  if (rule.field === 'title') {
    return (
      <input
        type="text"
        value={rule.values[0] ?? ''}
        onChange={(e) => onChange({ ...rule, values: [e.target.value] })}
        placeholder={t(`${K}.values.titlePlaceholder`)}
        aria-label={t(`${K}.fields.title`)}
        className="h-[26px] min-w-0 flex-1 rounded-[5px] bg-muted px-2 text-[12px] text-foreground outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-ring"
      />
    )
  }

  const labels = ruleValueLabels(rule, { projects, noteIndex, t })
  const trigger = (
    <button
      type="button"
      className="flex min-h-[26px] min-w-0 flex-1 flex-wrap items-center gap-1 rounded-[5px] bg-muted px-1 py-[3px] text-start"
    >
      {labels.length === 0 ? (
        <span className="px-1 text-[12px] text-muted-foreground">{t(`${K}.values.pick`)}</span>
      ) : (
        labels.map((label, i) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- stateless labels; two statuses in different projects can share a name
            key={`${label}-${i}`}
            className="rounded-[4px] border border-border bg-background px-1.5 py-px text-[12px] leading-4 text-foreground"
          >
            {label}
          </span>
        ))
      )}
    </button>
  )

  const close = (): void => setOpen(false)

  if (rule.field === 'tags') {
    return (
      <Picker open={open} onOpenChange={setOpen} closeOnSelect={false}>
        <Picker.Trigger asChild>{trigger}</Picker.Trigger>
        <Picker.Content width={240} align="start">
          <TagPanel
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            selectedTags={rule.values}
            onToggleTag={(tag) => {
              const next = rule.values.some((x) => foldTag(x) === foldTag(tag))
                ? rule.values.filter((x) => foldTag(x) !== foldTag(tag))
                : [...rule.values, tag]
              onChange({ ...rule, values: next })
            }}
            onClose={close}
            onGoBack={close}
            tasks={tasks}
          />
        </Picker.Content>
      </Picker>
    )
  }

  if (rule.field === 'location') {
    return (
      <Picker open={open} onOpenChange={setOpen} closeOnSelect={false}>
        <Picker.Trigger asChild>{trigger}</Picker.Trigger>
        <Picker.Content width={280} align="start">
          <LocationPanel
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            selectedFolderPaths={rule.folderPaths}
            selectedNoteIds={rule.noteIds}
            onToggleFolder={(path) =>
              onChange({ ...rule, folderPaths: toggle(rule.folderPaths, path) })
            }
            onToggleNote={(id) => onChange({ ...rule, noteIds: toggle(rule.noteIds, id) })}
            onGoBack={close}
            tasks={tasks}
            noteIndex={noteIndex}
          />
        </Picker.Content>
      </Picker>
    )
  }

  const single = rule.field === 'repeat' || rule.field === 'hasTime'
  const selected: string[] =
    rule.field === 'repeat' || rule.field === 'hasTime' ? rule.values.slice(0, 1) : rule.values

  const handleValue = (value: string): void => {
    switch (rule.field) {
      case 'repeat':
        if (value === 'repeating' || value === 'one-time') onChange({ ...rule, values: [value] })
        close()
        return
      case 'hasTime':
        if (value === 'with-time' || value === 'without-time') {
          onChange({ ...rule, values: [value] })
        }
        close()
        return
      case 'priority': {
        const priority = PRIORITIES.find((p) => p === value)
        if (priority) onChange({ ...rule, values: toggle(rule.values, priority) })
        return
      }
      case 'due': {
        const due = DUE_VALUES.find((d) => d === value)
        if (due) onChange({ ...rule, values: toggle(rule.values, due) })
        return
      }
      case 'status':
      case 'project':
        onChange({ ...rule, values: toggle(rule.values, value) })
    }
  }

  return (
    <Picker
      mode={single ? 'single' : 'multi'}
      open={open}
      onOpenChange={setOpen}
      value={single ? (selected[0] ?? null) : selected}
      onValueChange={handleValue}
      closeOnSelect={single}
    >
      <Picker.Trigger asChild>{trigger}</Picker.Trigger>
      <Picker.Content width={240} align="start">
        {options.length > 6 && <Picker.Search placeholder={t(`${K}.values.pick`)} />}
        <RuleValueOptionList options={options} single={single} />
        {rule.field === 'due' && rule.values.includes('custom') && (
          <Picker.Footer>
            <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <DateKeyInput
                label={t(`${K}.values.from`)}
                value={rule.dueStart ?? ''}
                onChange={(dueStart) => onChange({ ...rule, dueStart })}
              />
              <span>–</span>
              <DateKeyInput
                label={t(`${K}.values.to`)}
                value={rule.dueEnd ?? ''}
                onChange={(dueEnd) => onChange({ ...rule, dueEnd })}
              />
            </div>
          </Picker.Footer>
        )}
      </Picker.Content>
    </Picker>
  )
}

interface ValueOption {
  value: string
  label: string
  color?: string
  /** A non-selectable heading, for statuses grouped by project. */
  section?: boolean
}

function filterValueOptions(
  options: readonly ValueOption[],
  searchQuery: string
): readonly ValueOption[] {
  const query = searchQuery.trim().toLowerCase()
  if (!query) return options

  const result: ValueOption[] = []
  let pendingSection: ValueOption | null = null
  for (const option of options) {
    if (option.section) {
      pendingSection = option
      continue
    }
    if (option.label.toLowerCase().includes(query)) {
      if (pendingSection) {
        result.push(pendingSection)
        pendingSection = null
      }
      result.push(option)
    }
  }
  return result
}

interface VirtualizedRuleValueOptionsProps {
  options: readonly ValueOption[]
  single: boolean
  searchQuery: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
}

function VirtualizedRuleValueOptions({
  options,
  single,
  searchQuery,
  scrollRef,
  resetScrollOnMount
}: VirtualizedRuleValueOptionsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const { rowKeys, keyIndexMap, virtualIndexByKey } = useMemo(() => {
    const keys: string[] = []
    const byKey = new Map<string, number>()
    const virtualByKey = new Map<string, number>()
    for (let i = 0; i < options.length; i++) {
      const option = options[i]
      if (option.section) continue
      byKey.set(option.value, keys.length)
      keys.push(option.value)
      virtualByKey.set(option.value, i)
    }
    return { rowKeys: keys, keyIndexMap: byKey, virtualIndexByKey: virtualByKey }
  }, [options])

  const { rowHeightPx, sectionHeightPx, listPaddingPx } = useMemo(() => {
    const scale = getRootFontScale()
    return {
      rowHeightPx: Math.round(RULE_OPTION_ROW_HEIGHT_PX * scale),
      sectionHeightPx: Math.round(RULE_OPTION_SECTION_HEIGHT_PX * scale),
      listPaddingPx: Math.round(RULE_OPTION_LIST_PADDING_PX * scale)
    }
  }, [])

  const estimateSize = useCallback(
    (index: number) => (options[index]?.section ? sectionHeightPx : rowHeightPx),
    [options, sectionHeightPx, rowHeightPx]
  )
  const getItemKey = useCallback((index: number) => options[index]?.value ?? index, [options])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, estimateSize),
    [estimateSize]
  )

  const [focusRequest, setFocusRequest] = useVirtualFocusRequest(searchQuery)
  const focusedVirtualIndex = focusRequest.key
    ? (virtualIndexByKey.get(focusRequest.key) ?? -1)
    : -1

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (
        focusedVirtualIndex < 0 ||
        focusedVirtualIndex >= options.length ||
        base.includes(focusedVirtualIndex)
      ) {
        return base
      }
      return [...base, focusedVirtualIndex].toSorted((a, b) => a - b)
    },
    [focusedVirtualIndex, options.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: options.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: RULE_OPTION_VIRTUAL_OVERSCAN,
    rangeExtractor,
    scrollMargin: listPaddingPx,
    scrollPaddingStart: listPaddingPx,
    scrollPaddingEnd: listPaddingPx,
    initialRect: RULE_OPTION_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeRuleOptionScrollRect
  })

  useVirtualRowKeyboardNav({
    containerRef,
    scrollRef,
    rowKeys,
    keyIndexMap,
    virtualIndexByKey,
    dataKeyAttr: 'data-rule-option-key',
    searchQuery,
    virtualizer,
    focusRequest,
    setFocusRequest
  })

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  return (
    <div
      ref={containerRef}
      data-testid="rule-value-virtual-list"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const option = options[virtualRow.index]
        if (!option) return null
        const selectablePos = option.section ? -1 : (keyIndexMap.get(option.value) ?? -1)

        return (
          <div
            key={option.value}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            {option.section ? (
              <div className="px-2 pb-0.5 pt-2 text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">
                {option.label}
              </div>
            ) : (
              <Picker.Item
                value={option.value}
                label={option.label}
                indicator={single ? 'check' : 'checkbox'}
                indicatorColor={option.color}
                className="w-full"
                aria-setsize={rowKeys.length}
                aria-posinset={selectablePos + 1}
                data-rule-option-key={option.value}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

function RuleValueOptionList({
  options,
  single
}: {
  options: readonly ValueOption[]
  single: boolean
}): React.JSX.Element {
  const { searchQuery } = usePickerContext()
  const scrollRef = useRef<HTMLDivElement>(null)
  const visibleOptions = useMemo(
    () => filterValueOptions(options, searchQuery),
    [options, searchQuery]
  )
  const isVirtualized = visibleOptions.length >= RULE_VALUE_VIRTUALIZE_THRESHOLD
  const resetScrollOnMount = useSearchScrollReset(scrollRef, searchQuery, isVirtualized)

  if (visibleOptions.length === 0) {
    return <Picker.Empty />
  }

  return (
    <Picker.List ref={scrollRef} className={cn(isVirtualized && 'max-h-72')}>
      {isVirtualized ? (
        <VirtualizedRuleValueOptions
          options={visibleOptions}
          single={single}
          searchQuery={searchQuery}
          scrollRef={scrollRef}
          resetScrollOnMount={resetScrollOnMount}
        />
      ) : (
        visibleOptions.map((option) =>
          option.section ? (
            <div
              key={option.value}
              className="px-2 pb-0.5 pt-2 text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground"
            >
              {option.label}
            </div>
          ) : (
            <Picker.Item
              key={option.value}
              value={option.value}
              label={option.label}
              indicator={single ? 'check' : 'checkbox'}
              indicatorColor={option.color}
            />
          )
        )
      )}
    </Picker.List>
  )
}

function optionsFor(
  field: TaskFilterRule['field'],
  projects: readonly Project[],
  t: (key: string) => string
): ValueOption[] {
  switch (field) {
    case 'priority':
      return PRIORITIES.map((p) => ({
        value: p,
        label: priorityConfig[p].label ?? p,
        color: priorityConfig[p].color ?? undefined
      }))
    case 'project':
      return projects
        .filter((p) => !p.isArchived)
        .map((p) => ({ value: p.id, label: p.name, color: p.color }))
    case 'status':
      return projects.flatMap((p) =>
        p.isArchived
          ? []
          : [
              { value: `section:${p.id}`, label: p.name, section: true },
              ...p.statuses.map((s) => ({ value: s.id, label: s.name, color: s.color }))
            ]
      )
    case 'due':
      return DUE_VALUES.map((value) => ({
        value,
        label: value === 'custom' ? t(`${K}.values.customRange`) : dueDateFilterLabel(value)
      }))
    case 'repeat':
      return [
        { value: 'repeating', label: t(`${K}.values.repeating`) },
        { value: 'one-time', label: t(`${K}.values.oneTime`) }
      ]
    case 'hasTime':
      return [
        { value: 'with-time', label: t(`${K}.values.withTime`) },
        { value: 'without-time', label: t(`${K}.values.withoutTime`) }
      ]
    default:
      return []
  }
}

function DateKeyInput({
  label,
  value,
  onChange
}: {
  label: string
  value: string
  onChange: (value: string | null) => void
}): React.JSX.Element {
  return (
    <input
      type="date"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value || null)}
      className="h-6 min-w-0 flex-1 rounded-[4px] border border-border bg-background px-1 text-[12px] text-foreground"
    />
  )
}
