import { useEffect, useState } from 'react'

export interface ResizablePanelOptions {
  storageKey: string
  defaultPx: number
  minPx: number
  maxPx: number
}

export interface ResizablePanelState {
  width: number
  setWidth: React.Dispatch<React.SetStateAction<number>>
  isResizing: boolean
  setIsResizing: React.Dispatch<React.SetStateAction<boolean>>
}

// Fraction of the viewport one side panel may occupy. Kept below the day panel's
// 0.5 cap so the two side panels can never both claim half the window.
const VIEWPORT_FRACTION = 0.4

const clamp = (value: number, minPx: number, maxPx: number): number =>
  Math.min(maxPx, Math.max(minPx, value))

const viewportCap = (): number => window.innerWidth * VIEWPORT_FRACTION

/**
 * Width state for a drag-resizable panel: persists the user's last drag to
 * localStorage, skips writes mid-drag, and returns the width capped to the
 * current window (responsive). The cap never reaches the stored width, so a
 * temporary window shrink does not narrow the panel once the window grows back.
 */
export function useResizablePanel({
  storageKey,
  defaultPx,
  minPx,
  maxPx
}: ResizablePanelOptions): ResizablePanelState {
  const [width, setWidth] = useState(() => {
    try {
      const stored = localStorage.getItem(storageKey)
      if (!stored) return defaultPx
      const parsed = Number(stored)
      if (!Number.isFinite(parsed)) return defaultPx
      return clamp(parsed, minPx, maxPx)
    } catch {
      return defaultPx
    }
  })

  const [isResizing, setIsResizing] = useState(false)
  const [cap, setCap] = useState(viewportCap)

  // Persist width, but skip writes mid-drag to avoid thrashing localStorage.
  useEffect(() => {
    if (isResizing) return () => {}
    try {
      localStorage.setItem(storageKey, String(width))
    } catch {
      /* localStorage unavailable */
    }
    return () => {}
  }, [storageKey, width, isResizing])

  // Responsive: never let the panel overflow a shrunk window.
  useEffect(() => {
    const onResize = (): void => setCap(viewportCap())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  return { width: Math.min(width, cap), setWidth, isResizing, setIsResizing }
}
