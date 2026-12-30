import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackTelemetry } from '@/lib/telemetry'
import { GithubStarCard } from './github-star-card'
import { STAR_PROMPT_KEY } from './star-prompt'
import { IMPORT_SUCCESS } from './star-campaign'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key.split('.').at(-1) ?? key })
}))
vi.mock('@/lib/telemetry', () => ({ trackTelemetry: vi.fn() }))
vi.mock('@/services/notes-service', () => ({ onNoteCreated: () => () => {} }))
vi.mock('@/services/sync-service', () => ({ onSyncedRecords: () => () => {} }))

function imported() {
  act(() => {
    window.dispatchEvent(new Event(IMPORT_SUCCESS))
  })
}
function advance(days: number) {
  vi.setSystemTime(Date.now() + days * 86400000)
  fireEvent.focus(window)
}
describe('GithubStarCard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    vi.clearAllMocks()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits beyond onboarding, then separates an outbound visit from self-report', () => {
    localStorage.setItem(STAR_PROMPT_KEY, 'pending')
    render(<GithubStarCard />)
    expect(screen.queryByRole('link')).toBeNull()
    imported()
    const link = screen.getByRole('link')
    expect(link).toHaveAttribute('href', 'https://github.com/memrynote/memry')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    fireEvent.click(link)
    expect(trackTelemetry).toHaveBeenCalledExactlyOnceWith('github_star', {
      surface: 'app',
      action: 'clicked',
      source: 'desktop_import'
    })
    fireEvent.click(screen.getByText('already'))
    expect(trackTelemetry).toHaveBeenLastCalledWith(
      'github_star',
      expect.objectContaining({ action: 'reported' })
    )
    advance(90)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('counts distinct days, snoozes for 7 then 30 days and stops offering later', () => {
    render(<GithubStarCard />)
    advance(0)
    advance(1)
    expect(screen.queryByRole('link')).toBeNull()
    advance(1)
    fireEvent.click(screen.getByText('later'))
    advance(6)
    imported()
    expect(screen.queryByRole('link')).toBeNull()
    advance(1)
    fireEvent.click(screen.getByText('later'))
    advance(29)
    expect(screen.queryByRole('link')).toBeNull()
    advance(1)
    expect(screen.getByRole('link')).toBeVisible()
    expect(screen.queryByText('later')).toBeNull()
    fireEvent.click(screen.getByText('never'))
    imported()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('respects a previous version dismissal', () => {
    localStorage.setItem(STAR_PROMPT_KEY, 'done')
    render(<GithubStarCard />)
    imported()
    advance(90)
    expect(screen.queryByRole('link')).toBeNull()
  })
})
