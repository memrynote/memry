import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { setActiveLocale } from '@/lib/active-locale'
import { createDefaultTask } from '@/data/task-model'

import { TodayTaskRow } from './today-task-row'

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { clockFormat: '24h' } })
}))

describe('TodayTaskRow', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 1, 20, 9, 0))
  })

  afterEach(() => {
    vi.useRealTimers()
    setActiveLocale(FALLBACK_LOCALE)
  })

  it('shows the overdue due date in the app language', () => {
    setActiveLocale('tr')
    const task = createDefaultTask('inbox', 'todo', 'Pay rent', new Date(2026, 1, 12))

    render(<TodayTaskRow task={task} projects={[]} section="overdue" onToggleComplete={vi.fn()} />)

    expect(screen.getAllByText('12 Şub').length).toBeGreaterThan(0)
    expect(screen.queryByText('Feb 12')).not.toBeInTheDocument()
  })
})
