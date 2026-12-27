import type { MouseEvent as ReactMouseEvent } from 'react'

export interface CoverPickerAnchor {
  x: number
  y: number
}

export function coverPickerAnchorFrom(event: ReactMouseEvent<HTMLElement>): CoverPickerAnchor {
  // Keyboard activation of a button reports a click at 0/0, which would pin the
  // picker to the viewport corner; the button's own centre is the real origin.
  if (event.clientX === 0 && event.clientY === 0) {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }
  return { x: event.clientX, y: event.clientY }
}
