import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { EventRepeatField } from './event-repeat-field'

function renderField(props: Partial<React.ComponentProps<typeof EventRepeatField>> = {}) {
  const onChange = vi.fn()
  render(
    <EventRepeatField
      rrule={null}
      // Tuesday
      startAt="2026-05-12T09:00"
      isAllDay={false}
      onChange={onChange}
      {...props}
    />
  )
  return { onChange }
}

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
})
