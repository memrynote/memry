/**
 * Confirmation dialogs for canonical highlight deletion impact (`E2`) and PDF
 * sync privacy boundaries (`H6` State 1: Keep local, `H6` State 3: Sync this source).
 */

import { useEffect, useState } from 'react'
import { AlertTriangle, Cloud, FileText, Lock, PenTool } from '@/lib/icons'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { formatBytes } from '@/lib/format'
import { useT } from '@memry/i18n/renderer'
import {
  pdfHighlightsService,
  type PdfHighlight,
  type PdfHighlightSourceInput,
  type PdfHighlightSyncScopeSummaryView,
  type PdfHighlightUsageView
} from '@/services/pdf-highlights-service'

// ---------------------------------------------------------------------------
// E2: Delete highlight impact dialog (lists referencing notes & canvases)
// ---------------------------------------------------------------------------

interface PdfHighlightDeleteDialogProps {
  target: {
    readonly highlight: PdfHighlight
    readonly usage: PdfHighlightUsageView
  } | null
  deleting?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function PdfHighlightDeleteDialog({
  target,
  deleting = false,
  onConfirm,
  onCancel
}: PdfHighlightDeleteDialogProps): React.JSX.Element {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')

  return (
    <AlertDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialogContent data-testid="pdf-highlight-delete-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('pdfAnnotations.deleteImpact.title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {target
              ? t('pdfAnnotations.deleteImpact.description', {
                  count: target.usage.totalCount
                })
              : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {target && (
          <div className="flex flex-col gap-3">
            {target.highlight.quote && (
              <blockquote className="line-clamp-3 border-s-2 border-border ps-3 text-xs italic text-muted-foreground">
                {target.highlight.quote}
              </blockquote>
            )}

            <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3">
              <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {t('pdfAnnotations.deleteImpact.referencesHeading', {
                  count: target.usage.totalCount
                })}
              </div>
              <ul
                data-testid="pdf-delete-impact-list"
                className="flex max-h-36 flex-col gap-1 overflow-y-auto"
              >
                {target.usage.notes.map((note) => (
                  <li
                    key={`note:${note.noteId}`}
                    className="flex items-center gap-2 text-xs text-foreground"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{note.title}</span>
                  </li>
                ))}
                {target.usage.canvases.map((canvas) => (
                  <li
                    key={`canvas:${canvas.canvasId}`}
                    className="flex items-center gap-2 text-xs text-foreground"
                  >
                    <PenTool className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">
                      {canvas.title || t('pdfAnnotations.usedIn.untitledCanvas')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <p className="text-xs text-muted-foreground">
              {t('pdfAnnotations.deleteImpact.undoHint')}
            </p>
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>{tCommon('button.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            data-testid="pdf-delete-impact-confirm"
            disabled={deleting}
            onClick={(event) => {
              event.preventDefault()
              onConfirm()
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {t('pdfAnnotations.popover.deleteHighlight')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// ---------------------------------------------------------------------------
// H6 State 1: Keep this PDF local?
// ---------------------------------------------------------------------------

interface PdfKeepLocalDialogProps {
  open: boolean
  sourceFilename: string
  submitting?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function PdfKeepLocalDialog({
  open,
  sourceFilename,
  submitting = false,
  onConfirm,
  onCancel
}: PdfKeepLocalDialogProps): React.JSX.Element {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
    >
      <AlertDialogContent data-testid="pdf-keep-local-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-muted-foreground" />
            <span>{t('pdfAnnotations.privacy.keepLocalTitle')}</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t('pdfAnnotations.privacy.keepLocalDescription', { source: sourceFilename })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 text-xs text-muted-foreground">
          <p>{t('pdfAnnotations.privacy.keepLocalCancelsPending')}</p>
          <div className="flex items-start gap-2 text-foreground">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <p data-testid="pdf-keep-local-synced-warning">
              {t('pdfAnnotations.privacy.keepLocalOtherDevicesWarning')}
            </p>
          </div>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting}>{tCommon('button.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            data-testid="pdf-keep-local-confirm"
            disabled={submitting}
            onClick={(event) => {
              event.preventDefault()
              onConfirm()
            }}
          >
            {t('pdfAnnotations.privacy.keepLocalConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// ---------------------------------------------------------------------------
// H6 State 3: Sync this source?
// ---------------------------------------------------------------------------

interface PdfEnableSyncDialogProps {
  open: boolean
  source: PdfHighlightSourceInput | null
  sourceFilename: string
  submitting?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function PdfEnableSyncDialog({
  open,
  source,
  sourceFilename,
  submitting = false,
  onConfirm,
  onCancel
}: PdfEnableSyncDialogProps): React.JSX.Element {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')
  const sourceKey = open && source ? JSON.stringify(source) : null
  const [fetched, setFetched] = useState<{
    readonly key: string | null
    readonly scope: PdfHighlightSyncScopeSummaryView | null
  }>({ key: null, scope: null })

  const loading = sourceKey !== null && fetched.key !== sourceKey
  const scope = sourceKey !== null && fetched.key === sourceKey ? fetched.scope : null

  useEffect(() => {
    if (!open || !source || !sourceKey) return undefined
    let cancelled = false
    void pdfHighlightsService
      .syncEnableScope(source)
      .then((summary) => {
        if (!cancelled) {
          setFetched({ key: sourceKey, scope: summary })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFetched({ key: sourceKey, scope: null })
        }
      })
    return () => {
      cancelled = true
    }
  }, [open, source, sourceKey])

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel()
      }}
    >
      <AlertDialogContent data-testid="pdf-enable-sync-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-muted-foreground" />
            <span>{t('pdfAnnotations.privacy.syncSourceTitle')}</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t('pdfAnnotations.privacy.syncSourceDescription', {
              source: scope?.sourceFilename || sourceFilename
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div
          data-testid="pdf-enable-sync-scope"
          className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3 text-xs"
        >
          {loading ? (
            <p className="text-muted-foreground">{t('pdfAnnotations.usedIn.loading')}</p>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">
                  {t('pdfAnnotations.privacy.scopePdfSize')}
                </span>
                <span data-testid="pdf-sync-scope-size" className="font-medium tabular-nums">
                  {formatBytes(scope?.pdfSizeBytes ?? 0)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">
                  {t('pdfAnnotations.privacy.scopeHighlights')}
                </span>
                <span data-testid="pdf-sync-scope-highlights" className="font-medium tabular-nums">
                  {scope?.highlightCount ?? 0}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">
                  {t('pdfAnnotations.privacy.scopeComments')}
                </span>
                <span data-testid="pdf-sync-scope-comments" className="font-medium tabular-nums">
                  {scope?.commentCount ?? 0}
                </span>
              </div>
            </>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting}>{tCommon('button.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            data-testid="pdf-enable-sync-confirm"
            disabled={submitting || loading}
            onClick={(event) => {
              event.preventDefault()
              onConfirm()
            }}
          >
            {t('pdfAnnotations.privacy.syncSourceConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
