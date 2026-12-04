import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { SidebarSection } from './sidebar-section'
import { SidebarProvider } from '@/components/ui/sidebar'

// The header's disclosure arrows are spatial: the chevron points from the start
// edge into the section, so "open" is the key toward the inline end. In RTL that
// is ArrowLeft, and ArrowRight closes.

// jsdom neither maps `dir` to `direction` nor inherits `direction`, so this
// rule stands in for the browser's UA stylesheet plus inheritance.
const DIR_RULE = '[dir="rtl"], [dir="rtl"] * { direction: rtl }'

function renderSection(dir: 'ltr' | 'rtl') {
  render(
    <div dir={dir}>
      <style>{DIR_RULE}</style>
      <SidebarProvider>
        <SidebarSection id={`arrows-${dir}`} label="Notes" defaultExpanded={false}>
          <div>child</div>
        </SidebarSection>
      </SidebarProvider>
    </div>
  )
  return screen.getByRole('button', { name: /^Notes section/ })
}

beforeEach(() => {
  localStorage.clear()
})

// jsdom applies no Tailwind, so the mirror is asserted as the class the `rtl:`
// variant keys on; the live `ar` screenshot pass checks the look.
describe('sidebar section chevron', () => {
  it('points toward the inline end when closed and down when open', async () => {
    const user = userEvent.setup()
    const header = renderSection('rtl')
    const chevron = header.querySelector('svg')

    expect(chevron).toHaveClass('rtl:rotate-180')
    expect(chevron).not.toHaveClass('rotate-90')

    await user.click(header)
    expect(chevron).toHaveClass('rotate-90')
    expect(chevron).not.toHaveClass('rtl:rotate-180')
  })
})

describe('sidebar section arrow keys', () => {
  it('opens on ArrowLeft and closes on ArrowRight in RTL', async () => {
    const user = userEvent.setup()
    const header = renderSection('rtl')
    header.focus()

    await user.keyboard('{ArrowRight}')
    expect(header).toHaveAttribute('aria-expanded', 'false')

    await user.keyboard('{ArrowLeft}')
    expect(header).toHaveAttribute('aria-expanded', 'true')

    await user.keyboard('{ArrowLeft}')
    expect(header).toHaveAttribute('aria-expanded', 'true')

    await user.keyboard('{ArrowRight}')
    expect(header).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens on ArrowRight and closes on ArrowLeft in LTR', async () => {
    const user = userEvent.setup()
    const header = renderSection('ltr')
    header.focus()

    await user.keyboard('{ArrowLeft}')
    expect(header).toHaveAttribute('aria-expanded', 'false')

    await user.keyboard('{ArrowRight}')
    expect(header).toHaveAttribute('aria-expanded', 'true')

    await user.keyboard('{ArrowLeft}')
    expect(header).toHaveAttribute('aria-expanded', 'false')
  })
})
