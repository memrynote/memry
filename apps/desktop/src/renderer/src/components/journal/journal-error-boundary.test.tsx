import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { openReport, useOptionalReportIncident, autoSendDiagnosticReport, trackRendererError } =
  vi.hoisted(() => ({
    openReport: vi.fn(),
    useOptionalReportIncident: vi.fn(),
    autoSendDiagnosticReport: vi.fn(),
    trackRendererError: vi.fn()
  }))

vi.mock('@/components/diagnostics/incident-report-provider', () => ({
  useOptionalReportIncident: () => useOptionalReportIncident()
}))
vi.mock('@/lib/auto-diagnostics', () => ({
  autoSendDiagnosticReport: (...args: unknown[]) => autoSendDiagnosticReport(...args)
}))
vi.mock('@/lib/telemetry-diagnostics', () => ({
  trackRendererError: (...args: unknown[]) => trackRendererError(...args)
}))
vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: (key: string) => key }) }))
vi.mock('react-i18next', () => ({
  Translation: ({ children }: { children: (t: (key: string) => string) => unknown }) =>
    children((key: string) => key)
}))

import { JournalErrorBoundary } from './journal-error-boundary'

const SEND_LABEL = 'phaseF.componentsTabsTabErrorBoundary.sendReport'

function Boom(): never {
  throw new RangeError('journal broke')
}

describe('JournalErrorBoundary diagnostic reporting', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    useOptionalReportIncident.mockReturnValue(openReport)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('tracks component stack and auto-sends without showing manual Send when enabled', async () => {
    autoSendDiagnosticReport.mockResolvedValue('sent')

    render(
      <JournalErrorBoundary>
        <Boom />
      </JournalErrorBoundary>
    )

    await waitFor(() =>
      expect(autoSendDiagnosticReport).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'journal_error_boundary', errorCode: 'RangeError' })
      )
    )
    expect(trackRendererError).toHaveBeenCalledWith(
      'journal_error_boundary',
      expect.any(RangeError),
      expect.any(String)
    )
    expect(screen.queryByText(SEND_LABEL)).toBeNull()
  })

  it('shows manual Send button when auto-send fails and IncidentReportProvider exists', async () => {
    autoSendDiagnosticReport.mockResolvedValue('failed')

    render(
      <JournalErrorBoundary>
        <Boom />
      </JournalErrorBoundary>
    )

    const button = await screen.findByText(SEND_LABEL)
    button.click()
    expect(openReport).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'journal_error_boundary', errorCode: 'RangeError' })
    )
  })

  it('renders cleanly without a Send button when mounted outside IncidentReportProvider', async () => {
    useOptionalReportIncident.mockReturnValue(null)
    autoSendDiagnosticReport.mockResolvedValue('disabled')

    render(
      <JournalErrorBoundary>
        <Boom />
      </JournalErrorBoundary>
    )

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText(SEND_LABEL)).toBeNull()
  })
})
