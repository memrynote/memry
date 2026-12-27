import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { IconPickerButton } from './icon-picker-button'

// Mock the lazy EmojiPicker with a minimal stub exposing Select/Remove/Close.
vi.mock('@/components/note/note-title/EmojiPicker', () => ({
  EmojiPicker: ({ onSelect, onRemove, onClose, isOpen }: any) =>
    isOpen ? (
      <div data-testid="emoji-picker">
        <button onClick={() => onSelect('🎯')}>Select 🎯</button>
        <button onClick={onRemove}>Remove</button>
        <button onClick={onClose}>Close</button>
      </div>
    ) : null
}))

// The real Radix Popover does not open on click in jsdom. Stub the wrapper so the
// trigger click flips `onOpenChange(true)` and the content renders only when open.
const popoverMountSpy = vi.fn()
vi.mock('@/components/ui/popover', async () => {
  const React = await import('react')
  return {
    Popover: ({ open, onOpenChange, children }: any) => {
      popoverMountSpy(open)
      return React.createElement(
        React.Fragment,
        null,
        React.Children.map(children, (child: any) =>
          React.isValidElement<{ open?: boolean; onOpenChange?: (open: boolean) => void }>(child)
            ? React.cloneElement(child, { open, onOpenChange })
            : child
        )
      )
    },
    PopoverTrigger: ({ children, onOpenChange }: any) =>
      React.cloneElement(children, {
        onClick: (e: any) => {
          children.props.onClick?.(e)
          onOpenChange?.(true)
        }
      }),
    PopoverContent: ({ children, open, collisionPadding, side, sticky }: any) =>
      open
        ? React.createElement(
            'div',
            {
              'data-testid': 'popover-content',
              'data-collision-padding': String(collisionPadding),
              'data-side': side,
              'data-sticky': sticky
            },
            children
          )
        : null
  }
})

describe('IconPickerButton', () => {
  it('renders the trigger button with the given ariaLabel and glyph', () => {
    render(
      <IconPickerButton hasIcon={false} onIconChange={vi.fn()} ariaLabel="Set icon">
        <span>📝</span>
      </IconPickerButton>
    )

    const btn = screen.getByRole('button', { name: 'Set icon' })
    expect(btn).toBeDefined()
    expect(screen.getByText('📝')).toBeDefined()
  })

  it('renders the leading element before the trigger', () => {
    render(
      <IconPickerButton
        hasIcon={false}
        onIconChange={vi.fn()}
        ariaLabel="Set icon"
        leading={<span data-testid="chevron" />}
      >
        <span>📝</span>
      </IconPickerButton>
    )

    expect(screen.getByTestId('chevron')).toBeDefined()
  })

  it('opens the picker on trigger click when uncontrolled', async () => {
    render(
      <IconPickerButton hasIcon={false} onIconChange={vi.fn()} ariaLabel="Set icon">
        <span>📝</span>
      </IconPickerButton>
    )

    expect(screen.queryByTestId('emoji-picker')).toBeFalsy()
    fireEvent.click(screen.getByRole('button', { name: 'Set icon' }))
    expect(await screen.findByTestId('emoji-picker')).toBeDefined()
  })

  it('calls onIconChange with the picked value', async () => {
    const onIconChange = vi.fn()
    render(
      <IconPickerButton hasIcon={false} onIconChange={onIconChange} ariaLabel="Set icon">
        <span>📝</span>
      </IconPickerButton>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Set icon' }))
    // EmojiPicker is React.lazy — await it before interacting to avoid order-dependence.
    fireEvent.click(await screen.findByText('Select 🎯'))

    expect(onIconChange).toHaveBeenCalledWith('🎯')
  })

  it('calls onIconChange with null when removed', async () => {
    const onIconChange = vi.fn()
    render(
      <IconPickerButton hasIcon onIconChange={onIconChange} ariaLabel="Set icon">
        <span>⭐</span>
      </IconPickerButton>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Set icon' }))
    fireEvent.click(await screen.findByText('Remove'))

    expect(onIconChange).toHaveBeenCalledWith(null)
  })

  it('honours the controlled pickerOpen prop', async () => {
    const { rerender } = render(
      <IconPickerButton
        hasIcon={false}
        onIconChange={vi.fn()}
        ariaLabel="Set icon"
        pickerOpen={false}
        onPickerOpenChange={vi.fn()}
      >
        <span>📝</span>
      </IconPickerButton>
    )
    expect(screen.queryByTestId('emoji-picker')).toBeFalsy()

    rerender(
      <IconPickerButton
        hasIcon={false}
        onIconChange={vi.fn()}
        ariaLabel="Set icon"
        pickerOpen
        onPickerOpenChange={vi.fn()}
      >
        <span>📝</span>
      </IconPickerButton>
    )
    expect(await screen.findByTestId('emoji-picker')).toBeDefined()
  })

  it('closes the picker when the picker requests close (uncontrolled)', async () => {
    render(
      <IconPickerButton hasIcon={false} onIconChange={vi.fn()} ariaLabel="Set icon">
        <span>📝</span>
      </IconPickerButton>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Set icon' }))
    fireEvent.click(await screen.findByText('Close'))

    expect(screen.queryByTestId('emoji-picker')).toBeFalsy()
  })

  it('notifies onPickerOpenChange(false) when the picker requests close (controlled)', async () => {
    const onPickerOpenChange = vi.fn()
    render(
      <IconPickerButton
        hasIcon={false}
        onIconChange={vi.fn()}
        ariaLabel="Set icon"
        pickerOpen
        onPickerOpenChange={onPickerOpenChange}
      >
        <span>📝</span>
      </IconPickerButton>
    )

    fireEvent.click(await screen.findByText('Close'))

    expect(onPickerOpenChange).toHaveBeenCalledWith(false)
  })

  it('fires onPickerOpenChange(true) when the trigger is clicked (controlled)', () => {
    const onPickerOpenChange = vi.fn()
    render(
      <IconPickerButton
        hasIcon={false}
        onIconChange={vi.fn()}
        ariaLabel="Set icon"
        pickerOpen={false}
        onPickerOpenChange={onPickerOpenChange}
      >
        <span>📝</span>
      </IconPickerButton>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Set icon' }))
    expect(onPickerOpenChange).toHaveBeenCalledWith(true)
  })

  // Radix runs `shift` before `flip`, so a bottom-placed panel taller than the room
  // under the trigger is flipped up afterwards with no second clamp and loses its tab
  // bar off the top edge (#1984). Side placement puts `shift` on the overflowing axis.
  it('opens to the side, off the viewport edges, so it cannot be clipped', () => {
    render(
      <IconPickerButton hasIcon={false} onIconChange={vi.fn()} ariaLabel="Set icon">
        <span>📝</span>
      </IconPickerButton>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Set icon' }))

    const content = screen.getByTestId('popover-content')
    expect(content.getAttribute('data-collision-padding')).toBe('8')
    expect(content.getAttribute('data-side')).toBe('right')
  })

  // Radix's default shift limiter keeps the panel glued to its row, which on a
  // short window left the bottom of the panel below the window edge instead of
  // clamping it — intermittently, depending on how tall the lazy panel was when
  // Radix first placed it (#1986).
  it('drops the shift limiter so the panel is always clamped into view', () => {
    render(
      <IconPickerButton hasIcon={false} onIconChange={vi.fn()} ariaLabel="Set icon">
        <span>📝</span>
      </IconPickerButton>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Set icon' }))

    expect(screen.getByTestId('popover-content').getAttribute('data-sticky')).toBe('always')
  })

  it('keeps the popover open after selecting an icon when allowColor is true', async () => {
    const onIconChange = vi.fn()
    render(
      <IconPickerButton
        hasIcon={false}
        onIconChange={onIconChange}
        allowColor
        onColorChange={vi.fn()}
        ariaLabel="Set icon"
      >
        <span>📝</span>
      </IconPickerButton>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Set icon' }))
    fireEvent.click(await screen.findByText('Select 🎯'))

    expect(onIconChange).toHaveBeenCalledWith('🎯')
    expect(screen.getByTestId('emoji-picker')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Close'))
    expect(screen.queryByTestId('emoji-picker')).toBeFalsy()
  })

  it('defers mounting Popover while closed and exposes dialog ARIA attributes', async () => {
    popoverMountSpy.mockClear()
    render(
      <IconPickerButton hasIcon={false} onIconChange={vi.fn()} ariaLabel="Set icon">
        <span>📝</span>
      </IconPickerButton>
    )

    const trigger = screen.getByRole('button', { name: 'Set icon' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(popoverMountSpy).not.toHaveBeenCalled()

    fireEvent.click(trigger)
    expect(await screen.findByTestId('emoji-picker')).toBeInTheDocument()
    expect(popoverMountSpy).toHaveBeenCalledWith(true)

    fireEvent.click(screen.getByText('Close'))
    expect(screen.queryByTestId('emoji-picker')).toBeNull()
    expect(screen.getByRole('button', { name: 'Set icon' })).toHaveFocus()
  })
})
