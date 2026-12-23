import { describe, it, expect, vi, beforeAll } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { EmojiPicker } from './EmojiPicker'

// emoji-mart renders a heavy DOM tree that jsdom does not need for layout or flow assertions.
vi.mock('@emoji-mart/react', () => ({
  default: ({ onEmojiSelect }: { onEmojiSelect?: (emoji: { native: string }) => void }) => (
    <div data-testid="emoji-grid" style={{ height: 435 }}>
      <button type="button" onClick={() => onEmojiSelect?.({ native: '🔥' })}>
        Pick fire
      </button>
    </div>
  )
}))
vi.mock('@emoji-mart/data', () => ({ default: {} }))
vi.mock('./HugeIconGrid', () => ({
  HugeIconGrid: ({ onSelect }: { onSelect: (iconName: string) => void }) => (
    <div data-testid="huge-icon-grid">
      <button type="button" onClick={() => onSelect('StarIcon')}>
        Pick StarIcon
      </button>
    </div>
  )
}))
vi.mock('@/lib/hugeicon-renderer', () => ({
  HugeIconByName: ({ name, className }: { name: string; className?: string }) => (
    <span data-testid="huge-icon" data-name={name} className={className} />
  )
}))

let i18n: I18nInstance

beforeAll(async () => {
  i18n = await createRendererI18n({ locale: 'en' })
})

const renderPicker = (props: Partial<React.ComponentProps<typeof EmojiPicker>> = {}) =>
  render(
    <I18nextProvider i18n={i18n}>
      <EmojiPicker
        isOpen
        onClose={vi.fn()}
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        hasEmoji={false}
        {...props}
      />
    </I18nextProvider>
  )

describe('EmojiPicker layout', () => {
  it('caps the embedded panel to the room the popover measured so the tabs stay visible', () => {
    renderPicker({ embedded: true })

    const panel = screen.getByRole('dialog')
    expect(panel.className).toContain('max-h-(--radix-popover-content-available-height)')
    expect(panel.className).toContain('flex-col')
    expect(panel.className).toContain('overflow-hidden')
  })

  it('keeps the tab bar from shrinking and lets the grid scroll instead', () => {
    renderPicker({ embedded: true })

    const tabBar = screen.getByRole('button', { name: 'Emoji' }).parentElement
    expect(tabBar?.className).toContain('shrink-0')

    const grid = screen.getByTestId('emoji-grid').parentElement
    expect(grid?.className).toContain('overflow-y-auto')
    expect(grid?.className).toContain('min-h-0')
  })

  it('keeps the remove row pinned outside the scroll area', () => {
    renderPicker({ embedded: true, hasEmoji: true })

    const removeRow = screen.getByRole('button', { name: /remove/i }).parentElement
    expect(removeRow?.className).toContain('shrink-0')
  })

  it('does not constrain the free-floating (non-embedded) panel', () => {
    renderPicker()

    const panel = screen.getByRole('dialog')
    expect(panel.className).not.toContain('max-h-')
    expect(panel.className).toContain('absolute')
  })
})

describe('EmojiPicker color step', () => {
  it('closes immediately after picking when allowColor is false (default)', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    renderPicker({ onSelect, onClose })

    fireEvent.click(screen.getByRole('button', { name: 'Pick fire' }))

    expect(onSelect).toHaveBeenCalledWith('🔥')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('icon-color-picker')).not.toBeInTheDocument()
  })

  it('applies emoji immediately and transitions to the color step when allowColor is true', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const onColorChange = vi.fn()
    renderPicker({ allowColor: true, onSelect, onClose, onColorChange })

    fireEvent.click(screen.getByRole('button', { name: 'Pick fire' }))

    expect(onSelect).toHaveBeenCalledWith('🔥')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('icon-color-picker')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Orange' }))

    expect(onColorChange).toHaveBeenCalledWith('orange')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('transitions to the color step after picking a library icon and supports going back', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const onColorChange = vi.fn()
    renderPicker({ allowColor: true, onSelect, onClose, onColorChange })

    fireEvent.click(screen.getByRole('button', { name: 'Icons' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pick StarIcon' }))

    expect(onSelect).toHaveBeenCalledWith('icon:StarIcon')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('icon-color-picker')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back to icons' }))
    expect(screen.queryByTestId('icon-color-picker')).not.toBeInTheDocument()
    expect(screen.getByTestId('huge-icon-grid')).toBeInTheDocument()
  })

  it('closes on Escape or Done during the color step while keeping the applied icon', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const onColorChange = vi.fn()
    renderPicker({ allowColor: true, onSelect, onClose, onColorChange })

    fireEvent.click(screen.getByRole('button', { name: 'Pick fire' }))
    expect(screen.getByTestId('icon-color-picker')).toBeInTheDocument()

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    expect(onSelect).toHaveBeenCalledWith('🔥')
    expect(onColorChange).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('renders a quick swatch button on re-open to jump straight to color selection', () => {
    const onColorChange = vi.fn()
    const onClose = vi.fn()
    renderPicker({
      allowColor: true,
      hasEmoji: true,
      currentIcon: 'icon:StarIcon',
      iconColor: 'sky',
      onColorChange,
      onClose
    })

    const swatchBtn = screen.getByTestId('emoji-picker-color-button')
    expect(swatchBtn).toHaveAccessibleName('Color')

    fireEvent.click(swatchBtn)
    expect(screen.getByTestId('icon-color-picker')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Sky' })).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(screen.getByRole('radio', { name: 'Default' }))
    expect(onColorChange).toHaveBeenCalledWith(null)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
