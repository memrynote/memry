import { afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectWidgetTabs } from './project-widget-header'

const counts = { tasks: 2, notes: 1, files: 0, events: 0 }

// jsdom does not inherit `direction`, so the browser's `[dir=rtl]` rule plus inheritance is spelled
// out for every element under the root.
const setRtl = (): void => {
  document.documentElement.dir = 'rtl'
  const style = document.createElement('style')
  style.id = 'rtl-inherit'
  style.textContent = ":root[dir='rtl'] * { direction: rtl; }"
  document.head.append(style)
}

describe('ProjectWidgetTabs in RTL', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('dir')
    document.getElementById('rtl-inherit')?.remove()
  })

  it('moves to the tab on the left with ArrowLeft, where the next tab sits', async () => {
    setRtl()
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<ProjectWidgetTabs active="overview" onChange={onChange} counts={counts} />)

    screen.getByRole('tab', { name: /overview/i }).focus()
    await user.keyboard('{ArrowLeft}')

    expect(onChange).toHaveBeenCalledWith('tasks')
  })
})
