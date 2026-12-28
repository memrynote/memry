import { useScroll, useTransform, type MotionStyle } from 'motion/react'
import { useV2ReducedMotion } from '../reduced-motion'

/** The page column: `max-w-[1176px]` with its `sm:px-6` gutters, which the rails run down. */
const COLUMN = 1176
const GUTTERS = 48
/** How much of a screen height the closing takes. */
const TRAVEL = 0.75
const CORNER = 28

/**
 * A full-bleed room that closes to the page column as it scrolls away, and a nav that starts out
 * at the room's own margin and comes in with it. The room keeps its lower edge, so it stays on
 * the section below; its top edge is already past the nav by the time it moves down.
 */
export function useRoomClose(edge: string): { room?: MotionStyle; bar?: MotionStyle } {
  const still = useV2ReducedMotion()
  const { scrollY } = useScroll()
  const closed = useTransform(scrollY, (y) => {
    if (y <= 0) return 0
    const t = Math.min(y / (window.innerHeight * TRAVEL), 1)
    return t * t * (3 - 2 * t)
  })
  const scale = useTransform(closed, (q) => {
    if (q === 0) return 1
    const width = document.documentElement.clientWidth
    if (width < 640) return 1
    return 1 - q * (1 - (Math.min(width, COLUMN) - GUTTERS) / width)
  })
  // Scaling shrinks the corners too, so they are drawn larger to land on the same radius.
  const borderRadius = useTransform([closed, scale], ([q, s]: number[]) =>
    s === 1 ? 0 : (CORNER * q) / s
  )
  const maxWidth = useTransform(
    closed,
    (q) => `calc((100% - 2 * ${edge} + ${2 * GUTTERS}px) * ${1 - q} + ${COLUMN}px * ${q})`
  )

  if (still) return {}
  return { room: { scale, borderRadius }, bar: { maxWidth } }
}
