import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Tab, TabType } from '@/contexts/tabs/types'
import { HoverCard, HoverCardTrigger, HoverCardContent } from '@/components/ui/hover-card'
import { notesService } from '@/services/notes-service'
import type { WikiLinkPreview } from '@/services/notes-service'
import { TabPreviewCard } from './tab-preview-card'

const PREVIEWABLE_TYPES: ReadonlySet<TabType> = new Set(['note', 'journal', 'file'])

const OPEN_DELAY = 400
const CLOSE_DELAY = 200

interface TabHoverPreviewProps {
  tab: Tab
  /** Suppresses and closes the preview while the tab is being dragged */
  disabled?: boolean
  children: ReactNode
}

export const TabHoverPreview = memo(function TabHoverPreview({
  tab,
  disabled = false,
  children
}: TabHoverPreviewProps): React.JSX.Element {
  if (!PREVIEWABLE_TYPES.has(tab.type)) {
    return <>{children}</>
  }

  return (
    <LazyTabHoverPreview title={tab.title} disabled={disabled}>
      {children}
    </LazyTabHoverPreview>
  )
})

function LazyTabHoverPreview({
  title,
  disabled,
  children
}: {
  title: string
  disabled: boolean
  children: ReactNode
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false)
  const openTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
  }, [])

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const clearAllTimers = useCallback(() => {
    clearOpenTimer()
    clearCloseTimer()
  }, [clearOpenTimer, clearCloseTimer])

  if (disabled && isOpen) {
    setIsOpen(false)
  }

  useEffect(() => {
    if (disabled) {
      clearAllTimers()
    }
  }, [disabled, clearAllTimers])

  useEffect(() => clearAllTimers, [clearAllTimers])

  const scheduleOpen = useCallback(() => {
    if (disabled) return
    clearCloseTimer()
    if (isOpen || openTimerRef.current !== null) return
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null
      setIsOpen(true)
    }, OPEN_DELAY)
  }, [disabled, isOpen, clearCloseTimer])

  const scheduleClose = useCallback(() => {
    clearOpenTimer()
    if (!isOpen || closeTimerRef.current !== null) return
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setIsOpen(false)
    }, CLOSE_DELAY)
  }, [isOpen, clearOpenTimer])

  const handlePointerEnter = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === 'touch') return
      scheduleOpen()
    },
    [scheduleOpen]
  )

  const handlePointerLeave = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === 'touch') return
      scheduleClose()
    },
    [scheduleClose]
  )

  const handleBlur = useCallback(
    (e: React.FocusEvent<HTMLDivElement>) => {
      if (e.currentTarget.contains(e.relatedTarget)) return
      scheduleClose()
    },
    [scheduleClose]
  )

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        clearAllTimers()
        setIsOpen(false)
      }
    },
    [clearAllTimers]
  )

  const handleContentPointerEnter = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      if (e.pointerType === 'touch') return
      clearCloseTimer()
    },
    [clearCloseTimer]
  )

  const handleContentPointerLeave = useCallback(
    (e: React.PointerEvent) => {
      // Prevent Radix HoverCardContent from starting its own internal close timer,
      // which cannot be cancelled when the pointer returns to our trigger wrapper.
      e.preventDefault()
      if (e.pointerType === 'touch') return
      scheduleClose()
    },
    [scheduleClose]
  )

  const showCard = isOpen && !disabled

  return (
    <div
      className="relative w-full min-w-0"
      data-tab-hover-trigger=""
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={scheduleOpen}
      onBlur={handleBlur}
    >
      {children}
      {showCard && (
        <HoverCard open onOpenChange={handleOpenChange} openDelay={0} closeDelay={CLOSE_DELAY}>
          <HoverCardTrigger asChild>
            <span aria-hidden="true" className="pointer-events-none absolute inset-0" />
          </HoverCardTrigger>
          <HoverCardContent
            side="bottom"
            align="start"
            sideOffset={6}
            onPointerEnter={handleContentPointerEnter}
            onPointerLeave={handleContentPointerLeave}
            className="w-[280px] p-0 rounded-[10px] border-border/40 shadow-[var(--shadow-dropdown)]"
          >
            <TabPreviewContent title={title} />
          </HoverCardContent>
        </HoverCard>
      )}
    </div>
  )
}

function TabPreviewContent({ title }: { title: string }) {
  const [preview, setPreview] = useState<WikiLinkPreview | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const abortRef = useRef(false)

  useEffect(() => {
    abortRef.current = false

    notesService
      .previewByTitle(title)
      .then((data) => {
        if (!abortRef.current) {
          setPreview(data)
          setIsLoading(false)
        }
      })
      .catch(() => {
        if (!abortRef.current) {
          setIsLoading(false)
        }
      })

    return () => {
      abortRef.current = true
    }
  }, [title])

  return <TabPreviewCard preview={preview} isLoading={isLoading} />
}
