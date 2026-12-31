import { createServer } from 'node:http'
import type { CalendarChangedEvent, IcsMutationView } from '../../../src/generated/bindings'
import { ensureDayPanelOpen, navigateTo, waitForAppReady } from '../../harness/app-helpers'
import { vaultOpen } from '../../harness/notes'
import { expect, test } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface CalendarListener {
  __calendarChanges: CalendarChangedEvent[]
  __TAURI__: {
    event: {
      listen(
        name: string,
        callback: (event: { payload: CalendarChangedEvent }) => void
      ): Promise<unknown>
    }
  }
}

test('an ICS subscription updates the open calendar and journal day panel once per change', async ({
  page
}) => {
  await vaultOpen(page)
  await waitForAppReady(page)
  await invoke(page, 'settings_set_calendar_provider', {
    provider: 'ics',
    updates: { agentReadEventsConsent: false }
  })
  await navigateTo(page, 'calendar')
  const calendar = page.getByTestId('calendar-page')
  await expect(calendar).toBeVisible()
  await calendar.getByRole('button', { name: 'Day', exact: true }).click()
  await expect(page.getByTestId('calendar-view')).toHaveAttribute('data-view', 'day')
  await ensureDayPanelOpen(page)
  const agenda = page.getByTestId('day-timeline')
  await expect(agenda).toBeVisible()

  const [start, end] = await page.evaluate(() => {
    const now = new Date()
    return [12, 13].map((hour) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour)
        .toISOString()
        .replace(/[-:]|\.\d{3}/g, '')
    )
  })
  let summary = 'ICS fixture meeting'
  const server = createServer((_request, response) => {
    response
      .writeHead(200, { 'Content-Type': 'text/calendar' })
      .end(
        [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//MemryNote//ICS fixture//EN',
          'BEGIN:VEVENT',
          'UID:fixture-meeting',
          `DTSTAMP:${start}`,
          `DTSTART:${start}`,
          `DTEND:${end}`,
          `SUMMARY:${summary}`,
          'END:VEVENT',
          'END:VCALENDAR',
          ''
        ].join('\r\n')
      )
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('ICS fixture did not bind TCP')
    const url = `http://127.0.0.1:${address.port}/calendar.ics`
    await page.evaluate(async () => {
      const view = window as unknown as CalendarListener
      view.__calendarChanges = []
      await view.__TAURI__.event.listen('calendar-changed-event', ({ payload }) => {
        view.__calendarChanges.push(payload)
      })
    })
    const changes = () =>
      page.evaluate(() => (window as unknown as CalendarListener).__calendarChanges)
    const calendarEntry = (title: string) =>
      calendar.getByRole('button', { name: new RegExp(title) })
    const agendaEntry = (title: string) => agenda.getByText(title, { exact: true })
    const expectInBoth = async (title: string) => {
      await expect(calendarEntry(title)).toHaveCount(1)
      await expect(agendaEntry(title)).toHaveCount(1)
    }
    const expectAbsent = async (title: string) => {
      await expect(calendarEntry(title)).toHaveCount(0)
      await expect(agendaEntry(title)).toHaveCount(0)
    }

    await expectAbsent(summary)
    const added = await invoke<IcsMutationView>(page, 'calendar_subscribe_ics', {
      input: { url, title: 'Fixture subscription' }
    })
    expect(added.success).toBe(true)
    const sourceId = added.sourceId
    if (!sourceId) throw new Error('ICS subscribe did not return a source')
    const change = { entityType: 'calendar_source', id: sourceId }
    await expect.poll(changes).toEqual([change])
    await expectInBoth(summary)

    const previous = summary
    summary = 'Updated fixture meeting'
    const mutate = (command: string) =>
      invoke<IcsMutationView>(page, command, { input: { sourceId } })
    expect((await mutate('calendar_refresh_ics')).success).toBe(true)
    await expectInBoth(summary)
    await expectAbsent(previous)
    expect(await changes()).toEqual([change, change])

    await calendar.getByRole('button', { name: 'Filter calendars' }).click()
    await page.getByText('Sources', { exact: true }).click()
    const source = page.getByTestId(`calendar-filter-source-${sourceId}`)
    await expect(source).toContainText('Fixture subscription')
    const rename = await invoke<IcsMutationView>(page, 'calendar_update_ics', {
      input: { sourceId, title: 'Renamed fixture subscription' }
    })
    expect(rename.success).toBe(true)
    await expect(source).toContainText('Renamed fixture subscription')
    expect(await changes()).toEqual([change, change, change])

    expect((await mutate('calendar_unsubscribe_ics')).success).toBe(true)
    await expectAbsent(summary)
    await expect(source).toHaveCount(0)
    expect(await changes()).toEqual([change, change, change, change])
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
})
