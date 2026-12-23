/**
 * Editor Error Boundary
 *
 * Error boundary specifically for the BlockNote editor.
 * Provides editor-specific error recovery options and prevents
 * editor crashes from taking down the entire application.
 *
 * @module components/note/editor-error-boundary
 */

import { Component, type ErrorInfo, type ReactNode } from 'react'
import { toErrorCode } from '@memry/contracts/telemetry-api'
import { useT } from '@memry/i18n/renderer'
import { useOptionalReportIncident } from '@/components/diagnostics/incident-report-provider'
import { Button } from '@/components/ui/button'
import { autoSendDiagnosticReport } from '@/lib/auto-diagnostics'
import { AlertTriangle, RefreshCw } from '@/lib/icons'
import { createLogger } from '@/lib/logger'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import type { DiagnosticTrigger } from '@/services/diagnostics-service'

const log = createLogger('Component:EditorErrorBoundary')

interface EditorErrorBoundaryProps {
  /** Children to render (the editor) */
  children: ReactNode
  /** Note ID for context */
  noteId?: string
  /** Callback when user triggers recovery */
  onRecover?: () => void
  /** Callback when error occurs (for logging) */
  onError?: (error: Error, errorInfo: ErrorInfo) => void
}

interface EditorErrorBoundaryImplProps extends EditorErrorBoundaryProps {
  onReport?: (error: Error) => void
  onAutoReport?: (error: Error) => Promise<boolean>
  labels: EditorErrorBoundaryLabels
}

interface EditorErrorBoundaryState {
  hasError: boolean
  error: Error | null
  reportMode: 'pending' | 'auto' | 'manual'
}

interface EditorErrorBoundaryLabels {
  title: string
  body: string
  technicalDetails: string
  reloadAria: string
  reload: string
  sendReport: string
}

/**
 * Error boundary for BlockNote editor.
 * Shows a friendly fallback UI when the editor crashes.
 */
class EditorErrorBoundaryImpl extends Component<
  EditorErrorBoundaryImplProps,
  EditorErrorBoundaryState
> {
  constructor(props: EditorErrorBoundaryImplProps) {
    super(props)
    this.state = { hasError: false, error: null, reportMode: 'pending' }
  }

  static getDerivedStateFromError(error: Error): Partial<EditorErrorBoundaryState> {
    return { hasError: true, error, reportMode: 'pending' }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    log.error('Editor crash', error, errorInfo)
    trackRendererError('editor_error_boundary', error, errorInfo.componentStack ?? undefined)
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

  handleReport = (): void => {
    if (this.state.error) this.props.onReport?.(this.state.error)
  }

  render(): ReactNode {
    if (this.state.hasError) {
      const labels = this.props.labels

      return (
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
            <h2 className="text-lg font-semibold text-foreground">{labels.title}</h2>
            <p className="text-sm text-muted-foreground">{labels.body}</p>
            {this.state.error && (
              <details className="w-full">
                <summary className="text-xs text-muted-foreground cursor-pointer hover:text-foreground">
                  {labels.technicalDetails}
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
                aria-label={labels.reloadAria}
              >
                <RefreshCw className="w-4 h-4 me-2" aria-hidden="true" />
                {labels.reload}
              </Button>
              {this.state.reportMode === 'manual' && this.props.onReport && (
                <Button onClick={this.handleReport} variant="outline" size="sm">
                  {labels.sendReport}
                </Button>
              )}
            </div>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

const toTrigger = (error: Error): DiagnosticTrigger => ({
  source: 'editor_error_boundary',
  errorCode: toErrorCode(error),
  stack: error.stack
})

async function autoSendReport(error: Error): Promise<boolean> {
  const outcome = await autoSendDiagnosticReport(toTrigger(error))
  return outcome === 'sent' || outcome === 'throttled'
}

export function EditorErrorBoundary(props: EditorErrorBoundaryProps): ReactNode {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')
  const open = useOptionalReportIncident()

  return (
    <EditorErrorBoundaryImpl
      {...props}
      onReport={open ? (error) => open(toTrigger(error)) : undefined}
      onAutoReport={autoSendReport}
      labels={{
        title: t('editor.errorBoundary.title'),
        body: t('editor.errorBoundary.body'),
        technicalDetails: t('editor.errorBoundary.technicalDetails'),
        reloadAria: t('editor.errorBoundary.reloadAria'),
        reload: t('editor.errorBoundary.reload'),
        sendReport: tCommon('phaseF.componentsTabsTabErrorBoundary.sendReport')
      }}
    />
  )
}

export default EditorErrorBoundary
