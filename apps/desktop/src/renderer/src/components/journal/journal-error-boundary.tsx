/**
 * Journal Error Boundary
 *
 * Error boundary specifically for the Journal page components.
 * Provides graceful error handling when journal components crash,
 * preserving content in memory and allowing recovery.
 *
 * @module components/journal/journal-error-boundary
 */

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Translation } from 'react-i18next'
import { toErrorCode } from '@memry/contracts/telemetry-api'
import { useT } from '@memry/i18n/renderer'
import { useOptionalReportIncident } from '@/components/diagnostics/incident-report-provider'
import { Button } from '@/components/ui/button'
import { autoSendDiagnosticReport } from '@/lib/auto-diagnostics'
import { AlertTriangle, Calendar, RefreshCw } from '@/lib/icons'
import { createLogger } from '@/lib/logger'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import type { DiagnosticTrigger } from '@/services/diagnostics-service'

const log = createLogger('Component:JournalErrorBoundary')

interface JournalErrorBoundaryProps {
  /** Children to render (the journal content) */
  children: ReactNode
  /** Current date for context */
  date?: string
  /** Callback when user triggers recovery */
  onRecover?: () => void
  /** Callback when error occurs (for logging) */
  onError?: (error: Error, errorInfo: ErrorInfo) => void
  /** Pending content that might not have been saved */
  pendingContent?: string
}

interface JournalErrorBoundaryImplProps extends JournalErrorBoundaryProps {
  onReport?: (error: Error) => void
  onAutoReport?: (error: Error) => Promise<boolean>
  sendReportLabel: string
}

interface JournalErrorBoundaryState {
  hasError: boolean
  error: Error | null
  reportMode: 'pending' | 'auto' | 'manual'
}

/**
 * Error boundary for Journal page components.
 * Shows a friendly fallback UI when journal components crash.
 */
class JournalErrorBoundaryImpl extends Component<
  JournalErrorBoundaryImplProps,
  JournalErrorBoundaryState
> {
  constructor(props: JournalErrorBoundaryImplProps) {
    super(props)
    this.state = { hasError: false, error: null, reportMode: 'pending' }
  }

  static getDerivedStateFromError(error: Error): Partial<JournalErrorBoundaryState> {
    return { hasError: true, error, reportMode: 'pending' }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    log.error('Journal crash', error, errorInfo)
    trackRendererError('journal_error_boundary', error, errorInfo.componentStack ?? undefined)
    this.props.onError?.(error, errorInfo)
    void this.runAutoReport(error)
  }

  private async runAutoReport(error: Error): Promise<void> {
    const autoReport = this.props.onAutoReport
    if (!autoReport) {
      this.setState({ reportMode: 'manual' })
      return
    }
    let handled = false
    try {
      handled = await autoReport(error)
    } catch {
      handled = false
    }
    if (this.state.error !== error) return
    this.setState({ reportMode: handled ? 'auto' : 'manual' })
  }

  handleRetry = (): void => {
    this.setState({ hasError: false, error: null, reportMode: 'pending' })
    this.props.onRecover?.()
  }

  handleCopyContent = (): void => {
    if (this.props.pendingContent) {
      void navigator.clipboard.writeText(this.props.pendingContent)
    }
  }

  handleReport = (): void => {
    if (this.state.error) this.props.onReport?.(this.state.error)
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <Translation ns="journal">
          {(t) => (
            <div
              className="h-full flex items-center justify-center p-8 bg-background"
              role="alert"
              aria-live="assertive"
            >
              <div className="flex flex-col items-center gap-4 text-center max-w-md">
                <div
                  className="flex items-center justify-center w-16 h-16 rounded-full bg-amber-100 dark:bg-amber-900/30"
                  aria-hidden="true"
                >
                  <AlertTriangle className="w-8 h-8 text-amber-600 dark:text-amber-400" />
                </div>
                <h2 className="text-lg font-semibold text-foreground">{t('error.title')}</h2>
                <p className="text-sm text-muted-foreground">
                  {this.props.date
                    ? t('error.description', { date: this.props.date })
                    : t('error.descriptionNoDate')}
                </p>

                {/* Pending content recovery */}
                {this.props.pendingContent && (
                  <div className="w-full p-3 bg-amber-50 dark:bg-amber-900/20 rounded-md border border-amber-200 dark:border-amber-800/50">
                    <p className="text-xs text-amber-700 dark:text-amber-400 mb-2">
                      {t('error.unsavedContent', { length: this.props.pendingContent.length })}
                    </p>
                    <Button
                      onClick={this.handleCopyContent}
                      variant="outline"
                      size="sm"
                      className="w-full text-xs"
                      aria-label={t('action.copyUnsavedContent')}
                    >
                      {t('action.copyUnsavedContent')}
                    </Button>
                  </div>
                )}

                {this.state.error && (
                  <details className="w-full">
                    <summary className="text-xs text-muted-foreground cursor-pointer hover:text-foreground">
                      {t('section.technicalDetails')}
                    </summary>
                    <code className="mt-2 block text-xs bg-muted p-2 rounded overflow-auto max-h-24 text-start">
                      {this.state.error.message}
                      {this.state.error.stack && (
                        <>
                          {'\n\n'}
                          {this.state.error.stack}
                        </>
                      )}
                    </code>
                  </details>
                )}
                <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
                  <Button
                    onClick={this.handleRetry}
                    variant="default"
                    size="sm"
                    aria-label={t('action.reloadJournal')}
                  >
                    <RefreshCw className="w-4 h-4 me-2" aria-hidden="true" />
                    {t('action.reloadJournal')}
                  </Button>
                  <Button
                    onClick={() => window.location.reload()}
                    variant="outline"
                    size="sm"
                    aria-label={t('action.goToToday')}
                  >
                    <Calendar className="w-4 h-4 me-2" aria-hidden="true" />
                    {t('action.goToToday')}
                  </Button>
                  {this.state.reportMode === 'manual' && this.props.onReport && (
                    <Button onClick={this.handleReport} variant="outline" size="sm">
                      {this.props.sendReportLabel}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
        </Translation>
      )
    }

    return this.props.children
  }
}

const toTrigger = (error: Error): DiagnosticTrigger => ({
  source: 'journal_error_boundary',
  errorCode: toErrorCode(error),
  stack: error.stack
})

async function autoSendReport(error: Error): Promise<boolean> {
  const outcome = await autoSendDiagnosticReport(toTrigger(error))
  return outcome === 'sent' || outcome === 'throttled'
}

export function JournalErrorBoundary(props: JournalErrorBoundaryProps): ReactNode {
  const { t: tCommon } = useT('common')
  const open = useOptionalReportIncident()

  return (
    <JournalErrorBoundaryImpl
      {...props}
      onReport={open ? (error) => open(toTrigger(error)) : undefined}
      onAutoReport={autoSendReport}
      sendReportLabel={tCommon('phaseF.componentsTabsTabErrorBoundary.sendReport')}
    />
  )
}

export default JournalErrorBoundary
