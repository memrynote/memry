import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WritingRailTabs } from './writing-rail'
import type { WritingRailMode } from './writing-tools-session'

function renderTabs(mode: WritingRailMode) {
  const onSelect = vi.fn()
  render(
    <WritingRailTabs
      mode={mode}
      alternativeCount={2}
      overflowCount={1}
      onSelect={onSelect}
      onClose={vi.fn()}
    />
  )
  return { onSelect, tabs: screen.getAllByRole('tab') }
}

// jsdom does not inherit `direction`, so the browser's `[dir=rtl]` rule plus inheritance is spelled
// out for every element under the root.
function setRtl() {
  document.documentElement.dir = 'rtl'
  const style = document.createElement('style')
  style.id = 'rtl-inherit'
  style.textContent = ":root[dir='rtl'] * { direction: rtl; }"
  document.head.append(style)
}

describe('WritingRailTabs keyboard', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('dir')
    document.getElementById('rtl-inherit')?.remove()
  })

  it('keeps only the selected tab in the tab order', () => {
    const { tabs } = renderTabs('overflow')
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([-1, 0])
  })

  it('selects and focuses the next tab on ArrowRight', async () => {
    const { onSelect, tabs } = renderTabs('alternatives')
    tabs[0].focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(onSelect).toHaveBeenCalledWith('overflow')
    expect(tabs[1]).toHaveFocus()
  })

  it('wraps on ArrowLeft and jumps with Home and End', async () => {
    const { onSelect, tabs } = renderTabs('alternatives')
    tabs[0].focus()
    await userEvent.keyboard('{ArrowLeft}')
    expect(onSelect).toHaveBeenLastCalledWith('overflow')
    expect(tabs[1]).toHaveFocus()
    await userEvent.keyboard('{Home}')
    expect(onSelect).toHaveBeenLastCalledWith('alternatives')
    expect(tabs[0]).toHaveFocus()
    await userEvent.keyboard('{End}')
    expect(onSelect).toHaveBeenLastCalledWith('overflow')
    expect(tabs[1]).toHaveFocus()
  })

  it('mirrors the arrows in RTL', async () => {
    setRtl()
    const { onSelect, tabs } = renderTabs('alternatives')
    tabs[0].focus()
    await userEvent.keyboard('{ArrowLeft}')
    expect(onSelect).toHaveBeenLastCalledWith('overflow')
    expect(tabs[1]).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}')
    expect(onSelect).toHaveBeenLastCalledWith('alternatives')
    expect(tabs[0]).toHaveFocus()
  })
})
