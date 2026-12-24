import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SplitPane } from '../split-pane'

const i18n = vi.hoisted(() => ({ dir: 'ltr' as 'ltr' | 'rtl' }))

vi.mock('react-i18next', () => ({ getI18n: () => ({ dir: () => i18n.dir }) }))
vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: (key: string) => key }) }))

const dragHandleTo = (direction: 'horizontal' | 'vertical', point: number): number => {
  const onResize = vi.fn()
  render(
    <SplitPane direction={direction} ratio={0.5} onResize={onResize}>
      <div>first</div>
      <div>second</div>
    </SplitPane>
  )
  vi.spyOn(screen.getByTestId('split-pane'), 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({ x: 0, y: 0, width: 1000, height: 1000 })
  )

  fireEvent.mouseDown(screen.getByRole('separator'))
  fireEvent.mouseMove(document, { clientX: point, clientY: point })
  fireEvent.mouseUp(document)

  return onResize.mock.lastCall?.[0] as number
}

describe('SplitPane drag direction', () => {
  afterEach(() => {
    i18n.dir = 'ltr'
  })

  it('measures the first pane from the right edge in rtl', () => {
    i18n.dir = 'rtl'
    expect(dragHandleTo('horizontal', 300)).toBeCloseTo(0.7)
  })

  it('measures the first pane from the left edge in ltr', () => {
    expect(dragHandleTo('horizontal', 300)).toBeCloseTo(0.3)
  })

  it('keeps vertical splits measured from the top in rtl', () => {
    i18n.dir = 'rtl'
    expect(dragHandleTo('vertical', 300)).toBeCloseTo(0.3)
  })
})
