import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import type { CalendarEventRemindersRecord } from '@memry/contracts/calendar-api'
import { EventRemindersField, defaultRemindersFromSetting } from './event-reminders-field'

describe('EventRemindersField', () => {
  let i18n: I18nInstance

  beforeEach(async () => {
    i18n = await createRendererI18n({ locale: 'en' })
    if (!HTMLElement.prototype.hasPointerCapture) {
      HTMLElement.prototype.hasPointerCapture = vi.fn(() => false)
    }
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = vi.fn()
    }
    if (!HTMLElement.prototype.releasePointerCapture) {
      HTMLElement.prototype.releasePointerCapture = vi.fn()
    }
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn()
    }
  })

  it('builds default reminders from settings', () => {
    expect(defaultRemindersFromSetting(null)).toBeNull()
    expect(defaultRemindersFromSetting(undefined)).toBeNull()
    expect(defaultRemindersFromSetting(Number.NaN)).toBeNull()
    expect(defaultRemindersFromSetting(15)).toEqual({
      useDefault: false,
      overrides: [{ method: 'popup', minutes: 15 }]
    })
  })

  it('selects a preset from empty state and adds/removes reminders while preserving email overrides', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <EventRemindersField value={null} onChange={onChange} />
      </I18nextProvider>
    )

    await user.click(screen.getByTestId('event-reminder-select-0'))
    await user.click(await screen.findByRole('option', { name: '15 minutes before' }))
    expect(onChange).toHaveBeenLastCalledWith({
      useDefault: false,
      overrides: [{ method: 'popup', minutes: 15 }]
    })

    const withEmail: CalendarEventRemindersRecord = {
      useDefault: false,
      overrides: [
        { method: 'email', minutes: 60 },
        { method: 'popup', minutes: 15 }
      ]
    }
    rerender(
      <I18nextProvider i18n={i18n}>
        <EventRemindersField value={withEmail} onChange={onChange} />
      </I18nextProvider>
    )

    await user.click(screen.getByTestId('event-reminder-add'))
    expect(onChange).toHaveBeenLastCalledWith({
      useDefault: false,
      overrides: [
        { method: 'email', minutes: 60 },
        { method: 'popup', minutes: 15 },
        { method: 'popup', minutes: 30 }
      ]
    })

    await user.click(screen.getByTestId('event-reminder-remove-0'))
    expect(onChange).toHaveBeenLastCalledWith({
      useDefault: false,
      overrides: [{ method: 'email', minutes: 60 }]
    })
  })
})
