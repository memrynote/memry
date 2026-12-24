import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { RatingEditor } from './RatingEditor'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

// The stars sit in a flex row, so in RTL the first star is on the right and the
// fill grows leftward: ArrowLeft adds a star and ArrowRight removes one.

// jsdom neither maps `dir` to `direction` nor inherits `direction`, so this
// rule stands in for the browser's UA stylesheet plus inheritance.
const DIR_RULE = '[dir="rtl"], [dir="rtl"] * { direction: rtl }'

function renderRating(dir: 'ltr' | 'rtl', value: number) {
  const onChange = vi.fn()
  render(
    <div dir={dir}>
      <style>{DIR_RULE}</style>
      <RatingEditor value={value} onChange={onChange} />
    </div>
  )
  return { onChange, star: screen.getAllByRole('button')[1] }
}

describe('rating editor arrow keys', () => {
  it('adds a star on ArrowLeft in RTL', () => {
    const left = renderRating('rtl', 2)
    fireEvent.keyDown(left.star, { key: 'ArrowLeft' })
    expect(left.onChange).toHaveBeenCalledExactlyOnceWith(3)
  })

  it('removes a star on ArrowRight in RTL', () => {
    const right = renderRating('rtl', 2)
    fireEvent.keyDown(right.star, { key: 'ArrowRight' })
    expect(right.onChange).toHaveBeenCalledExactlyOnceWith(1)
  })

  it('keeps ArrowRight adding and ArrowLeft removing in LTR', () => {
    const right = renderRating('ltr', 2)
    fireEvent.keyDown(right.star, { key: 'ArrowRight' })
    expect(right.onChange).toHaveBeenCalledExactlyOnceWith(3)
    fireEvent.keyDown(right.star, { key: 'ArrowLeft' })
    expect(right.onChange).toHaveBeenLastCalledWith(1)
  })

  it('stays within 0 and the max in RTL', () => {
    const full = renderRating('rtl', 5)
    fireEvent.keyDown(full.star, { key: 'ArrowLeft' })
    expect(full.onChange).not.toHaveBeenCalled()
  })
})
