import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'
import type { EditorView } from '@tiptap/pm/view'

import type { TableAxis } from './table-bulk-edit'
import { locate, wrapperCoords } from './table-handle-geometry'
import {
  canReorderTableLine,
  currentSourceCell,
  reorderTableLine,
  tableReorderSource
} from './table-reorder'
import type { TableMarkdownWriter } from './table-reorder-header'

const DRAG_THRESHOLD = 5

type DropLine = {
  insetInlineStart: number
  insetBlockStart: number
  inlineSize: number
  blockSize: number
}

export function useTableReorderGesture() {
  const press = useRef<(() => void) | null>(null)
  const [drag, setDrag] = useState<{ axis: TableAxis; line: DropLine | null } | null>(null)
  useEffect(() => () => press.current?.(), [])

  const begin = useCallback(
    ({
      event,
      view,
      writer,
      axis,
      cell,
      openMenu,
      updateHover
    }: {
      event: PointerEvent<HTMLButtonElement>
      view: EditorView
      writer: TableMarkdownWriter
      axis: TableAxis
      cell: HTMLTableCellElement
      openMenu: () => void
      updateHover: (target: Element | null) => void
    }): void => {
      if (!event.isPrimary || event.button !== 0 || press.current) return
      const seam = locate(cell)
      const source = tableReorderSource(view, cell, axis, writer)
      if (!seam || !source) return
      const { wrapper, table } = seam
      const { pointerId, clientX: startX, clientY: startY, currentTarget: button } = event
      const owner = button.ownerDocument.defaultView
      if (!owner) return

      event.preventDefault()
      const controller = new AbortController()
      let phase: 'pressed' | 'dragging' = 'pressed'
      let frame: number | null = null
      let latestPointer: MouseEvent = event.nativeEvent
      let shownLine: DropLine | null | undefined
      const stopPress = () => {
        controller.abort()
        if (frame !== null) owner.cancelAnimationFrame(frame)
        press.current = null
      }
      press.current = stopPress
      const crossedThreshold = ({ clientX, clientY }: MouseEvent) =>
        Math.hypot(clientX - startX, clientY - startY) >= DRAG_THRESHOLD
      const hitTarget = ({ clientX, clientY }: MouseEvent) =>
        button.ownerDocument.elementFromPoint(clientX, clientY)

      const dropTarget = (pointer: MouseEvent) => {
        const hit = hitTarget(pointer)
        if (!cell.isConnected || hit?.closest('.tableWrapper') !== wrapper) return null
        const { clientX, clientY } = pointer
        const tableRect = table.getBoundingClientRect()
        const row = axis === 'row'
        const segment = row
          ? Array.from(table.rows).find((element) => {
              const bounds = element.getBoundingClientRect()
              return bounds.top <= clientY && clientY < bounds.bottom
            })
          : (hit.closest<HTMLTableCellElement>('td, th') ??
            Array.from(table.rows[0]?.cells ?? []).find((element) => {
              const bounds = element.getBoundingClientRect()
              return bounds.left <= clientX && clientX < bounds.right
            }))
        if (!segment) return null
        // WebKit gives <col> zero-sized boxes. A real cell gives both its bounds
        // and its grid column, including when a preceding cell spans columns.
        let to: number
        if (segment instanceof HTMLTableRowElement) {
          to = segment.rowIndex
        } else {
          const target = tableReorderSource(view, segment, axis, writer)
          if (!target || target.table !== source.table) return null
          if (source.from < target.from) to = target.end - 1
          else if (source.from >= target.end) to = target.from
          else return null
        }
        if (!canReorderTableLine(view, source, to)) return null
        const { inlineStartOf, blockStartOf } = wrapperCoords(wrapper)
        const rect = segment.getBoundingClientRect()
        const after = source.from < to
        const line: DropLine = row
          ? {
              insetInlineStart: inlineStartOf(tableRect),
              insetBlockStart: blockStartOf(rect) + (after ? rect.height : 0),
              inlineSize: tableRect.width,
              blockSize: 3
            }
          : {
              insetInlineStart: inlineStartOf(rect) + (after ? rect.width : 0),
              insetBlockStart: blockStartOf(tableRect),
              inlineSize: 3,
              blockSize: tableRect.height
            }
        return { to, line }
      }

      const paintGuide = () => {
        frame = null
        const line = dropTarget(latestPointer)?.line ?? null
        if (
          shownLine !== undefined &&
          line?.insetInlineStart === shownLine?.insetInlineStart &&
          line?.insetBlockStart === shownLine?.insetBlockStart &&
          line?.inlineSize === shownLine?.inlineSize &&
          line?.blockSize === shownLine?.blockSize
        ) {
          return
        }
        shownLine = line
        setDrag({ axis, line })
      }

      const finish = (target: Element | null = null): void => {
        stopPress()
        if (phase === 'dragging') {
          setDrag(null)
          updateHover(target)
        }
      }
      const options = { capture: true, signal: controller.signal }
      owner.addEventListener(
        'pointermove',
        (pointer) => {
          if (pointer.pointerId !== pointerId) return
          if ((pointer.buttons & 1) === 0) {
            finish()
            return
          }
          if (phase === 'pressed' && !crossedThreshold(pointer)) return
          phase = 'dragging'
          latestPointer = pointer
          frame ??= owner.requestAnimationFrame(paintGuide)
        },
        options
      )
      owner.addEventListener(
        'pointerup',
        (pointer) => {
          if (pointer.pointerId !== pointerId || pointer.button !== 0) return
          const moved = phase === 'dragging' || crossedThreshold(pointer)
          if (moved) phase = 'dragging'
          const target = moved ? dropTarget(pointer) : null
          if (target) reorderTableLine(view, source, target.to)
          const hit = hitTarget(pointer)
          finish(hit)
          if (!moved && button.contains(hit)) {
            if (button.isConnected && currentSourceCell(view, source)) openMenu()
            else updateHover(null)
          }
        },
        options
      )
      owner.addEventListener(
        'pointercancel',
        (pointer) => {
          if (pointer.pointerId === pointerId) finish()
        },
        options
      )
      owner.addEventListener(
        'pointerout',
        (pointer) => {
          if (pointer.pointerId === pointerId && pointer.relatedTarget === null) finish()
        },
        options
      )
      owner.addEventListener('blur', () => finish(), { signal: controller.signal })
      owner.addEventListener(
        'keydown',
        (key) => {
          if (key.key !== 'Escape') return
          key.preventDefault()
          key.stopPropagation()
          finish()
        },
        options
      )
    },
    []
  )

  const isPressed = useCallback(() => press.current !== null, [])
  return { begin, drag, isPressed }
}
