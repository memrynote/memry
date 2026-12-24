import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

import { NavMain } from './nav-main'
import { SidebarProvider } from '@/components/ui/sidebar'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

// jsdom applies no Tailwind, so the mirror is asserted as the classes the
// variants key on. Open rotates 90 to point down in both directions; only the
// closed state mirrors, keyed on the collapsible's `data-state`.
describe('NavMain disclosure chevron', () => {
  it('mirrors only the closed state in RTL', () => {
    render(
      <div dir="rtl">
        <SidebarProvider>
          <NavMain items={[{ title: 'Docs', url: '#', items: [{ title: 'Intro', url: '#' }] }]} />
        </SidebarProvider>
      </div>
    )
    const chevron = screen.getByRole('button', { name: 'Docs' }).querySelector('svg')

    expect(chevron).toHaveClass('rtl:group-data-[state=closed]/collapsible:rotate-180')
    expect(chevron).toHaveClass('group-data-[state=open]/collapsible:rotate-90')
  })
})
