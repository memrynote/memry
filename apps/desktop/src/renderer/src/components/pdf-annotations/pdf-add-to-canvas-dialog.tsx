/**
 * Add-to-canvas target picker for PDF highlights (Paper D4, H6, #1726, #8043).
 *
 * Lets the user pick an existing canvas or create a new one, placing a linked
 * `pdf_highlight` card (never a copied snapshot). Enforces excluded-source
 * redaction and local-only confirmation before linking into a synced canvas.
 */

import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Lock, PenTool, Plus, Search } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTabsOptional } from '@/contexts/tabs'
import { extractErrorMessage } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { addItemsToCanvas } from '@/pages/canvas/canvas-write'
import { canvasService, type CanvasSummary } from '@/services/canvas-service'
import type { PdfHighlight, PdfHighlightSourcePrivacyView } from '@/services/pdf-highlights-service'
import { PDF_HIGHLIGHT_PALETTE } from './palette'
import { savePendingCanvasHighlightReveal } from './pdf-highlight-navigation'

interface PdfAddToCanvasDialogProps {
  highlight: PdfHighlight | null
  sourcePrivacy: PdfHighlightSourcePrivacyView
  onClose: () => void
}

const CREATE_NEW_CANVAS_ID = '__create_new_canvas__'

export function PdfAddToCanvasDialog({
  highlight,
  sourcePrivacy,
  onClose
}: PdfAddToCanvasDialogProps): React.JSX.Element {
  return (
    <Dialog
      open={highlight !== null}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      {highlight && (
        <PdfAddToCanvasDialogBody
          key={highlight.id}
          highlight={highlight}
          sourcePrivacy={sourcePrivacy}
          onClose={onClose}
        />
      )}
    </Dialog>
  )
}

function PdfAddToCanvasDialogBody({
  highlight,
  sourcePrivacy,
  onClose
}: {
  highlight: PdfHighlight
  sourcePrivacy: PdfHighlightSourcePrivacyView
  onClose: () => void
}): React.JSX.Element {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')
  const tabs = useTabsOptional()
  const [canvases, setCanvases] = useState<CanvasSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [selectedCanvasId, setSelectedCanvasId] = useState<string | null>(null)
  const [confirmedLocalWarning, setConfirmedLocalWarning] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const isLocalOnlySource = sourcePrivacy === 'local_only'
  const isExcludedSource = sourcePrivacy === 'excluded'

  const openCanvasIds = useMemo(() => {
    const ids = new Set<string>()
    if (!tabs?.state) return ids
    for (const group of Object.values(tabs.state.tabGroups)) {
      for (const tab of group.tabs) {
        if (tab.type === 'canvas' && tab.entityId) {
          ids.add(tab.entityId)
        }
      }
    }
    return ids
  }, [tabs])

  useEffect(() => {
    let cancelled = false
    void canvasService
      .list()
      .then((res) => {
        if (cancelled) return
        // Only free-standing readable canvases are direct targets.
        const available = res.canvases.filter((item) => !item.ownerNoteId && !item.unreadable)
        setCanvases(available)
        setLoading(false)
      })
      .catch(() => {
        if (!cancelled) {
          setCanvases([])
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  const filteredCanvases = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const eligible = canvases.filter((canvas) => {
      if (!needle) return true
      const title = (canvas.title ?? '').toLowerCase()
      const folder = (canvas.folder ?? '').toLowerCase()
      return title.includes(needle) || folder.includes(needle)
    })
    return eligible.toSorted((a, b) => {
      const aOpen = openCanvasIds.has(a.id) ? 0 : 1
      const bOpen = openCanvasIds.has(b.id) ? 0 : 1
      if (aOpen !== bOpen) return aOpen - bOpen
      return b.updatedAt - a.updatedAt
    })
  }, [canvases, query, openCanvasIds])

  const effectiveSelection =
    selectedCanvasId === CREATE_NEW_CANVAS_ID
      ? CREATE_NEW_CANVAS_ID
      : (filteredCanvases.find((c) => c.id === selectedCanvasId)?.id ??
        filteredCanvases[0]?.id ??
        CREATE_NEW_CANVAS_ID)

  const creatingNew = effectiveSelection === CREATE_NEW_CANVAS_ID
  const newCanvasTitle = query.trim() || tCommon('canvas.untitled')

  const openCanvasTab = (canvasId: string, title: string | null) => {
    savePendingCanvasHighlightReveal(canvasId, highlight.id)
    tabs?.openTab({
      type: 'canvas',
      title: title || tCommon('canvas.untitled'),
      icon: 'pen-tool',
      path: `/canvas/${canvasId}`,
      entityId: canvasId,
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false
    })
  }

  const handleSubmit = async () => {
    if (submitting || isExcludedSource) return
    if (isLocalOnlySource && !confirmedLocalWarning) return

    setSubmitting(true)
    try {
      let targetId: string
      let targetTitle: string
      if (creatingNew) {
        const created = await canvasService.create({ title: newCanvasTitle })
        targetId = created.id
        targetTitle = created.title ?? newCanvasTitle
      } else {
        const chosen = filteredCanvases.find((c) => c.id === effectiveSelection)
        if (!chosen) return
        targetId = chosen.id
        targetTitle = chosen.title ?? tCommon('canvas.untitled')
      }

      const result = await addItemsToCanvas(targetId, [
        { entityType: 'pdf_highlight', entityId: highlight.id }
      ])
      const alreadyOnCanvas =
        result.mutation.applied.length === 0 &&
        result.mutation.skipped.some((item) => item.reason === 'already-on-canvas')

      onClose()
      toast.success(
        alreadyOnCanvas
          ? t('pdfAnnotations.addToCanvas.alreadyOnCanvasToast', { title: targetTitle })
          : t('pdfAnnotations.addToCanvas.addedToast', { title: targetTitle }),
        {
          action: {
            label: t('pdfAnnotations.addToCanvas.openCanvas'),
            onClick: () => openCanvasTab(targetId, targetTitle)
          }
        }
      )
    } catch (error) {
      toast.error(extractErrorMessage(error, t('pdfAnnotations.addToCanvas.addFailed')))
    } finally {
      setSubmitting(false)
    }
  }

  const palette = PDF_HIGHLIGHT_PALETTE[highlight.color] ?? PDF_HIGHLIGHT_PALETTE.yellow

  return (
    <DialogContent data-testid="pdf-add-to-canvas-dialog" className="max-w-lg gap-4 p-6">
      <DialogHeader>
        <DialogTitle>{t('pdfAnnotations.addToCanvas.title')}</DialogTitle>
        <DialogDescription>
          {t('pdfAnnotations.addToCanvas.description', {
            source: highlight.sourceFilename,
            page: highlight.page
          })}
        </DialogDescription>
      </DialogHeader>

      {/* Highlight excerpt preview */}
      <div className="rounded-lg border border-border bg-surface px-3 py-2.5">
        <div className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full border border-black/15"
            style={{ backgroundColor: palette.swatch }}
          />
          <span className="truncate font-medium text-foreground">{highlight.sourceFilename}</span>
          <span>·</span>
          <span className="tabular-nums">
            {t('pdfAnnotations.popover.pageNumber', { page: highlight.page })}
          </span>
          {isLocalOnlySource && (
            <span
              data-testid="pdf-add-to-canvas-local-badge"
              className="ms-auto inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
            >
              <Lock className="h-2.5 w-2.5" />
              {t('pdfAnnotations.privacy.localOnlyBadge')}
            </span>
          )}
        </div>
        <p className="line-clamp-2 text-xs leading-relaxed text-foreground">
          {highlight.quote ?? t('pdfAnnotations.area.regionOnPage', { page: highlight.page })}
        </p>
      </div>

      {/* Excluded source cannot be placed on canvases */}
      {isExcludedSource ? (
        <div
          data-testid="pdf-add-to-canvas-excluded-guard"
          className="rounded-lg border border-border bg-muted/50 px-3.5 py-3 text-xs text-muted-foreground"
        >
          {t('pdfAnnotations.addToCanvas.excludedBlocked')}
        </div>
      ) : (
        <>
          {/* Search or name new canvas */}
          <div className="flex flex-col gap-2">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                data-testid="pdf-add-canvas-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void handleSubmit()
                  }
                }}
                placeholder={t('pdfAnnotations.addToCanvas.searchPlaceholder')}
                aria-label={t('pdfAnnotations.addToCanvas.searchPlaceholder')}
                className="h-8 w-full rounded-[7px] border border-input bg-background ps-8 pe-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground"
              />
            </div>

            <div
              data-testid="pdf-add-canvas-list"
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom searchable listbox with rich canvas rows
              role="listbox"
              aria-label={t('pdfAnnotations.addToCanvas.listAria')}
              className="flex max-h-56 flex-col gap-0.5 overflow-y-auto rounded-lg border border-border p-1"
            >
              {/* Create new canvas row */}
              <button
                type="button"
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom listbox option
                role="option"
                aria-selected={creatingNew}
                data-testid="pdf-add-canvas-create-option"
                onClick={() => setSelectedCanvasId(CREATE_NEW_CANVAS_ID)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                  creatingNew
                    ? 'bg-surface-active text-foreground'
                    : 'text-foreground hover:bg-surface-active/50'
                )}
              >
                <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate font-medium">
                  {query.trim()
                    ? t('pdfAnnotations.addToCanvas.createNamed', { name: query.trim() })
                    : t('pdfAnnotations.addToCanvas.createNew')}
                </span>
              </button>

              {loading ? (
                <p className="py-5 text-center text-xs text-muted-foreground">
                  {t('pdfAnnotations.usedIn.loading')}
                </p>
              ) : (
                filteredCanvases.map((canvas) => {
                  const isSelected = effectiveSelection === canvas.id
                  const isOpenTab = openCanvasIds.has(canvas.id)
                  return (
                    <button
                      key={canvas.id}
                      type="button"
                      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom listbox option
                      role="option"
                      aria-selected={isSelected}
                      data-testid="pdf-add-canvas-option"
                      data-canvas-id={canvas.id}
                      onClick={() => setSelectedCanvasId(canvas.id)}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                        isSelected
                          ? 'bg-surface-active text-foreground'
                          : 'text-foreground hover:bg-surface-active/50'
                      )}
                    >
                      <PenTool className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">
                          {canvas.title || tCommon('canvas.untitled')}
                        </div>
                        {canvas.folder && (
                          <div className="truncate text-[11px] text-muted-foreground">
                            {canvas.folder}
                          </div>
                        )}
                      </div>
                      {isOpenTab && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t('pdfAnnotations.addToNote.openBadge')}
                        </span>
                      )}
                    </button>
                  )
                })
              )}
            </div>
          </div>

          {/* Explicit confirmation when placing a local-only highlight reference onto a canvas */}
          {isLocalOnlySource && (
            <div
              data-testid="pdf-add-canvas-local-warning"
              className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs text-foreground"
            >
              <Checkbox
                id="pdf-add-canvas-local-confirm"
                data-testid="pdf-add-canvas-local-confirm-checkbox"
                checked={confirmedLocalWarning}
                onCheckedChange={(checked) => setConfirmedLocalWarning(checked === true)}
                className="mt-0.5"
              />
              <label
                htmlFor="pdf-add-canvas-local-confirm"
                className="flex cursor-pointer items-start gap-1.5 leading-snug"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                <span>{t('pdfAnnotations.addToCanvas.confirmLocalIntoCanvas')}</span>
              </label>
            </div>
          )}
        </>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {tCommon('button.cancel')}
        </Button>
        {!isExcludedSource && (
          <Button
            type="button"
            size="sm"
            data-testid="pdf-add-to-canvas-submit"
            disabled={submitting || (isLocalOnlySource && !confirmedLocalWarning)}
            onClick={() => void handleSubmit()}
          >
            {creatingNew
              ? t('pdfAnnotations.addToCanvas.createAndAddAction')
              : t('pdfAnnotations.addToCanvas.addAction')}
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  )
}
