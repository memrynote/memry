/**
 * Add-to-note target picker for PDF highlights (Paper G1, E6, #1726, #8042).
 *
 * Lets the user pick a target note, choose between a full Linked Highlight
 * Quote Block (`A6`) or a Short Inline Citation (`C2`), optionally toggle
 * including their personal comment (OFF by default), and enforces the `E6`
 * local-only privacy boundary so local-only highlights are never silently
 * copied into synced notes.
 */

import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, FileText, Link2, Lock, Quote, Search } from '@/lib/icons'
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
import { notesService, type NoteListItem } from '@/services/notes-service'
import type { PdfHighlight, PdfHighlightSourcePrivacyView } from '@/services/pdf-highlights-service'
import { PDF_HIGHLIGHT_PALETTE } from './palette'
import { insertPdfHighlightIntoNote, type PdfCitationInsertMode } from './pdf-highlight-navigation'

interface PdfAddToNoteDialogProps {
  highlight: PdfHighlight | null
  sourcePrivacy: PdfHighlightSourcePrivacyView
  sourceNoteId?: string | null
  onClose: () => void
}

function folderHint(path: string): string {
  const parts = path.split('/').filter(Boolean)
  if (parts.length <= 1) return ''
  const withoutRoot = parts[0] === 'notes' ? parts.slice(1) : parts
  return withoutRoot.slice(0, -1).join(' / ')
}

export function PdfAddToNoteDialog({
  highlight,
  sourcePrivacy,
  sourceNoteId = null,
  onClose
}: PdfAddToNoteDialogProps): React.JSX.Element {
  return (
    <Dialog
      open={highlight !== null}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      {highlight && (
        <PdfAddToNoteDialogBody
          key={highlight.id}
          highlight={highlight}
          sourcePrivacy={sourcePrivacy}
          sourceNoteId={sourceNoteId}
          onClose={onClose}
        />
      )}
    </Dialog>
  )
}

function PdfAddToNoteDialogBody({
  highlight,
  sourcePrivacy,
  sourceNoteId,
  onClose
}: {
  highlight: PdfHighlight
  sourcePrivacy: PdfHighlightSourcePrivacyView | null
  sourceNoteId: string | null
  onClose: () => void
}): React.JSX.Element {
  const { t } = useT('notes')
  const { t: tCommon } = useT('common')
  const tabs = useTabsOptional()
  const [notes, setNotes] = useState<NoteListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<PdfCitationInsertMode>('block')
  const [includeComment, setIncludeComment] = useState(false)
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null)
  const [showSyncedForLocalSource, setShowSyncedForLocalSource] = useState(false)
  const [confirmedSyncedWarning, setConfirmedSyncedWarning] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const isLocalOnlySource = sourcePrivacy === 'local_only'
  const isExcludedSource = sourcePrivacy === 'excluded'
  const hasComment = Boolean(highlight.comment && highlight.comment.trim().length > 0)

  // Notes currently open in tabs (e.g. side-by-side split pane) float to the top.
  const openNoteIds = useMemo(() => {
    const ids = new Set<string>()
    if (!tabs?.state) return ids
    for (const group of Object.values(tabs.state.tabGroups)) {
      for (const tab of group.tabs) {
        if (tab.type === 'note' && tab.entityId) {
          ids.add(tab.entityId)
        }
      }
    }
    return ids
  }, [tabs])

  useEffect(() => {
    let cancelled = false
    void notesService
      .list({ limit: 500, sortBy: 'modified' })
      .then((res) => {
        if (cancelled) return
        const markdownNotes = res.notes.filter(
          (item) => !item.fileType || item.fileType === 'markdown'
        )
        setNotes(markdownNotes)
        setLoading(false)
      })
      .catch(() => {
        if (!cancelled) {
          setNotes([])
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  const filteredNotes = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const eligible = notes.filter((note) => {
      if (isLocalOnlySource && !showSyncedForLocalSource && !note.localOnly) {
        return false
      }
      if (!needle) return true
      return note.title.toLowerCase().includes(needle) || note.path.toLowerCase().includes(needle)
    })

    return eligible.toSorted((a, b) => {
      const aOpen = openNoteIds.has(a.id) ? 0 : 1
      const bOpen = openNoteIds.has(b.id) ? 0 : 1
      if (aOpen !== bOpen) return aOpen - bOpen
      return 0
    })
  }, [notes, query, isLocalOnlySource, showSyncedForLocalSource, openNoteIds])

  const hiddenSyncedCount = useMemo(() => {
    if (!isLocalOnlySource || showSyncedForLocalSource) return 0
    return notes.filter((note) => !note.localOnly).length
  }, [notes, isLocalOnlySource, showSyncedForLocalSource])

  const selectedNote = useMemo(
    () => filteredNotes.find((n) => n.id === selectedNoteId) ?? filteredNotes[0] ?? null,
    [filteredNotes, selectedNoteId]
  )

  const needsSyncedWarning = isLocalOnlySource && selectedNote !== null && !selectedNote.localOnly

  const handleInsert = async () => {
    if (!highlight || !selectedNote || submitting || isExcludedSource) return
    if (needsSyncedWarning && !confirmedSyncedWarning) return

    setSubmitting(true)
    try {
      await insertPdfHighlightIntoNote({
        highlight,
        targetNoteId: selectedNote.id,
        mode,
        includeComment: hasComment && includeComment,
        sourceNoteId
      })
      const targetId = selectedNote.id
      const targetTitle = selectedNote.title
      onClose()
      toast.success(
        t('pdfAnnotations.addToNote.addedToast', {
          title: targetTitle
        }),
        {
          action: {
            label: t('pdfAnnotations.addToNote.openNote'),
            onClick: () => {
              tabs?.openTab({
                type: 'note',
                title: targetTitle,
                icon: 'file-text',
                path: `/notes/${targetId}`,
                entityId: targetId,
                isPinned: false,
                isModified: false,
                isPreview: false,
                isDeleted: false
              })
            }
          }
        }
      )
    } catch (error) {
      toast.error(extractErrorMessage(error, t('pdfAnnotations.addToNote.insertFailed')))
    } finally {
      setSubmitting(false)
    }
  }

  const palette = PDF_HIGHLIGHT_PALETTE[highlight.color] ?? PDF_HIGHLIGHT_PALETTE.yellow

  return (
    <DialogContent data-testid="pdf-add-to-note-dialog" className="max-w-lg gap-4 p-6">
      <DialogHeader>
        <DialogTitle>{t('pdfAnnotations.addToNote.title')}</DialogTitle>
        <DialogDescription>
          {highlight
            ? t('pdfAnnotations.addToNote.description', {
                source: highlight.sourceFilename,
                page: highlight.page
              })
            : ''}
        </DialogDescription>
      </DialogHeader>

      {/* Highlight excerpt preview */}
      {highlight && palette && (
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
                data-testid="pdf-add-to-note-local-badge"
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
      )}

      {/* Excluded source cannot be cited into notes */}
      {isExcludedSource ? (
        <div
          data-testid="pdf-add-to-note-excluded-guard"
          className="rounded-lg border border-border bg-muted/50 px-3.5 py-3 text-xs text-muted-foreground"
        >
          {t('pdfAnnotations.privacy.excludedReuseBlocked')}
        </div>
      ) : (
        <>
          {/* Format choice: Linked quote block vs Short inline citation (G1) */}
          <div
            className="grid grid-cols-2 gap-2"
            role="radiogroup"
            aria-label={t('pdfAnnotations.addToNote.formatLabel')}
          >
            <button
              type="button"
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- segmented format card option
              role="radio"
              aria-checked={mode === 'block'}
              data-testid="pdf-add-format-block"
              onClick={() => setMode('block')}
              className={cn(
                'flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                mode === 'block'
                  ? 'border-foreground/60 bg-surface-active text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:bg-surface-active/50'
              )}
            >
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Quote className="h-3.5 w-3.5" />
                {t('pdfAnnotations.addToNote.formatBlock')}
              </span>
              <span className="text-[11px] leading-snug text-muted-foreground">
                {t('pdfAnnotations.addToNote.formatBlockHint')}
              </span>
            </button>

            <button
              type="button"
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- segmented format card option
              role="radio"
              aria-checked={mode === 'citation'}
              data-testid="pdf-add-format-citation"
              onClick={() => setMode('citation')}
              className={cn(
                'flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                mode === 'citation'
                  ? 'border-foreground/60 bg-surface-active text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:bg-surface-active/50'
              )}
            >
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Link2 className="h-3.5 w-3.5" />
                {t('pdfAnnotations.addToNote.formatCitation')}
              </span>
              <span className="text-[11px] leading-snug text-muted-foreground">
                {t('pdfAnnotations.addToNote.formatCitationHint')}
              </span>
            </button>
          </div>

          {/* Optional include-comment toggle (OFF by default per G1) */}
          {hasComment && mode === 'block' && (
            <div
              data-testid="pdf-add-include-comment-row"
              className="flex items-center gap-2.5 rounded-md border border-border/70 px-3 py-2 text-xs text-foreground"
            >
              <Checkbox
                id="pdf-add-include-comment"
                data-testid="pdf-add-include-comment-checkbox"
                checked={includeComment}
                onCheckedChange={(checked) => setIncludeComment(checked === true)}
              />
              <label htmlFor="pdf-add-include-comment" className="cursor-pointer">
                {t('pdfAnnotations.addToNote.includeComment')}
              </label>
            </div>
          )}

          {/* E6 local-only privacy boundary notice */}
          {isLocalOnlySource && (
            <div
              data-testid="pdf-add-to-note-local-guard"
              className="flex items-start justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
            >
              <div className="flex items-start gap-2">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground" />
                <span>{t('pdfAnnotations.privacy.localTargetFilterHint')}</span>
              </div>
              {hiddenSyncedCount > 0 && (
                <button
                  type="button"
                  data-testid="pdf-add-show-synced-btn"
                  onClick={() => setShowSyncedForLocalSource(true)}
                  className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline"
                >
                  {t('pdfAnnotations.privacy.showSyncedNotes', { count: hiddenSyncedCount })}
                </button>
              )}
            </div>
          )}

          {/* Searchable note list */}
          <div className="flex flex-col gap-2">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                data-testid="pdf-add-note-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('pdfAnnotations.addToNote.searchNotesPlaceholder')}
                aria-label={t('pdfAnnotations.addToNote.searchNotesPlaceholder')}
                className="h-8 w-full rounded-[7px] border border-input bg-background ps-8 pe-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground"
              />
            </div>

            <div
              data-testid="pdf-add-note-list"
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom searchable listbox with rich note rows
              role="listbox"
              aria-label={t('pdfAnnotations.addToNote.notesListAria')}
              className="flex max-h-52 flex-col gap-0.5 overflow-y-auto rounded-lg border border-border p-1"
            >
              {loading ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  {t('pdfAnnotations.usedIn.loading')}
                </p>
              ) : filteredNotes.length === 0 ? (
                <p
                  data-testid="pdf-add-note-empty"
                  className="py-6 text-center text-xs text-muted-foreground"
                >
                  {isLocalOnlySource && !showSyncedForLocalSource
                    ? t('pdfAnnotations.privacy.noLocalNotes')
                    : t('pdfAnnotations.addToNote.noMatchingNotes')}
                </p>
              ) : (
                filteredNotes.map((note) => {
                  const isSelected = selectedNote?.id === note.id
                  const folder = folderHint(note.path)
                  const isOpenPane = openNoteIds.has(note.id)
                  return (
                    <button
                      key={note.id}
                      type="button"
                      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom listbox option
                      role="option"
                      aria-selected={isSelected}
                      data-testid="pdf-add-note-option"
                      data-note-id={note.id}
                      data-local-only={note.localOnly ? 'true' : 'false'}
                      onClick={() => {
                        setSelectedNoteId(note.id)
                        setConfirmedSyncedWarning(false)
                      }}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                        isSelected
                          ? 'bg-surface-active text-foreground'
                          : 'text-foreground hover:bg-surface-active/50'
                      )}
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{note.title}</div>
                        {folder && (
                          <div className="truncate text-[11px] text-muted-foreground">{folder}</div>
                        )}
                      </div>
                      {isOpenPane && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t('pdfAnnotations.addToNote.openBadge')}
                        </span>
                      )}
                      {note.localOnly && (
                        <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          <Lock className="h-2.5 w-2.5" />
                          {t('pdfAnnotations.privacy.localOnlyBadge')}
                        </span>
                      )}
                    </button>
                  )
                })
              )}
            </div>
          </div>

          {/* Explicit confirmation before referencing a local-only highlight in a synced note (E6) */}
          {needsSyncedWarning && (
            <div
              data-testid="pdf-add-synced-warning"
              className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs text-foreground"
            >
              <Checkbox
                id="pdf-add-synced-confirm"
                data-testid="pdf-add-synced-confirm-checkbox"
                checked={confirmedSyncedWarning}
                onCheckedChange={(checked) => setConfirmedSyncedWarning(checked === true)}
                className="mt-0.5"
              />
              <label
                htmlFor="pdf-add-synced-confirm"
                className="flex cursor-pointer items-start gap-1.5 leading-snug"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                <span>{t('pdfAnnotations.privacy.confirmLocalIntoSynced')}</span>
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
            data-testid="pdf-add-to-note-submit"
            disabled={
              !selectedNote || submitting || (needsSyncedWarning && !confirmedSyncedWarning)
            }
            onClick={() => void handleInsert()}
          >
            {t('pdfAnnotations.addToNote.insertAction')}
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  )
}
