/**
 * Recovery dialogs for missing PDFs (`H4` State 1: `Locate PDF...`) and
 * changed/ambiguous/unmatched passages (`E4`, `E5`, `H4` State 3).
 *
 * Never silently relocates an ambiguous passage to the wrong sentence: the user
 * confirms a ranked candidate, searches the PDF directly (`Find passage`), or
 * chooses `Keep unplaced`.
 */

import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type {
  PdfAnchorCandidate,
  PdfAnchorMatchResult
} from '@memry/contracts/pdf-highlight-anchor'
import { AlertTriangle, Check, FileSearch, FileText, Search } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { extractErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { notesService, type NoteListItem } from '@/services/notes-service'
import { pdfHighlightsService, type PdfHighlight } from '@/services/pdf-highlights-service'

// ---------------------------------------------------------------------------
// H4 State 1: Locate PDF dialog
// ---------------------------------------------------------------------------

interface PdfLocateDialogProps {
  highlight: PdfHighlight | null
  onLocated: (updated: PdfHighlight) => void
  onClose: () => void
}

export function PdfLocateDialog({
  highlight,
  onLocated,
  onClose
}: PdfLocateDialogProps): React.JSX.Element {
  return (
    <Dialog
      open={highlight !== null}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      {highlight && (
        <PdfLocateDialogBody
          key={highlight.id}
          highlight={highlight}
          onLocated={onLocated}
          onClose={onClose}
        />
      )}
    </Dialog>
  )
}

function PdfLocateDialogBody({
  highlight,
  onLocated,
  onClose
}: {
  highlight: PdfHighlight
  onLocated: (updated: PdfHighlight) => void
  onClose: () => void
}): React.JSX.Element {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')
  const [pdfs, setPdfs] = useState<NoteListItem[]>([])
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void notesService
      .list({ limit: 500, sortBy: 'modified' })
      .then((res) => {
        if (cancelled) return
        setPdfs(res.notes.filter((item) => item.fileType === 'pdf'))
        setLoading(false)
      })
      .catch(() => {
        if (!cancelled) {
          setPdfs([])
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return pdfs
    return pdfs.filter(
      (item) =>
        item.title.toLowerCase().includes(needle) || item.path.toLowerCase().includes(needle)
    )
  }, [pdfs, query])

  const active = filtered.find((p) => p.id === selectedId) ?? filtered[0] ?? null

  const handleConfirm = async () => {
    if (!highlight || !active || saving) return
    setSaving(true)
    try {
      const resolved = await pdfHighlightsService.resolveSource({
        kind: 'file_note',
        fileId: active.id
      })
      const updated = await pdfHighlightsService.relocate({
        id: highlight.id,
        sourceKind: resolved.sourceKind,
        sourceId: resolved.sourceId,
        clearOwnerNoteId: true,
        sourceHash: resolved.sourceHash ?? undefined,
        sourceFilename: resolved.sourceFilename,
        page: highlight.page,
        rects: [...highlight.rects],
        anchorState:
          resolved.sourceHash &&
          highlight.sourceHash &&
          resolved.sourceHash !== highlight.sourceHash
            ? 'ambiguous'
            : 'anchored'
      })
      onLocated(updated)
      toast.success(
        t('pdfAnnotations.recovery.pdfLocatedToast', { source: resolved.sourceFilename })
      )
      onClose()
    } catch (error) {
      toast.error(extractErrorMessage(error, t('pdfAnnotations.recovery.locateFailed')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <DialogContent data-testid="pdf-locate-dialog" className="max-w-md gap-4 p-6">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <FileSearch className="h-4 w-4 text-muted-foreground" />
          <span>{t('pdfAnnotations.broken.locatePdf')}</span>
        </DialogTitle>
        <DialogDescription>
          {highlight
            ? t('pdfAnnotations.recovery.locateDescription', {
                source: highlight.sourceFilename
              })
            : ''}
        </DialogDescription>
      </DialogHeader>

      <div className="relative flex items-center">
        <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-muted-foreground" />
        <input
          type="text"
          data-testid="pdf-locate-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('pdfAnnotations.recovery.searchPdfsPlaceholder')}
          className="h-8 w-full rounded-[7px] border border-input bg-background ps-8 pe-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground"
        />
      </div>

      <div
        data-testid="pdf-locate-list"
        className="flex max-h-52 flex-col gap-0.5 overflow-y-auto rounded-lg border border-border p-1"
      >
        {loading ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {t('pdfAnnotations.usedIn.loading')}
          </p>
        ) : filtered.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {t('pdfAnnotations.recovery.noPdfsFound')}
          </p>
        ) : (
          filtered.map((item) => {
            const isSelected = active?.id === item.id
            return (
              <button
                key={item.id}
                type="button"
                data-testid="pdf-locate-option"
                data-file-id={item.id}
                onClick={() => setSelectedId(item.id)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-xs transition-colors',
                  isSelected
                    ? 'bg-surface-active text-foreground'
                    : 'text-foreground hover:bg-surface-active/50'
                )}
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{item.title}</div>
                  <div className="truncate text-[11px] text-muted-foreground">{item.path}</div>
                </div>
              </button>
            )
          })
        )}
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {tCommon('button.cancel')}
        </Button>
        <Button
          type="button"
          size="sm"
          data-testid="pdf-locate-confirm"
          disabled={!active || saving}
          onClick={() => void handleConfirm()}
        >
          {t('pdfAnnotations.recovery.relinkAction')}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

// ---------------------------------------------------------------------------
// E4, E5, H4 State 3: Changed PDF / Ambiguous / Unmatched passage recovery
// ---------------------------------------------------------------------------

interface PdfAnchorRecoveryDialogProps {
  highlight: PdfHighlight | null
  matchResult: PdfAnchorMatchResult | null
  currentSourceHash?: string | null
  onRelocated: (updated: PdfHighlight) => void
  onFindPassage?: (query: string) => void
  onClose: () => void
}

export function PdfAnchorRecoveryDialog({
  highlight,
  matchResult,
  currentSourceHash = null,
  onRelocated,
  onFindPassage,
  onClose
}: PdfAnchorRecoveryDialogProps): React.JSX.Element {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')
  const [saving, setSaving] = useState(false)

  const candidates: readonly PdfAnchorCandidate[] = matchResult?.candidates ?? []
  const isAmbiguous = candidates.length > 0

  const handleConfirmCandidate = async (candidate: PdfAnchorCandidate) => {
    if (!highlight || saving) return
    setSaving(true)
    try {
      const updated = await pdfHighlightsService.relocate({
        id: highlight.id,
        sourceHash: currentSourceHash ?? undefined,
        page: candidate.page,
        rects: candidate.rects.length > 0 ? [...candidate.rects] : [...highlight.rects],
        anchorState: 'anchored'
      })
      onRelocated(updated)
      toast.success(t('pdfAnnotations.recovery.reanchoredToast', { page: candidate.page }))
      onClose()
    } catch (error) {
      toast.error(extractErrorMessage(error, t('pdfAnnotations.recovery.reanchorFailed')))
    } finally {
      setSaving(false)
    }
  }

  const handleKeepUnplaced = async () => {
    if (!highlight || saving) return
    setSaving(true)
    try {
      const updated = await pdfHighlightsService.relocate({
        id: highlight.id,
        sourceHash: currentSourceHash ?? undefined,
        page: highlight.page,
        rects: [],
        anchorState: 'unplaced'
      })
      onRelocated(updated)
      toast(t('pdfAnnotations.recovery.keptUnplacedToast'))
      onClose()
    } catch (error) {
      toast.error(extractErrorMessage(error, t('pdfAnnotations.recovery.reanchorFailed')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={highlight !== null}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent data-testid="pdf-anchor-recovery-dialog" className="max-w-lg gap-4 p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <span>
              {isAmbiguous
                ? t('pdfAnnotations.recovery.ambiguousTitle')
                : t('pdfAnnotations.recovery.unmatchedTitle')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {isAmbiguous
              ? t('pdfAnnotations.recovery.ambiguousDescription')
              : t('pdfAnnotations.recovery.unmatchedDescription')}
          </DialogDescription>
        </DialogHeader>

        {highlight?.quote && (
          <div className="rounded-lg border border-border bg-surface px-3.5 py-2.5">
            <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t('pdfAnnotations.recovery.originalQuoteLabel', { page: highlight.page })}
            </div>
            <blockquote className="border-s-2 border-foreground/40 ps-2.5 text-xs leading-relaxed text-foreground">
              {highlight.quote}
            </blockquote>
          </div>
        )}

        {isAmbiguous ? (
          <div className="flex flex-col gap-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t('pdfAnnotations.recovery.candidatesHeading', { count: candidates.length })}
            </div>
            <div
              data-testid="pdf-recovery-candidates"
              className="flex max-h-56 flex-col gap-1.5 overflow-y-auto"
            >
              {candidates.slice(0, 6).map((candidate) => (
                <div
                  key={`${candidate.page}-${candidate.charStart}-${candidate.charEnd}`}
                  data-testid="pdf-recovery-candidate"
                  data-page={candidate.page}
                  className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card p-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                      <span className="font-medium tabular-nums text-foreground">
                        {t('pdfAnnotations.sourceNote.pageHeading', { page: candidate.page })}
                      </span>
                      <span className="tabular-nums">{Math.round(candidate.score / 10)}%</span>
                    </div>
                    <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                      {candidate.excerpt}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="pdf-recovery-confirm-candidate"
                    disabled={saving}
                    onClick={() => void handleConfirmCandidate(candidate)}
                    className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                  >
                    <Check className="h-3 w-3" />
                    <span>{t('pdfAnnotations.recovery.confirmMatch')}</span>
                  </Button>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <div className="flex items-center gap-2">
            {highlight?.quote && onFindPassage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="pdf-recovery-find-passage-btn"
                onClick={() => {
                  const quote = highlight.quote ?? ''
                  onClose()
                  onFindPassage(quote.slice(0, 80))
                }}
              >
                <Search className="me-1.5 h-3.5 w-3.5" />
                {t('pdfAnnotations.recovery.findPassage')}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="pdf-recovery-keep-unplaced-btn"
              disabled={saving}
              onClick={() => void handleKeepUnplaced()}
            >
              {t('pdfAnnotations.recovery.keepUnplaced')}
            </Button>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {tCommon('button.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
