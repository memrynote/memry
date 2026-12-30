import {
  useLayoutEffect,
  useState,
  createElement,
  type ReactElement,
  type CSSProperties
} from 'react'

import type { AnchorRect } from './types'

export const POPOVER_WIDTH = 288
export const POPOVER_GAP = 8
/** Minimum distance kept between a popover and every window edge. */
export const POPOVER_VIEWPORT_MARGIN = 8

export interface PopoverPosition {
  overflows?: boolean
  arrow?: { x: number; y: number; rotation: number }
  top: number
  left: number
  /** Tallest the popover may be while staying fully inside the window. */
  maxHeight: number
}

export function computePopoverPosition(
  anchor: AnchorRect,
  options: {
    width?: number
    estimatedHeight?: number
    viewport?: { width: number; height: number }
  } = {}
): PopoverPosition {
  const requestedWidth = options.width ?? POPOVER_WIDTH
  const estimatedHeight = options.estimatedHeight ?? 240
  const viewportWidth =
    options.viewport?.width ?? (typeof window !== 'undefined' ? window.innerWidth : 1024)
  const viewportHeight =
    options.viewport?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 768)
  const margin = POPOVER_VIEWPORT_MARGIN

  const width = Math.min(requestedWidth, viewportWidth - 2 * margin)
  const maxHeight = Math.max(0, viewportHeight - margin * 2)
  const height = Math.min(estimatedHeight, maxHeight)
  const right = anchor.x + anchor.width + POPOVER_GAP
  const left = anchor.x - width - POPOVER_GAP
  const fitsRight = right + width <= viewportWidth - margin
  const centerX = anchor.x + anchor.width / 2
  const centerY = anchor.y + anchor.height / 2
  const clampX = (x: number) => Math.max(margin, Math.min(x, viewportWidth - margin - width))
  const clampY = (y: number) => Math.max(margin, Math.min(y, viewportHeight - margin - height))

  // Toolbar and marquee creation have coordinates but no event cell.
  if (!anchor.getElement) {
    return { left: clampX(fitsRight ? right : left), top: clampY(anchor.y), maxHeight }
  }

  if (fitsRight || left >= margin) {
    const top = clampY(centerY - height / 2)
    return {
      left: fitsRight ? right : left,
      top,
      maxHeight,
      arrow: {
        x: fitsRight ? right : left + width,
        y: Math.max(top + 16, Math.min(centerY, top + height - 16)),
        rotation: fitsRight ? -45 : 135
      }
    }
  }

  // Prefer above a full-width day chip until it no longer fits.
  const above = anchor.y - POPOVER_GAP - margin
  const below = viewportHeight - margin - anchor.y - anchor.height - POPOVER_GAP
  const placeAbove = above >= height || above > below
  const available = placeAbove ? above : below
  const limit = available >= 120 ? available : maxHeight
  const edge = placeAbove ? anchor.y - POPOVER_GAP : anchor.y + anchor.height + POPOVER_GAP
  const x = clampX(centerX - width / 2)
  const renderedHeight = Math.min(height, limit)
  const top = Math.max(
    margin,
    Math.min(placeAbove ? edge - renderedHeight : edge, viewportHeight - margin - renderedHeight)
  )
  return {
    left: x,
    top,
    maxHeight: limit,
    arrow: {
      x: Math.max(x + 16, Math.min(centerX, x + width - 16)),
      y: placeAbove ? top + renderedHeight : top,
      rotation: placeAbove ? 225 : 45
    }
  }
}

function visibleCell(anchor: AnchorRect): AnchorRect | null {
  if (!anchor.getElement || (!anchor.width && !anchor.height)) return anchor
  const cell = anchor.getElement()
  if (!cell?.isConnected) return null
  const rect = cell.getBoundingClientRect()
  const bounds =
    anchor.getClipBounds?.() ??
    cell
      .closest('[data-calendar-clip], [data-calendar-scroll], [data-testid="calendar-view"]')
      ?.getBoundingClientRect()
  const x = Math.max(0, bounds?.left ?? 0, rect.left)
  const y = Math.max(0, bounds?.top ?? 0, rect.top)
  const width = Math.min(window.innerWidth, bounds?.right ?? Infinity, rect.right) - x
  const height = Math.min(window.innerHeight, bounds?.bottom ?? Infinity, rect.bottom) - y
  return width > 0 && height > 0 ? { ...anchor, x, y, width, height } : null
}

export function useAnchoredPopoverPosition(
  anchor: AnchorRect,
  options: { width?: number; estimatedHeight?: number } = {}
): { ref: (node: HTMLElement | null) => void; style: CSSProperties; arrow: ReactElement | null } {
  const { width = POPOVER_WIDTH, estimatedHeight = 240 } = options
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [position, setPosition] = useState<PopoverPosition | null>(() =>
    computePopoverPosition(anchor, { width, estimatedHeight })
  )

  useLayoutEffect(() => {
    if (!node) return undefined
    const update = () => {
      const cell = visibleCell(anchor)
      const height = node.scrollHeight + node.offsetHeight - node.clientHeight
      if (!cell) {
        setPosition(null)
        return
      }
      const naturalHeight = height || estimatedHeight
      const next = computePopoverPosition(cell, { width, estimatedHeight: naturalHeight })
      setPosition({ ...next, overflows: naturalHeight > next.maxHeight })
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(node)
    const cell = anchor.getElement?.()
    const view = anchor.view ?? cell?.closest('[data-testid="calendar-view"]')
    if (cell) observer?.observe(cell)
    if (view) observer?.observe(view)
    const mutations = view && new MutationObserver(update)
    if (view) mutations?.observe(view, { childList: true, subtree: true })
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      mutations?.disconnect()
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [anchor, node, width, estimatedHeight])

  const arrow = position?.arrow
  return {
    ref: setNode,
    style: {
      top: position?.top,
      left: position?.left,
      visibility: position ? undefined : 'hidden',
      width,
      maxWidth: `calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px)`,
      maxHeight: position?.maxHeight,
      overflowY: position?.overflows ? 'auto' : undefined
    },
    arrow: arrow
      ? createElement('span', {
          'aria-hidden': true,
          className: 'pointer-events-none fixed z-10 rounded-[2px] border border-border bg-popover',
          style: {
            width: 12,
            height: 12,
            left: arrow.x - 6,
            top: arrow.y - 6,
            transform: `rotate(${arrow.rotation}deg)`,
            clipPath: 'polygon(0 0, 115% 0, 0 115%)'
          }
        })
      : null
  }
}
