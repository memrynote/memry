import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useCommandState } from 'cmdk'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { useT } from '@memry/i18n/renderer'
import { buildTaskTree } from '@memry/domain-tasks/tree'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { cn } from '@/lib/utils'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import { useSubtaskTree } from './subtask-tree-context'

export const MOVE_UNDER_VIRTUALIZE_THRESHOLD = 40

const TOP_LEVEL = '__top-level__'
const ROW_HEIGHT_PX = 32
const SEARCH_PATH_ROW_HEIGHT_PX = 48
const LIST_PADDING_PX = 6
const VIRTUAL_OVERSCAN = 4
const VIRTUAL_INITIAL_RECT: Rect = { width: 576, height: 360 }

interface MoveUnderDialogProps {
  task: Task | null
  tasks: Task[]
  projects: Project[]
  onClose: () => void
}

interface Place {
  id: string
  title: string
  titleLower: string
  depth: number
  /** Ancestor titles, outermost first; shown while searching. */
  path: string[]
  disabled: boolean
  note: 'current' | 'self' | null
}

type MoveUnderRow =
  | { kind: 'top-level'; value: string; disabled: false }
  | { kind: 'place'; value: string; place: Place; disabled: boolean }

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
      cb(VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

function resetElementScrollTop(element: HTMLElement | null | undefined): void {
  if (element) element.scrollTop = 0
}

function dispatchCmdkPointerSelect(item: HTMLElement): void {
  const EventCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
  item.dispatchEvent(new EventCtor('pointermove', { bubbles: true }))
}

function findFirstEnabledIndex(rows: readonly MoveUnderRow[]): number {
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].disabled) return i
  }
  return -1
}

function findLastEnabledIndex(rows: readonly MoveUnderRow[]): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!rows[i].disabled) return i
  }
  return -1
}

function findNextEnabledIndex(
  rows: readonly MoveUnderRow[],
  current: number,
  delta: 1 | -1
): number {
  if (current < 0) {
    return delta === 1 ? findFirstEnabledIndex(rows) : findLastEnabledIndex(rows)
  }
  for (let i = current + delta; i >= 0 && i < rows.length; i += delta) {
    if (!rows[i].disabled) return i
  }
  if (current < rows.length && !rows[current].disabled) return current
  return delta === 1 ? findLastEnabledIndex(rows) : findFirstEnabledIndex(rows)
}

interface MoveUnderRowItemProps {
  row: MoveUnderRow
  needle: string
  project: Project | undefined
  onChoose: (parentId: string | null) => void
  ariaSetSize?: number
  ariaPosInSet?: number
}

function MoveUnderRowItem({
  row,
  needle,
  project,
  onChoose,
  ariaSetSize,
  ariaPosInSet
}: MoveUnderRowItemProps): React.JSX.Element {
  const { t } = useT('tasks')

  if (row.kind === 'top-level') {
    return (
      <CommandItem
        value={row.value}
        onSelect={() => onChoose(null)}
        className="gap-2.5"
        aria-setsize={ariaSetSize}
        aria-posinset={ariaPosInSet}
      >
        <span
          className="size-2 shrink-0 rounded-xs"
          style={{ backgroundColor: project?.color }}
          aria-hidden="true"
        />
        <span className="grow truncate font-medium">
          {t('subtaskTree.moveUnder.topLevel', { project: project?.name ?? '' })}
        </span>
        <span className="text-xs text-text-tertiary">⌘↵</span>
      </CommandItem>
    )
  }

  const { place } = row
  return (
    <CommandItem
      value={row.value}
      disabled={place.disabled}
      onSelect={() => onChoose(place.id)}
      className="gap-2.5"
      data-testid="move-under-place"
      aria-setsize={ariaSetSize}
      aria-posinset={ariaPosInSet}
    >
      {!needle &&
        Array.from({ length: place.depth }, (_, i) => (
          <span key={i} className="-my-2 w-3 shrink-0 self-stretch border-s border-border" />
        ))}
      <span
        className={cn(
          'size-3 shrink-0 rounded-full border-[1.5px]',
          place.disabled ? 'border-border' : 'border-text-tertiary'
        )}
        aria-hidden="true"
      />
      <span className="flex min-w-0 grow flex-col">
        <span className={cn('truncate', place.disabled && 'text-text-tertiary')}>
          {place.title}
        </span>
        {needle && place.path.length > 0 && (
          <span className="truncate text-xs text-text-tertiary">{place.path.join(' › ')}</span>
        )}
      </span>
      {place.note && (
        <span className="shrink-0 text-xs text-text-tertiary">
          {place.note === 'self'
            ? t('subtaskTree.moveUnder.thisTask')
            : t('subtaskTree.moveUnder.currentParent')}
        </span>
      )}
    </CommandItem>
  )
}

interface VirtualizedMoveUnderRowsProps {
  rows: readonly MoveUnderRow[]
  needle: string
  resetKey: string
  project: Project | undefined
  onChoose: (parentId: string | null) => void
  resetScrollOnMount: boolean
}

function VirtualizedMoveUnderRows({
  rows,
  needle,
  resetKey,
  project,
  onChoose,
  resetScrollOnMount
}: VirtualizedMoveUnderRowsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  // Cache the connected [cmdk-list] element locally: cmdk's Command.List wraps
  // its forwarded ref in an unmemoized composeRefs callback, which transiently
  // nulls refs during parent commits before child layout effects run.
  const resolvedScrollElRef = useRef<HTMLElement | null>(null)
  const [navRequest, setNavRequest] = useState<{ index: number | null; seq: number }>({
    index: null,
    seq: 0
  })

  const rootScale = useMemo(() => getRootFontScale(), [])
  const baseRowHeight = Math.round(ROW_HEIGHT_PX * rootScale)
  const searchPathRowHeight = Math.round(SEARCH_PATH_ROW_HEIGHT_PX * rootScale)
  const listPaddingPx = Math.round(LIST_PADDING_PX * rootScale)
  const [scrollMargin, setScrollMargin] = useState(listPaddingPx)

  const cmdkSelectedValue = useCommandState((state) => state.value)

  const getScrollElement = useCallback(() => {
    if (resolvedScrollElRef.current?.isConnected) return resolvedScrollElRef.current
    const el = containerRef.current?.closest<HTMLElement>('[cmdk-list]') ?? null
    resolvedScrollElRef.current = el
    return el
  }, [])

  const measureScrollMargin = useCallback(() => {
    const container = containerRef.current
    const scroller = getScrollElement()
    if (!container || !scroller) return
    const scrollerRect = scroller.getBoundingClientRect()
    if (scrollerRect.height > 0) {
      const containerRect = container.getBoundingClientRect()
      const measured = Math.max(
        0,
        Math.round(containerRect.top - scrollerRect.top + scroller.scrollTop)
      )
      setScrollMargin((prev) => (Math.abs(prev - measured) >= 1 ? measured : prev))
    }
  }, [getScrollElement])

  useLayoutEffect(() => {
    measureScrollMargin()
  }, [measureScrollMargin])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    const container = containerRef.current
    const scroller = getScrollElement()
    if (!container || !scroller) return undefined
    const observer = new ResizeObserver(measureScrollMargin)
    observer.observe(container)
    observer.observe(scroller)
    if (container.parentElement) observer.observe(container.parentElement)
    return () => observer.disconnect()
  }, [getScrollElement, measureScrollMargin])

  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (getScrollElement()?.scrollTop ?? 0)),
    [resetScrollOnMount, getScrollElement]
  )

  const indexByValue = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < rows.length; i++) {
      map.set(rows[i].value, i)
    }
    return map
  }, [rows])

  const firstEnabledIndex = useMemo(() => findFirstEnabledIndex(rows), [rows])

  const activeIndex = useMemo(() => {
    const matched = cmdkSelectedValue ? indexByValue.get(cmdkSelectedValue) : undefined
    if (matched !== undefined && !rows[matched]?.disabled) return matched
    return firstEnabledIndex
  }, [cmdkSelectedValue, indexByValue, rows, firstEnabledIndex])

  // Keep the previously active index mounted for one transition so cmdk's
  // unmount cleanup never sees `aria-selected="true"` on a recycled row and
  // snaps selection back to item 0 via cmdk's internal `W()` reset.
  const [activeTrail, setActiveTrail] = useState<{ current: number; prev: number }>({
    current: activeIndex,
    prev: -1
  })
  if (activeTrail.current !== activeIndex) {
    setActiveTrail({ current: activeIndex, prev: activeTrail.current })
  }

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      const extras: number[] = []
      const pushIfValid = (idx: number | null): void => {
        if (idx !== null && idx >= 0 && idx < rows.length) extras.push(idx)
      }
      pushIfValid(firstEnabledIndex)
      pushIfValid(activeIndex)
      pushIfValid(activeTrail.prev)
      pushIfValid(navRequest.index)
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [firstEnabledIndex, activeIndex, activeTrail.prev, navRequest.index, rows.length]
  )

  const estimateRowSize = useCallback(
    (index: number) => {
      const row = rows[index]
      if (needle && row?.kind === 'place' && row.place.path.length > 0) {
        return searchPathRowHeight
      }
      return baseRowHeight
    },
    [rows, needle, searchPathRowHeight, baseRowHeight]
  )

  const getItemKey = useCallback((index: number) => rows[index]?.value ?? index, [rows])

  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLElement, Element>
    ): number => {
      const measured = defaultMeasureElement(element, entry, instance)
      if (measured > 0) return measured
      const rectHeight = Math.ceil(element.getBoundingClientRect().height)
      if (rectHeight > 0) return rectHeight
      const indexAttr = element instanceof HTMLElement ? element.dataset.index : undefined
      const index = indexAttr !== undefined ? Number(indexAttr) : -1
      return index >= 0 ? estimateRowSize(index) : baseRowHeight
    },
    [estimateRowSize, baseRowHeight]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize: estimateRowSize,
    getItemKey,
    measureElement,
    overscan: VIRTUAL_OVERSCAN,
    rangeExtractor,
    scrollMargin,
    scrollPaddingEnd: listPaddingPx,
    initialRect: VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeScrollElementRect
  })

  const navRef = useRef({
    rows,
    activeIndex,
    virtualizer
  })
  useEffect(() => {
    navRef.current = { rows, activeIndex, virtualizer }
  })

  const hasNeedle = needle.length > 0
  const prevHasNeedleRef = useRef(hasNeedle)
  useLayoutEffect(() => {
    if (prevHasNeedleRef.current === hasNeedle) return
    prevHasNeedleRef.current = hasNeedle
    virtualizer.measure()
  }, [hasNeedle, virtualizer])

  const prevResetKeyRef = useRef(resetKey)
  useLayoutEffect(() => {
    if (prevResetKeyRef.current === resetKey) return
    prevResetKeyRef.current = resetKey
    virtualizer.scrollToOffset(0)
  }, [resetKey, virtualizer])

  // Drive cmdk selection through the mounted target item's pointermove handler
  // (which passes shouldSkipScroll=true, updates selectedItemId / aria-activedescendant,
  // and avoids calling scrollIntoView against the virtualizer).
  useLayoutEffect(() => {
    if (navRequest.seq === 0 || navRequest.index === null) return
    const row = containerRef.current?.querySelector<HTMLElement>(
      `[data-index="${navRequest.index}"] [cmdk-item]`
    )
    if (row) {
      dispatchCmdkPointerSelect(row)
    }
  }, [navRequest])

  // cmdk's built-in Arrow/Home/End handler queries only mounted DOM [cmdk-item]
  // nodes, which breaks scrolling past overscan and jumping to End in a
  // virtualized list. Intercept on [cmdk-root] in capture phase before cmdk.
  useEffect(() => {
    const rootEl = containerRef.current?.closest<HTMLElement>('[cmdk-root]')
    if (!rootEl) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.key === 'Process') return
      const { rows: list, activeIndex: current, virtualizer: v } = navRef.current
      if (list.length === 0) return

      let nextIndex: number | null = null
      const key = event.key

      if (key === 'ArrowDown' || (event.ctrlKey && (key === 'n' || key === 'j'))) {
        nextIndex = event.metaKey
          ? findLastEnabledIndex(list)
          : findNextEnabledIndex(list, current, 1)
      } else if (key === 'ArrowUp' || (event.ctrlKey && (key === 'p' || key === 'k'))) {
        nextIndex = event.metaKey
          ? findFirstEnabledIndex(list)
          : findNextEnabledIndex(list, current, -1)
      } else if (key === 'Home') {
        nextIndex = findFirstEnabledIndex(list)
      } else if (key === 'End') {
        nextIndex = findLastEnabledIndex(list)
      }

      if (nextIndex === null) return

      event.preventDefault()
      if (nextIndex < 0 || !list[nextIndex]) return

      v.scrollToIndex(nextIndex, { align: 'auto' })
      setNavRequest((prev) => ({ index: nextIndex, seq: prev.seq + 1 }))
    }

    rootEl.addEventListener('keydown', handleKeyDown, true)
    return () => rootEl.removeEventListener('keydown', handleKeyDown, true)
  }, [])

  return (
    <div
      ref={containerRef}
      data-testid="move-under-virtual-list"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const row = rows[virtualRow.index]
        if (!row) return null
        return (
          <div
            key={row.value}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            <MoveUnderRowItem
              row={row}
              needle={needle}
              project={project}
              onChoose={onChoose}
              ariaSetSize={rows.length}
              ariaPosInSet={virtualRow.index + 1}
            />
          </div>
        )
      })}
    </div>
  )
}

/**
 * "Move under…": the task's project as the same tree the list draws, so the
 * user picks a place, not a name. The task's own branch cannot be picked, and
 * typing searches every level and shows each match with its path.
 */
export const MoveUnderDialog = ({
  task,
  tasks,
  projects,
  onClose
}: MoveUnderDialogProps): React.JSX.Element => {
  const { t } = useT('tasks')
  const tree = useSubtaskTree()
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  const { places, branchSize } = useMemo((): { places: Place[]; branchSize: number } => {
    if (!task || !tree) return { places: [], branchSize: 0 }
    const projectTasks = tasks.filter((x) => x.projectId === task.projectId && !x.archivedAt)
    const taskTree = buildTaskTree(projectTasks)
    const branch = new Set([task.id, ...taskTree.descendantIds(task.id)])
    const out: Place[] = []
    const walk = (nodes: Task[], depth: number, path: string[]): void => {
      for (const node of nodes) {
        const inBranch = branch.has(node.id)
        out.push({
          id: node.id,
          title: node.title,
          titleLower: node.title.toLowerCase(),
          depth,
          path,
          disabled: inBranch || !tree.canMoveUnder(task.id, node.id),
          note: node.id === task.id ? 'self' : node.id === task.parentId ? 'current' : null
        })
        const children = taskTree.childrenOf(node.id)
        if (children.length > 0) {
          walk(children, depth + 1, [...path, node.title])
        }
      }
    }
    walk(taskTree.roots, 0, [])
    return { places: out, branchSize: branch.size - 1 }
  }, [task, tasks, tree])

  const needle = query.trim().toLowerCase()
  const rows = useMemo<MoveUnderRow[]>(() => {
    const visible = needle ? places.filter((p) => p.titleLower.includes(needle)) : places
    const out: MoveUnderRow[] = []
    if (!needle && task?.parentId) {
      out.push({ kind: 'top-level', value: TOP_LEVEL, disabled: false })
    }
    for (const place of visible) {
      out.push({ kind: 'place', value: place.id, place, disabled: place.disabled })
    }
    return out
  }, [places, needle, task?.parentId])

  const project = useMemo(
    () => (task ? projects.find((p) => p.id === task.projectId) : undefined),
    [projects, task]
  )

  const isVirtualized = rows.length > MOVE_UNDER_VIRTUALIZE_THRESHOLD
  const resetKey = `${task?.id ?? ''}\0${query}`
  const [mountMeta, setMountMeta] = useState({
    resetKey,
    wasVirtualized: isVirtualized,
    resetOnVirtualMount: false
  })
  if (mountMeta.resetKey !== resetKey || mountMeta.wasVirtualized !== isVirtualized) {
    setMountMeta({
      resetKey,
      wasVirtualized: isVirtualized,
      resetOnVirtualMount:
        mountMeta.resetKey !== resetKey && !mountMeta.wasVirtualized && isVirtualized
    })
  }

  const prevResetKeyRef = useRef(resetKey)
  useLayoutEffect(() => {
    if (prevResetKeyRef.current === resetKey) return
    prevResetKeyRef.current = resetKey
    resetElementScrollTop(listRef.current)
  }, [resetKey])

  const choose = useCallback(
    (parentId: string | null): void => {
      if (!task || !tree) return
      tree.moveUnder(task.id, parentId)
      setQuery('')
      onClose()
    },
    [task, tree, onClose]
  )

  return (
    <Dialog
      open={task !== null}
      onOpenChange={(open) => {
        if (!open) {
          setQuery('')
          onClose()
        }
      }}
    >
      <DialogContent className="overflow-hidden p-0 sm:max-w-xl [&>button]:hidden">
        <DialogTitle className="sr-only">{t('subtaskTree.moveUnder.title')}</DialogTitle>
        <Command
          shouldFilter={false}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault()
              choose(null)
            }
          }}
        >
          <div className="flex items-center gap-2 border-b border-border px-3">
            {task && (
              <span className="max-w-[40%] shrink-0 truncate rounded-sm bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                {task.title}
              </span>
            )}
            <CommandInput
              value={query}
              onValueChange={setQuery}
              placeholder={t('subtaskTree.moveUnder.placeholder')}
              className="border-0"
            />
          </div>
          <CommandList ref={listRef} className="max-h-[360px] p-1.5">
            <CommandEmpty>{t('subtaskTree.moveUnder.empty')}</CommandEmpty>
            {isVirtualized ? (
              <VirtualizedMoveUnderRows
                rows={rows}
                needle={needle}
                resetKey={resetKey}
                project={project}
                onChoose={choose}
                resetScrollOnMount={mountMeta.resetOnVirtualMount}
              />
            ) : (
              rows.map((row) => (
                <MoveUnderRowItem
                  key={row.value}
                  row={row}
                  needle={needle}
                  project={project}
                  onChoose={choose}
                />
              ))
            )}
          </CommandList>
          <div className="flex items-center justify-between border-t border-border bg-muted/40 px-3 py-2 text-xs text-text-tertiary">
            <span className="truncate">
              {task &&
                (branchSize > 0
                  ? t('subtaskTree.moveUnder.movesBranch', { title: task.title, count: branchSize })
                  : t('subtaskTree.moveUnder.movesOne', { title: task.title }))}
            </span>
            <span className="shrink-0">{t('subtaskTree.moveUnder.keys')}</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
