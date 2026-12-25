import { useCallback, useEffect, useRef, type PointerEvent } from 'react'

export function headsIntoPanel(
  {
    clientX,
    clientY,
    movementX,
    movementY
  }: Pick<PointerEvent, 'clientX' | 'clientY' | 'movementX' | 'movementY'>,
  panel: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
): boolean {
  if (clientY < panel.top) {
    if (movementY <= 0) return false
    const x = clientX + ((panel.top - clientY) * movementX) / movementY
    return x >= panel.left && x <= panel.right
  }

  if (movementX === 0) return false
  const edge = movementX > 0 ? panel.left : panel.right
  const steps = (edge - clientX) / movementX
  const y = clientY + steps * movementY
  return steps > 0 && y >= panel.top && y <= panel.bottom
}

export function usePanelHover() {
  const panel = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const cancel = useCallback(() => window.clearTimeout(timer.current), [])
  useEffect(() => cancel, [cancel])

  // Crossing another trigger on the way to a panel shouldn't replace the destination.
  function activate(event: PointerEvent, select: () => void) {
    cancel()
    if (panel.current && headsIntoPanel(event, panel.current.getBoundingClientRect())) {
      timer.current = window.setTimeout(select, 80)
    } else {
      select()
    }
  }

  return { panel, activate, cancel }
}
