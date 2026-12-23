import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { EventRepeatField } from './event-repeat-field'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } })
}))

vi.mock('react-i18next', () => ({
  getI18n: () => ({ getFixedT: () => (key: string) => key })
}))

const renderField = (value: string | null) =>
  render(
    <EventRepeatField
      value={value}
      onChange={vi.fn()}
      startDate={new Date(2026, 4, 12)}
      isAllDay={false}
    />
  )

describe('EventRepeatField', () => {
  it('shows a rule the picker cannot say as a summary', () => {
    renderField('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1')
    expect(screen.getByTestId('event-repeat-summary')).toHaveTextContent(
      'subscribedEvent.recurrence.monthly'
    )
  })

  it('shows a rule the picker says as the picker, with no summary', () => {
    renderField('FREQ=WEEKLY;BYDAY=TU')
    expect(screen.queryByTestId('event-repeat-summary')).not.toBeInTheDocument()
    expect(screen.getByRole('button')).toBeEnabled()
  })
})
