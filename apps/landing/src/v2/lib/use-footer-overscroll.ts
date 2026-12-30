import { useCallback, useEffect, useRef, useState } from 'react'
import { useV2ReducedMotion } from '../reduced-motion'
import {
  applyOverscrollDelta,
  INITIAL_OVERSCROLL_STATE,
  resetOverscroll,
  tickOverscrollDecay,
  toggleOverscrollBloom
} from './footer-overscroll'
import type { OverscrollState } from './footer-overscroll'

const BOTTOM_THRESHOLD_PX = 8
const RESET_SCROLL_DISTANCE_PX = 140
const DECAY_IDLE_WAIT_MS = 700

function getDistanceFromBottom(): number {
  return document.documentElement.scrollHeight - window.innerHeight - window.scrollY
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export function useFooterOverscroll(): {
  readonly state: OverscrollState
  readonly reducedMotion: boolean
  readonly toggleBloom: () => void
} {
  const [state, setState] = useState<OverscrollState>(INITIAL_OVERSCROLL_STATE)
  const reducedMotion = useV2ReducedMotion()

  const lastPullAtRef = useRef(0)
  const lastTouchYRef = useRef<number | null>(null)

  useEffect(() => {
    const handleScroll = () => {
      if (getDistanceFromBottom() > RESET_SCROLL_DISTANCE_PX) {
        setState((prev) => (prev.charge > 0 ? resetOverscroll(prev) : prev))
      }
    }

    window.addEventListener('scroll', handleScroll, { passive: true })

    if (reducedMotion) {
      return () => {
        window.removeEventListener('scroll', handleScroll)
      }
    }

    const handleWheel = (event: WheelEvent) => {
      const isAtBottom = getDistanceFromBottom() <= BOTTOM_THRESHOLD_PX
      if (event.deltaY > 0 && isAtBottom) lastPullAtRef.current = performance.now()
      setState((prev) => applyOverscrollDelta(prev, event.deltaY, isAtBottom))
    }

    const handleTouchStart = (event: TouchEvent) => {
      lastTouchYRef.current = event.touches[0]?.clientY ?? null
    }

    const handleTouchMove = (event: TouchEvent) => {
      const currentY = event.touches[0]?.clientY
      if (currentY === undefined || lastTouchYRef.current === null) return
      const deltaY = (lastTouchYRef.current - currentY) * 1.6
      lastTouchYRef.current = currentY
      const isAtBottom = getDistanceFromBottom() <= BOTTOM_THRESHOLD_PX
      if (deltaY > 0 && isAtBottom) lastPullAtRef.current = performance.now()
      setState((prev) => applyOverscrollDelta(prev, deltaY, isAtBottom))
    }

    const handleTouchEnd = () => {
      lastTouchYRef.current = null
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowDown' && event.key !== 'PageDown') return
      if (isEditableElement(event.target)) return
      if (getDistanceFromBottom() > BOTTOM_THRESHOLD_PX) return
      lastPullAtRef.current = performance.now()
      setState((prev) => applyOverscrollDelta(prev, 90, true))
    }

    window.addEventListener('wheel', handleWheel, { passive: true })
    window.addEventListener('touchstart', handleTouchStart, { passive: true })
    window.addEventListener('touchmove', handleTouchMove, { passive: true })
    window.addEventListener('touchend', handleTouchEnd, { passive: true })
    window.addEventListener('touchcancel', handleTouchEnd, { passive: true })
    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('scroll', handleScroll)
      window.removeEventListener('wheel', handleWheel)
      window.removeEventListener('touchstart', handleTouchStart)
      window.removeEventListener('touchmove', handleTouchMove)
      window.removeEventListener('touchend', handleTouchEnd)
      window.removeEventListener('touchcancel', handleTouchEnd)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [reducedMotion])

  useEffect(() => {
    if (state.phase !== 'charging') return undefined

    let frameId = 0
    let prevTime = performance.now()

    const step = (now: number) => {
      const dt = Math.min(64, Math.max(0, now - prevTime))
      prevTime = now
      if (now - lastPullAtRef.current >= DECAY_IDLE_WAIT_MS) {
        setState((prev) => tickOverscrollDecay(prev, dt))
      }
      frameId = window.requestAnimationFrame(step)
    }

    frameId = window.requestAnimationFrame(step)
    return () => window.cancelAnimationFrame(frameId)
  }, [state.phase])

  const toggleBloom = useCallback(() => {
    setState((prev) => toggleOverscrollBloom(prev))
  }, [])

  return { state, reducedMotion, toggleBloom }
}
