import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { ICON_COLOR_IDS } from '@memry/contracts/icon-colors'
import { createRendererI18n } from '@memry/i18n/renderer'
import { IconColorPicker, type IconColorPickerProps } from './IconColorPicker'

vi.mock('@/lib/hugeicon-renderer', () => ({
  HugeIconByName: ({ name, className }: { name: string; className?: string }) => (
    <span data-testid="huge-icon" data-name={name} className={className} />
  )
}))

let i18n: I18nInstance

beforeAll(async () => {
  i18n = await createRendererI18n({ locale: 'en' })
})

const renderColorPicker = (overrides: Partial<IconColorPickerProps> = {}) =>
  render(
    <I18nextProvider i18n={i18n}>
      <IconColorPicker
        currentIcon="icon:UserMultiple02Icon"
        selectedColor={null}
        onSelectColor={vi.fn()}
        onBack={vi.fn()}
        onDone={vi.fn()}
        {...overrides}
      />
    </I18nextProvider>
  )

describe('IconColorPicker', () => {
  it('renders all 18 color swatches in a radiogroup with localized labels', () => {
    renderColorPicker()

    const group = screen.getByRole('radiogroup', { name: 'Background color' })
    expect(group).toBeInTheDocument()

    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(ICON_COLOR_IDS.length)
    expect(screen.getByRole('radio', { name: 'Default' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'Orange' })).toHaveAttribute('aria-checked', 'false')
  })

  it('marks the active color swatch and reflects it on the live preview badge', () => {
    const { container } = renderColorPicker({
      currentIcon: '🚀',
      selectedColor: 'orange'
    })

    expect(screen.getByRole('radio', { name: 'Orange' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'Default' })).toHaveAttribute('aria-checked', 'false')

    const previewBadge = container.querySelector('[data-icon-badge]')
    expect(previewBadge).not.toBeNull()
    expect(previewBadge?.getAttribute('data-icon-color')).toBe('orange')
    expect(previewBadge?.textContent).toBe('🚀')
  })

  it('emits null when selecting default and the color id when selecting a named swatch', () => {
    const onSelectColor = vi.fn()
    renderColorPicker({ selectedColor: 'purple', onSelectColor })

    fireEvent.click(screen.getByRole('radio', { name: 'Orange' }))
    expect(onSelectColor).toHaveBeenCalledWith('orange')

    fireEvent.click(screen.getByRole('radio', { name: 'Default' }))
    expect(onSelectColor).toHaveBeenCalledWith(null)
  })

  it('filters swatches by localized name and shows an empty state with clear search', () => {
    renderColorPicker()

    const search = screen.getByRole('searchbox', { name: 'Search' })
    fireEvent.change(search, { target: { value: 'emera' } })

    const matches = screen.getAllByRole('radio')
    expect(matches).toHaveLength(1)
    expect(matches[0]).toHaveAccessibleName('Emerald')

    fireEvent.change(search, { target: { value: 'not-a-color' } })
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(screen.getByText('No colors match')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'Clear search' })[0])
    expect(screen.getAllByRole('radio')).toHaveLength(ICON_COLOR_IDS.length)
  })

  it('invokes onBack and onDone from the header actions', () => {
    const onBack = vi.fn()
    const onDone = vi.fn()
    renderColorPicker({ onBack, onDone })

    fireEvent.click(screen.getByRole('button', { name: 'Back to icons' }))
    expect(onBack).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onDone).toHaveBeenCalledTimes(1)
  })
})
