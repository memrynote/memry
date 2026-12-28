import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { renderWithProviders, userEvent } from '@tests/utils/render'
import { CalendarInvitation } from './calendar-invitation'

const { listProviders, listSources } = vi.hoisted(() => ({
  listProviders: vi.fn(async () => ({
    providers: ['google', 'ics', 'caldav', 'apple-eventkit'].map((id) => ({ id }))
  })),
  listSources: vi.fn<() => Promise<{ sources: { kind: string }[] }>>(async () => ({ sources: [] }))
}))

vi.mock('@/services/calendar-service', () => ({
  calendarService: {
    listProviders,
    listSources
  },
  onCalendarChanged: () => () => {}
}))

afterEach(() => {
  localStorage.clear()
})

describe('Calendar invitation', () => {
  it.each(['Not now', 'Dismiss'])('%s hides both invitations across remounts', async (action) => {
    const user = userEvent.setup()
    const both = (
      <>
        <CalendarInvitation />
        <CalendarInvitation compact />
      </>
    )
    const { unmount, queryClient } = renderWithProviders(both)
    await waitFor(() => expect(screen.getAllByText('Apple Calendar')).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: action }))
    expect(screen.queryByText('Apple Calendar')).not.toBeInTheDocument()
    unmount()
    renderWithProviders(both, { queryClient })
    expect(screen.queryByText('Apple Calendar')).not.toBeInTheDocument()
    localStorage.clear()
    window.dispatchEvent(new Event('storage'))
    await waitFor(() => expect(screen.getAllByText('Apple Calendar')).toHaveLength(2))
  })

  it.each(['account', 'calendar'])('hides both prompts when a %s arrives', async (kind) => {
    const { queryClient } = renderWithProviders(
      <>
        <CalendarInvitation />
        <CalendarInvitation compact />
      </>
    )
    await waitFor(() => expect(screen.getAllByText('Apple Calendar')).toHaveLength(2))
    listSources.mockResolvedValueOnce({ sources: [{ kind }] })
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByText('Apple Calendar')).not.toBeInTheDocument())
  })

  it('offers only available providers and opens the CalDAV form without leaving the panel', async () => {
    listProviders.mockResolvedValueOnce({
      providers: [{ id: 'caldav' }, { id: 'ics' }, { id: 'google' }]
    })
    const user = userEvent.setup()
    renderWithProviders(<CalendarInvitation compact />)
    const button = await screen.findByRole('button', { name: 'CalDAV' })
    expect(screen.queryByText('Apple Calendar')).not.toBeInTheDocument()
    expect(screen.getByText('Google Calendar')).toBeInTheDocument()
    expect(screen.getByText('Calendar link (ICS)')).toBeInTheDocument()
    await user.click(button)
    expect(await screen.findByTestId('caldav-connect-form')).toBeVisible()
  })

  it('keeps provider button names distinct from an exact Calendar navigation button', async () => {
    renderWithProviders(
      <>
        <button type="button" aria-label="Calendar">
          Calendar
        </button>
        <CalendarInvitation compact />
      </>
    )
    await screen.findByRole('button', { name: 'Apple Calendar' })
    expect(screen.getAllByRole('button', { name: /Calendar/ })).toHaveLength(4)
    expect(screen.getAllByRole('button', { name: 'Calendar' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Google Calendar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Calendar link (ICS)' })).toBeInTheDocument()
  })
})
