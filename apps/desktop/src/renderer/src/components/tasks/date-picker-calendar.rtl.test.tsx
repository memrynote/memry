/**
 * In RTL the month header is laid out right to left: "previous month" sits on
 * the right and "next month" on the left, so each chevron must mirror to keep
 * pointing away from the month label.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

import { DatePickerCalendar } from './date-picker-calendar'

function chevronOf(label: string): SVGElement {
  const icon = screen.getByLabelText(label).querySelector('svg')
  if (!icon) throw new Error(`no icon in "${label}" button`)
  return icon
}

describe('DatePickerCalendar in RTL', () => {
  it('mirrors the previous and next month chevrons', () => {
    render(
      <div dir="rtl">
        <DatePickerCalendar selected={new Date(2026, 2, 15)} onSelect={vi.fn()} />
      </div>
    )

    expect(chevronOf('Previous month')).toHaveClass('rtl:rotate-180')
    expect(chevronOf('Next month')).toHaveClass('rtl:rotate-180')
  })
})
