import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createRendererI18n } from '@memry/i18n/renderer'
import type { CalendarProjectionItem } from '@/services/calendar-service'
import { TimelineTaskBlock } from './timeline-blocks'
import { TIMELINE_HOUR_HEIGHT, type PlacedTimelineItem } from './timeline-layout'

let i18nInstance: I18nInstance

beforeAll(async () => {
  i18nInstance = await createRendererI18n({ locale: 'en' })
})

const placed: PlacedTimelineItem = {
  id: 'task:t1',
  sourceId: 't1',
  kind: 'task',
  title: 'Task t1',
  startMin: 9 * 60,
  endMin: 9 * 60 + 30,
  item: {} as CalendarProjectionItem,
  column: 0,
  columns: 1
}

function renderBlock(onResize: (taskId: string, minutes: number) => void): () => void {
  const { unmount } = render(
    <I18nextProvider i18n={i18nInstance}>
      <TimelineTaskBlock
        placed={placed}
        hourHeight={TIMELINE_HOUR_HEIGHT}
        formatTime={(minutes) => String(minutes)}
        onComplete={() => {}}
        onOpen={() => {}}
        onResize={onResize}
      />
    </I18nextProvider>
  )
  return unmount
}

describe('TimelineTaskBlock resize', () => {
  it('drops a resize the OS cancels, so a later pointerup commits nothing', () => {
    const onResize = vi.fn()
    renderBlock(onResize)

    fireEvent.pointerDown(screen.getByTestId('timeline-task-resize'), { button: 0, clientY: 100 })
    fireEvent.pointerMove(window, { clientY: 100 + TIMELINE_HOUR_HEIGHT })
    expect(screen.getByTestId('timeline-task')).toHaveAttribute('data-end', '11:00')
    fireEvent.pointerCancel(window, { clientY: 100 + TIMELINE_HOUR_HEIGHT })

    expect(screen.getByTestId('timeline-task')).toHaveAttribute('data-end', '09:30')
    fireEvent.pointerMove(window, { clientY: 100 + TIMELINE_HOUR_HEIGHT * 2 })
    fireEvent.pointerUp(window, { clientY: 100 + TIMELINE_HOUR_HEIGHT * 2 })
    expect(onResize).not.toHaveBeenCalled()
  })

  it('drops a resize whose block unmounts mid-drag', () => {
    const onResize = vi.fn()
    const unmount = renderBlock(onResize)

    fireEvent.pointerDown(screen.getByTestId('timeline-task-resize'), { button: 0, clientY: 100 })
    fireEvent.pointerMove(window, { clientY: 100 + TIMELINE_HOUR_HEIGHT })
    unmount()

    fireEvent.pointerUp(window, { clientY: 100 + TIMELINE_HOUR_HEIGHT * 2 })
    expect(onResize).not.toHaveBeenCalled()
  })
})
