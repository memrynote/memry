import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { DeviceList } from './device-list'
import { Smartphone, Tablet } from '@/lib/icons'

const getDevices = vi.hoisted(() => vi.fn())

vi.mock('@/services/device-service', () => ({ deviceService: { getDevices } }))
vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: (key: string) => key }) }))

function glyph(Icon: typeof Tablet): string {
  const { container, unmount } = render(<Icon className="w-4 h-4 text-muted-foreground shrink-0" />)
  const html = container.innerHTML
  unmount()
  return html
}

function rowGlyph(name: string): string {
  const row = screen.getByText(name).closest('.group')
  return row?.querySelector('svg')?.outerHTML ?? ''
}

describe('DeviceList device symbol', () => {
  it('draws an iPad from the form factor and falls back to the platform when it is absent', async () => {
    const linkedAt = Date.now()
    getDevices.mockResolvedValue({
      devices: [
        {
          id: 'a',
          name: 'iPad',
          platform: 'ios',
          formFactor: 'tablet',
          isCurrentDevice: false,
          linkedAt
        },
        {
          id: 'b',
          name: 'iPhone',
          platform: 'ios',
          formFactor: 'phone',
          isCurrentDevice: false,
          linkedAt
        },
        { id: 'c', name: 'Old iOS', platform: 'ios', isCurrentDevice: false, linkedAt }
      ]
    })
    const tablet = glyph(Tablet)
    const phone = glyph(Smartphone)
    expect(tablet).not.toBe(phone)

    render(<DeviceList />)
    await screen.findByText('iPad')

    expect(rowGlyph('iPad')).toBe(tablet)
    expect(rowGlyph('iPhone')).toBe(phone)
    expect(rowGlyph('Old iOS')).toBe(phone)
  })
})

describe('DeviceList row actions trigger', () => {
  it('stays visible on keyboard focus and while its menu is open, not only on hover', async () => {
    getDevices.mockResolvedValue({
      devices: [
        { id: 'a', name: 'Laptop', platform: 'macos', isCurrentDevice: false, linkedAt: Date.now() }
      ]
    })

    render(<DeviceList />)
    const trigger = await screen.findByRole('button', { name: 'devices.renameAria' })

    expect(trigger).toHaveClass('opacity-0', 'group-hover:opacity-100')
    expect(trigger).toHaveClass('focus-visible:opacity-100', 'data-[state=open]:opacity-100')

    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(await screen.findByRole('menuitem', { name: 'devices.rename' })).toBeInTheDocument()
    expect(trigger).toHaveAttribute('data-state', 'open')
  })
})
