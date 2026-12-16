import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { EventRepeatField } from './event-repeat-field'

const getEventRepeatSupport = vi.hoisted(() => vi.fn())

vi.mock('@/services/calendar-service', () => ({
  calendarService: { getEventRepeatSupport }
}))

function renderField(props: Partial<React.ComponentProps<typeof EventRepeatField>> = {}) {
  const onChange = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EventRepeatField
        eventId={null}
        rrule={null}
        // Tuesday
        startAt="2026-05-12T09:00"
        isAllDay={false}
        targetCalendarId={null}
        onChange={onChange}
        {...props}
      />
    </QueryClientProvider>
  )
  return { onChange }
}

beforeEach(() => {
  getEventRepeatSupport.mockResolvedValue({ blockedByProvider: null })
})

describe('EventRepeatField', () => {
  it('turns a picked repeat into the rule the event stores', async () => {
    const { onChange } = renderField()

    await userEvent.click(screen.getByRole('button', { name: /repeat/i }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /every weekday/i }))

    expect(onChange).toHaveBeenCalledWith('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')
  })

  it('names a rule the pickers cannot show, and leaves it as it is', async () => {
    const { onChange } = renderField({ rrule: 'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2' })

    expect(screen.getByRole('button', { name: /repeat/i })).toHaveTextContent('Repeats every month')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('stops a new repeat on a calendar a connected provider would get, and says why', async () => {
    getEventRepeatSupport.mockResolvedValue({ blockedByProvider: 'google' })
    renderField({ targetCalendarId: 'primary' })

    expect(await screen.findByTestId('event-repeat-blocked')).toHaveTextContent('Google Calendar')
    expect(screen.getByRole('button', { name: /repeat/i })).toBeDisabled()
    expect(getEventRepeatSupport).toHaveBeenCalledWith({ targetCalendarId: 'primary' })
  })
})
