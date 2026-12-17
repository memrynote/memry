import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { EventRemindersField } from './event-reminders-field'

describe('EventRemindersField', () => {
  it('adds a preset popup reminder from empty state', () => {
    const onChange = vi.fn()
    render(<EventRemindersField value={null} onChange={onChange} />)

    fireEvent.click(screen.getByTestId('event-reminders-add'))
    fireEvent.click(screen.getByTestId('event-reminder-option-15'))

    expect(onChange).toHaveBeenCalledWith({
      useDefault: false,
      overrides: [{ method: 'popup', minutes: 15 }]
    })
  })

  it('prevents duplicate presets and removes reminders back to null', () => {
    const onChange = vi.fn()
    render(
      <EventRemindersField
        value={{ useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }}
        onChange={onChange}
      />
    )

    expect(screen.getByTestId('event-reminder-pill-15')).toBeInTheDocument()

    // Open picker — 15 min should not be listed again
    fireEvent.click(screen.getByTestId('event-reminders-add'))
    expect(screen.queryByTestId('event-reminder-option-15')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('event-reminder-option-30'))

    expect(onChange).toHaveBeenCalledWith({
      useDefault: false,
      overrides: [
        { method: 'popup', minutes: 15 },
        { method: 'popup', minutes: 30 }
      ]
    })

    // Remove the single 15-min pill -> becomes null
    onChange.mockClear()
    const removeButton = screen.getByTestId('event-reminder-pill-15').querySelector('button')!
    fireEvent.click(removeButton)
    expect(onChange).toHaveBeenCalledWith(null)
  })

  it('hides the add button once 5 reminders are configured', () => {
    render(
      <EventRemindersField
        value={{
          useDefault: false,
          overrides: [
            { method: 'popup', minutes: 0 },
            { method: 'popup', minutes: 5 },
            { method: 'popup', minutes: 10 },
            { method: 'popup', minutes: 15 },
            { method: 'popup', minutes: 30 }
          ]
        }}
        onChange={vi.fn()}
      />
    )

    expect(screen.queryByTestId('event-reminders-add')).not.toBeInTheDocument()
  })
})
