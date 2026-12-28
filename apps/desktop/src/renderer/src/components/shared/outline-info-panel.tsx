import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo, memo } from 'react'
import {
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { cn } from '@/lib/utils'
import { parseISO, isValid } from 'date-fns'
import { formatDate as applyDateFormat, type DateFormat } from '@/lib/format-date'
import { useDateFormat } from '@/hooks/use-date-format'
import { useT } from '@memry/i18n/renderer'
import { NoteSyncLine } from './note-sync-line'

export interface HeadingItem {
  id: string
  level: number
  text: string
  position: number
}

export interface DocumentStats {
  wordCount: number
  characterCount: number
  createdAt: string | Date | null
  modifiedAt: string | Date | null
}

export interface OutlineInfoPanelProps {
  headings?: HeadingItem[]
  onHeadingClick?: (headingId: string) => void
  className?: string
  activeHeadingId?: string
  stats?: DocumentStats
  /**
   * Starts the panel below a full-bleed cover band rather than over it, level
   * with the note title. The panel is absolute against the whole layout, so
   * without this it lands on the image and takes the clicks meant for it.
   */
  belowCover?: boolean
  /** Adds the note's sync line, and keeps the panel for a note without headings (#2647). */
  noteId?: string | null
}

export const OUTLINE_VIRTUALIZE_THRESHOLD = 40
export const MAX_COLLAPSED_OUTLINE_TICKS = 40

const OUTLINE_ROW_HEIGHT_PX = 24
const OUTLINE_VIRTUAL_OVERSCAN = 8
const OUTLINE_VIRTUAL_INITIAL_RECT: Rect = { width: 260, height: 320 }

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
      cb(OUTLINE_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

function getLineWidth(level: number): number {
  switch (level) {
    case 1:
      return 24
    case 2:
      return 16
    case 3:
    default:
      return 10
  }
}

function formatStatsDate(date: string | Date | null, df: DateFormat): string {
  if (!date) return '—'
  try {
    const dateObj = typeof date === 'string' ? parseISO(date) : date
    if (!isValid(dateObj)) return '—'
    return applyDateFormat(dateObj, df)
  } catch {
    return '—'
  }
}

function formatReadingTime(wordCount: number, readTimeLabel: (count: number) => string): string {
  if (wordCount === 0) return readTimeLabel(0)
  const minutes = Math.ceil(wordCount / 200)
  return readTimeLabel(minutes)
}

interface CollapsedTick {
  id: string
  level: number
  sourceIndex: number
}

function buildCollapsedTicks(headings: readonly HeadingItem[]): CollapsedTick[] {
  const count = headings.length
  if (count <= MAX_COLLAPSED_OUTLINE_TICKS) {
    return headings.map((heading, index) => ({
      id: heading.id,
      level: heading.level,
      sourceIndex: index
    }))
  }
  const ticks: CollapsedTick[] = []
  const lastIndex = count - 1
  const step = lastIndex / (MAX_COLLAPSED_OUTLINE_TICKS - 1)
  for (let i = 0; i < MAX_COLLAPSED_OUTLINE_TICKS; i++) {
    const sourceIndex = Math.round(i * step)
    const heading = headings[sourceIndex]
    ticks.push({ id: heading.id, level: heading.level, sourceIndex })
  }
  return ticks
}

function findActiveTickIndex(
  ticks: readonly CollapsedTick[],
  headingCount: number,
  activeSourceIndex: number
): number {
  if (activeSourceIndex === -1 || ticks.length === 0) return -1
  if (headingCount <= MAX_COLLAPSED_OUTLINE_TICKS) {
    return activeSourceIndex
  }
  const lastIndex = headingCount - 1
  return Math.round((activeSourceIndex / lastIndex) * (ticks.length - 1))
}

interface OutlineHeadingButtonProps {
  heading: HeadingItem
  isActive: boolean
  onHeadingClick: (headingId: string) => void
}

const OutlineHeadingButton = memo(function OutlineHeadingButton({
  heading,
  isActive,
  onHeadingClick
}: OutlineHeadingButtonProps): React.JSX.Element {
  const isSubHeading = heading.level >= 3

  return (
    <button
      type="button"
      data-heading-id={heading.id}
      onClick={() => onHeadingClick(heading.id)}
      className={cn(
        'flex w-full items-center rounded-sm py-[3px] px-1.5 gap-1.5 text-start',
        'transition-colors duration-150',
        'focus:outline-none',
        !isActive && 'hover:bg-[var(--surface-active)]/50'
      )}
    >
      <div
        className={cn(
          'w-0.5 h-3 shrink-0 rounded-[1px] transition-colors duration-150',
          isActive ? 'bg-sidebar-terracotta' : 'bg-transparent'
        )}
      />
      <span
        className={cn(
          'text-xs font-sans leading-4 truncate',
          isActive
            ? 'text-foreground font-medium'
            : isSubHeading
              ? 'text-muted-foreground'
              : 'text-text-secondary'
        )}
      >
        {heading.text}
      </span>
    </button>
  )
})

interface VirtualizedOutlineNavProps {
  headings: readonly HeadingItem[]
  activeHeadingId: string | undefined
  activeHeadingIndex: number
  isFadingOut: boolean
  ariaLabel: string
  onHeadingClick: (headingId: string) => void
}

function VirtualizedOutlineNav({
  headings,
  activeHeadingId,
  activeHeadingIndex,
  isFadingOut,
  ariaLabel,
  onHeadingClick
}: VirtualizedOutlineNavProps): React.JSX.Element {
  const scrollRef = useRef<HTMLElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const estimatedRowHeight = useMemo(
    () => Math.round(OUTLINE_ROW_HEIGHT_PX * getRootFontScale()),
    []
  )
  const estimateRowSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight])
  const getItemKey = useCallback((index: number) => headings[index]?.id ?? index, [headings])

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
      return estimatedRowHeight
    },
    [estimatedRowHeight]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: headings.length,
    getScrollElement,
    estimateSize: estimateRowSize,
    getItemKey,
    measureElement,
    overscan: OUTLINE_VIRTUAL_OVERSCAN,
    initialRect: OUTLINE_VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect
  })

  // Layout-time scroll sync — keeps active heading centered in the virtualized outline.
  useLayoutEffect(() => {
    if (isFadingOut || activeHeadingIndex === -1) return undefined
    const frameId = requestAnimationFrame(() => {
      virtualizer.scrollToIndex(activeHeadingIndex, { align: 'center', behavior: 'auto' })
    })
    return () => cancelAnimationFrame(frameId)
  }, [activeHeadingIndex, isFadingOut, virtualizer])

  return (
    <nav
      ref={scrollRef}
      aria-label={ariaLabel}
      data-testid="outline-virtual-scroll"
      className="max-h-[50vh] overflow-y-auto"
    >
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized spacer inside outline nav
        role="list"
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const heading = headings[virtualRow.index]
          if (!heading) return null
          return (
            <div
              key={heading.id}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized row wrapper for absolute positioning
              role="listitem"
              aria-setsize={headings.length}
              aria-posinset={virtualRow.index + 1}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 start-0 end-0 pb-0.5"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              <OutlineHeadingButton
                heading={heading}
                isActive={heading.id === activeHeadingId}
                onHeadingClick={onHeadingClick}
              />
            </div>
          )
        })}
      </div>
    </nav>
  )
}

const FADE_DURATION = 100
const PINNED_LEAVE_DELAY = 200
const HOVER_LEAVE_DELAY = 150

const NO_HEADINGS: HeadingItem[] = []

export const OutlineInfoPanel = memo(function OutlineInfoPanel({
  headings = NO_HEADINGS,
  onHeadingClick,
  className,
  activeHeadingId,
  stats,
  belowCover = false,
  noteId
}: OutlineInfoPanelProps) {
  const { t } = useT('notes')
  const dateFormat = useDateFormat()
  const [isExpanded, setIsExpanded] = useState(false)
  const [isPinned, setIsPinned] = useState(false)
  const [isFadingOut, setIsFadingOut] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const delayRef = useRef<NodeJS.Timeout | null>(null)
  const fadeRef = useRef<NodeJS.Timeout | null>(null)

  const clearAllTimeouts = useCallback(() => {
    if (delayRef.current) {
      clearTimeout(delayRef.current)
      delayRef.current = null
    }
    if (fadeRef.current) {
      clearTimeout(fadeRef.current)
      fadeRef.current = null
    }
  }, [])

  const handleMouseEnter = useCallback(() => {
    clearAllTimeouts()
    setIsFadingOut(false)
    setIsExpanded(true)
  }, [clearAllTimeouts])

  const handleMouseLeave = useCallback(() => {
    const delay = isPinned ? PINNED_LEAVE_DELAY : HOVER_LEAVE_DELAY
    delayRef.current = setTimeout(() => {
      setIsFadingOut(true)
      fadeRef.current = setTimeout(() => {
        setIsExpanded(false)
        setIsFadingOut(false)
        setIsPinned(false)
      }, FADE_DURATION)
    }, delay)
  }, [isPinned])

  const handleClick = useCallback(
    (headingId: string) => {
      clearAllTimeouts()
      setIsPinned(true)
      setIsFadingOut(false)
      onHeadingClick?.(headingId)
    },
    [onHeadingClick, clearAllTimeouts]
  )

  const isVirtualized = headings.length > OUTLINE_VIRTUALIZE_THRESHOLD

  // Layout-time scroll sync — useLayoutEffect avoids the no-event-handler false positive.
  useLayoutEffect(() => {
    if (isVirtualized || !isExpanded || isFadingOut || !activeHeadingId || !popupRef.current) {
      return undefined
    }
    const frameId = requestAnimationFrame(() => {
      const activeElement = popupRef.current?.querySelector(
        `[data-heading-id="${activeHeadingId}"]`
      )
      if (activeElement) {
        activeElement.scrollIntoView({ block: 'center', behavior: 'instant' })
      }
    })
    return () => cancelAnimationFrame(frameId)
  }, [isVirtualized, isExpanded, isFadingOut, activeHeadingId])

  useEffect(() => {
    return () => clearAllTimeouts()
  }, [clearAllTimeouts])

  const headingIndexById = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < headings.length; i++) map.set(headings[i].id, i)
    return map
  }, [headings])
  const activeHeadingIndex = activeHeadingId ? (headingIndexById.get(activeHeadingId) ?? -1) : -1

  const collapsedTicks = useMemo(() => buildCollapsedTicks(headings), [headings])
  const activeTickIndex = useMemo(
    () => findActiveTickIndex(collapsedTicks, headings.length, activeHeadingIndex),
    [collapsedTicks, headings.length, activeHeadingIndex]
  )

  const hasOutline = headings.length > 0
  if (!hasOutline && !stats && !noteId) {
    return null
  }

  const verticalLineHeight = Math.max(0, (collapsedTicks.length - 1) * 14 + 4)

  return (
    <div
      ref={containerRef}
      className={cn(
        'outline-indicator',
        'absolute end-4',
        // 36px chrome + the 200px band + the canvas's 24px top padding.
        belowCover ? 'top-[260px]' : 'top-32',
        'hidden md:block z-40',
        className
      )}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {!isExpanded ? (
        <div className="flex items-start gap-0 cursor-pointer">
          {!hasOutline && (
            <div className="flex size-6 items-start justify-end py-1">
              <div
                className="size-1.5 rounded-full bg-text-tertiary opacity-40"
                aria-hidden="true"
              />
            </div>
          )}

          {hasOutline && (
            <div className="flex flex-col items-end gap-2.5 py-1">
              {collapsedTicks.map((tick, index) => {
                const isActive = index === activeTickIndex
                const width = getLineWidth(tick.level)

                return (
                  <div
                    key={tick.id}
                    className="outline-line rounded-full transition-all duration-200"
                    style={{
                      width: `${width}px`,
                      height: isActive ? '2px' : '1px',
                      backgroundColor: isActive
                        ? 'var(--sidebar-terracotta)'
                        : 'var(--text-tertiary)',
                      opacity: isActive ? 1 : 0.4
                    }}
                  />
                )
              })}
            </div>
          )}

          {hasOutline && (
            <div
              className="vertical-connector ms-1.5 mt-1"
              style={{
                width: '1px',
                height: `${verticalLineHeight}px`,
                background:
                  'linear-gradient(to bottom, transparent 0%, rgb(214, 211, 209) 8%, rgb(214, 211, 209) 92%, transparent 100%)'
              }}
              aria-hidden="true"
            />
          )}
        </div>
      ) : (
        <div
          ref={popupRef}
          className={cn(
            'bg-background border border-border/10',
            'shadow-lg rounded-[10px]',
            'min-w-[240px] max-w-[300px]',
            // Anchor the zoom to where the collapsed rail lives (top inline-end)
            'origin-top-right rtl:origin-top-left',
            !isFadingOut &&
              'animate-in fade-in-0 zoom-in-95 duration-150 motion-reduce:animate-none'
          )}
          style={
            isFadingOut
              ? {
                  opacity: 0,
                  transform: 'scale(0.95)',
                  transition: `opacity ${FADE_DURATION}ms ease, transform ${FADE_DURATION}ms ease`
                }
              : undefined
          }
        >
          <div className="py-3 px-3.5 flex flex-col gap-2">
            {hasOutline && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] tracking-[0.05em] uppercase text-text-tertiary font-medium leading-3.5">
                  {t('outline.title')}
                </span>
              </div>
            )}

            {hasOutline &&
              (isVirtualized ? (
                <VirtualizedOutlineNav
                  headings={headings}
                  activeHeadingId={activeHeadingId}
                  activeHeadingIndex={activeHeadingIndex}
                  isFadingOut={isFadingOut}
                  ariaLabel={t('outline.aria')}
                  onHeadingClick={handleClick}
                />
              ) : (
                <nav
                  aria-label={t('outline.aria')}
                  className="flex flex-col gap-0.5 max-h-[50vh] overflow-y-auto"
                >
                  {headings.map((heading) => (
                    <OutlineHeadingButton
                      key={heading.id}
                      heading={heading}
                      isActive={heading.id === activeHeadingId}
                      onHeadingClick={handleClick}
                    />
                  ))}
                </nav>
              ))}

            {hasOutline && (stats || noteId) && <div className="h-px bg-border/50" />}

            {stats && (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-text-tertiary leading-3.5">
                    {t('outline.words', { count: stats.wordCount })}
                  </span>
                  <span className="text-[11px] text-text-tertiary leading-3.5">
                    {formatReadingTime(stats.wordCount, (count) =>
                      t('outline.readTime', { count })
                    )}
                  </span>
                </div>
                {(stats.createdAt || stats.modifiedAt) && (
                  <div className="flex flex-col gap-0.5">
                    {stats.createdAt && (
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-text-tertiary leading-3.5">
                          {t('outline.created')}
                        </span>
                        <span className="text-[11px] text-text-tertiary leading-3.5">
                          {formatStatsDate(stats.createdAt, dateFormat)}
                        </span>
                      </div>
                    )}
                    {stats.modifiedAt && (
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-text-tertiary leading-3.5">
                          {t('outline.modified')}
                        </span>
                        <span className="text-[11px] text-text-tertiary leading-3.5">
                          {formatStatsDate(stats.modifiedAt, dateFormat)}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {noteId && <NoteSyncLine noteId={noteId} />}
          </div>
        </div>
      )}
    </div>
  )
})
