import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PanelResizeRail } from './panel-resize-rail'

// The rail sits on the panel's inline-start edge. In LTR that edge is on the
// left, so dragging left widens the panel; in RTL the panel docks on the left
// and the rail is its right edge, so dragging right widens it.
function dragRail(fromX: number, toX: number): number {
  let width = 300
  const setWidth = vi.fn((next: React.SetStateAction<number>) => {
    width = typeof next === 'function' ? next(width) : next
  })
  render(
    <PanelResizeRail
      width={300}
      setWidth={setWidth}
      setIsResizing={vi.fn()}
      minPx={200}
      maxPx={600}
      defaultPx={300}
      ariaLabel="Resize panel"
    />
  )
  fireEvent.mouseDown(screen.getByRole('button', { name: 'Resize panel' }), { clientX: fromX })
  fireEvent.mouseMove(document, { clientX: toX })
  fireEvent.mouseUp(document)
  return width
}

describe('PanelResizeRail', () => {
  afterEach(() => {
    document.documentElement.dir = ''
  })

  it('widens the panel when dragged toward the page in LTR', () => {
    document.documentElement.dir = 'ltr'
    expect(dragRail(500, 450)).toBe(350)
  })

  it('widens the panel when dragged toward the page in RTL', () => {
    document.documentElement.dir = 'rtl'
    expect(dragRail(500, 550)).toBe(350)
  })
})
