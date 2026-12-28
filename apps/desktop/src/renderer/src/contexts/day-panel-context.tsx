import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode
} from 'react'
import { getTodayString } from '@/lib/journal-utils'
import { useAppCommands } from '@/commands'

const DAY_PANEL_OPEN_KEY = 'day-panel-open'
const DAY_PANEL_WIDTH_KEY = 'day-panel-width'
export const DAY_PANEL_WIDTH_DEFAULT_PX = 320
export const DAY_PANEL_WIDTH_MIN_PX = 280
export const DAY_PANEL_WIDTH_MAX_PX = 600

const widthListeners = new Set<(width: number) => void>()
let liveDayPanelWidth: number | null = null

function readStoredDayPanelWidth(): number {
  try {
    const stored = localStorage.getItem(DAY_PANEL_WIDTH_KEY)
    const parsed = stored ? Number(stored) : Number.NaN
    if (!Number.isFinite(parsed) || parsed <= 0) return DAY_PANEL_WIDTH_DEFAULT_PX
    return Math.min(DAY_PANEL_WIDTH_MAX_PX, Math.max(DAY_PANEL_WIDTH_MIN_PX, parsed))
  } catch {
    return DAY_PANEL_WIDTH_DEFAULT_PX
  }
}

export function getDayPanelWidth(): number {
  return liveDayPanelWidth ?? readStoredDayPanelWidth()
}

function clampDayPanelWidthToViewport(width: number): number {
  if (typeof window === 'undefined' || window.innerWidth <= 0) return width
  return Math.min(width, window.innerWidth * 0.5)
}

function getEffectiveDayPanelWidth(): number {
  return clampDayPanelWidthToViewport(getDayPanelWidth())
}

function emitDayPanelWidth(width: number): void {
  const effective = clampDayPanelWidthToViewport(width)
  for (const listener of Array.from(widthListeners)) {
    listener(effective)
  }
}

export function subscribeDayPanelWidth(listener: (width: number) => void): () => void {
  widthListeners.add(listener)
  return () => {
    widthListeners.delete(listener)
  }
}

function persistDayPanelWidth(): void {
  if (liveDayPanelWidth === null) return
  try {
    localStorage.setItem(DAY_PANEL_WIDTH_KEY, String(liveDayPanelWidth))
    liveDayPanelWidth = null
  } catch {
    /* localStorage unavailable: keep the in-memory width */
  }
}

export interface DayPanelContextValue {
  isOpen: boolean
  selectedDate: string
  selectedTaskId: string | null
  isResizing: boolean
  toggle: () => void
  open: () => void
  close: () => void
  openForDayView: (date: string) => void
  closeForDayView: () => void
  openForTask: (taskId: string) => void
  setDate: (date: string) => void
  getWidth: () => number
  subscribeWidth: (listener: (width: number) => void) => () => void
  setWidth: React.Dispatch<React.SetStateAction<number>>
  setIsResizing: React.Dispatch<React.SetStateAction<boolean>>
}

interface DayPanelProviderProps {
  children: ReactNode
  defaultOpen?: boolean
}

const DayPanelContext = createContext<DayPanelContextValue | null>(null)

export const useDayPanel = (): DayPanelContextValue => {
  const context = useContext(DayPanelContext)
  if (!context) {
    throw new Error('useDayPanel must be used within a DayPanelProvider')
  }
  return context
}

export const DayPanelProvider = ({
  children,
  defaultOpen = false
}: DayPanelProviderProps): React.JSX.Element => {
  const [isOpen, setIsOpen] = useState(() => {
    try {
      const stored = localStorage.getItem(DAY_PANEL_OPEN_KEY)
      if (stored !== null) return stored === 'true'
    } catch {
      /* localStorage unavailable */
    }
    return defaultOpen
  })

  const [isResizing, setIsResizingState] = useState(false)
  const isResizingRef = useRef(false)
  const [selectedDate, setSelectedDate] = useState(getTodayString)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const autoModeRef = useRef(false)

  useEffect(() => {
    try {
      localStorage.setItem(DAY_PANEL_OPEN_KEY, String(isOpen))
    } catch {
      /* localStorage unavailable */
    }
  }, [isOpen])

  // Notify subscribed layout nodes directly on viewport resize instead of mutating
  // :root custom properties (which invalidates style across the entire document) or
  // storing live width in React context (which re-renders the workspace tree).
  useLayoutEffect(() => {
    const syncViewportWidth = (): void => {
      emitDayPanelWidth(getDayPanelWidth())
    }
    syncViewportWidth()
    window.addEventListener('resize', syncViewportWidth)
    return () => {
      window.removeEventListener('resize', syncViewportWidth)
      if (isResizingRef.current) {
        isResizingRef.current = false
        persistDayPanelWidth()
      }
    }
  }, [])

  const getWidth = useCallback(() => getEffectiveDayPanelWidth(), [])

  const setWidth = useCallback<React.Dispatch<React.SetStateAction<number>>>((action) => {
    const nextWidth = typeof action === 'function' ? action(getDayPanelWidth()) : action
    if (!Number.isFinite(nextWidth)) return
    liveDayPanelWidth = nextWidth
    emitDayPanelWidth(nextWidth)
    if (!isResizingRef.current) {
      persistDayPanelWidth()
    }
  }, [])

  const setIsResizing = useCallback<React.Dispatch<React.SetStateAction<boolean>>>((action) => {
    const next = typeof action === 'function' ? action(isResizingRef.current) : action
    isResizingRef.current = next
    if (!next) {
      persistDayPanelWidth()
    }
    setIsResizingState(next)
  }, [])

  const toggle = useCallback(() => {
    autoModeRef.current = false
    setIsOpen((prev) => !prev)
  }, [])

  // No editor owns ⌘⇧B, so the command also runs while typing in a note or field.
  useAppCommands('dayPanel', { 'view.toggleDayPanel': { run: toggle } })

  const open = useCallback(() => {
    autoModeRef.current = false
    setIsOpen(true)
  }, [])

  const close = useCallback(() => {
    autoModeRef.current = false
    setSelectedTaskId(null)
    setIsOpen(false)
  }, [])

  const openForDayView = useCallback((date: string) => {
    setSelectedTaskId(null)
    setSelectedDate(date)
    setIsOpen((prev) => {
      if (prev) return prev
      autoModeRef.current = true
      return true
    })
  }, [])

  const openForTask = useCallback((taskId: string) => {
    autoModeRef.current = false
    setSelectedTaskId(taskId)
    setIsOpen(true)
  }, [])

  const closeForDayView = useCallback(() => {
    setIsOpen((prev) => {
      if (!prev) return prev
      if (!autoModeRef.current) return prev
      autoModeRef.current = false
      return false
    })
  }, [])

  const setDate = useCallback((date: string) => {
    setSelectedDate(date)
  }, [])

  const value = useMemo<DayPanelContextValue>(
    () => ({
      isOpen,
      selectedDate,
      selectedTaskId,
      isResizing,
      toggle,
      open,
      close,
      openForDayView,
      closeForDayView,
      openForTask,
      setDate,
      getWidth,
      subscribeWidth: subscribeDayPanelWidth,
      setWidth,
      setIsResizing
    }),
    [
      isOpen,
      selectedDate,
      selectedTaskId,
      isResizing,
      toggle,
      open,
      close,
      openForDayView,
      closeForDayView,
      openForTask,
      setDate,
      getWidth,
      setWidth,
      setIsResizing
    ]
  )

  return <DayPanelContext.Provider value={value}>{children}</DayPanelContext.Provider>
}

export default DayPanelProvider
