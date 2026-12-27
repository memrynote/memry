/**
 * Live linked PDF highlight quote block (`memry-pdf-highlight` codeBlock view)
 * implementing Paper A6, C2 conversion, C3 jump, E1 independent removal,
 * E4/E5/H4 broken-link states, H2 live recoloring, and H6 State 2 excluded-source
 * redaction (#1726, #8042).
 *
 * Stored as an ordinary `codeBlock` with `language = 'memry-pdf-highlight'`
 * (same pattern as `memry-portal` and `memry-view`), so schema parity, CRDT
 * sync, older builds, and `memry-core`'s `pdf_highlight_refs` indexer all work
 * without adding a new ProseMirror node type.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { createReactBlockSpec } from '@blocknote/react'
import { memryCodeBlockOptions } from '@memry/editor-schema/code-block'
import { parsePdfHighlightUri } from '@memry/contracts/pdf-highlights-api'
import {
  AlertTriangle,
  ArrowUpRight,
  Crop,
  EyeOff,
  FileSearch,
  FileWarning,
  Link2,
  Lock,
  MessageCircle,
  Search,
  Shield,
  Trash2
} from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { useSettingsModalOptional } from '@/contexts/settings-modal-context'
import { useTabActionsOptional } from '@/contexts/tabs'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { notesService } from '@/services/notes-service'
import {
  onPdfHighlightChanged,
  pdfHighlightsService,
  type PdfHighlight,
  type PdfHighlightSourcePrivacyView
} from '@/services/pdf-highlights-service'
import {
  extractCodeBlockText,
  formatPdfHighlightShortCitation,
  parsePdfHighlightBlock,
  PDF_HIGHLIGHT_BLOCK_LANGUAGE,
  serializePdfHighlightBlock,
  shortCitationTitle,
  type PdfHighlightBlockPayload
} from '@/components/pdf-annotations/pdf-highlight-block-codec'
import { PDF_HIGHLIGHT_PALETTE } from '@/components/pdf-annotations/palette'
import { useOpenPdfHighlight } from '@/components/pdf-annotations/pdf-highlight-navigation'
import { PdfLocateDialog } from '@/components/pdf-annotations/pdf-recovery-dialogs'
import { useDarkTheme } from '@/components/pdf-annotations/use-dark-theme'
import { createWikiLinkInlineContent } from './wiki-link'
import { usePdfHighlightEditorContext } from './pdf-highlight-editor-context'

interface PdfHighlightBlockNode {
  id: string
  props: { language: string }
  content?: unknown
}

interface PdfHighlightBlockEditor {
  // oxlint-disable-next-line typescript/no-explicit-any -- BlockNote editor generics vary per consumer
  updateBlock: (block: string | PdfHighlightBlockNode, update: any) => void
  removeBlocks: (blocks: Array<string | PdfHighlightBlockNode>) => void
}

type ResolvedBlockView =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'active'
      readonly highlight: PdfHighlight
      readonly privacy: PdfHighlightSourcePrivacyView
    }
  | {
      readonly kind: 'missing-pdf'
      readonly highlight: PdfHighlight
      readonly privacy: PdfHighlightSourcePrivacyView
    }
  | {
      readonly kind: 'anchor-recovery'
      readonly highlight: PdfHighlight
      readonly privacy: PdfHighlightSourcePrivacyView
      readonly reason: 'ambiguous' | 'unplaced'
    }
  | {
      readonly kind: 'deleted'
      readonly page: number
    }
  | { readonly kind: 'excluded' }
  | { readonly kind: 'not-found' }

const LOADING_BLOCK_VIEW: ResolvedBlockView = { kind: 'loading' }
const NOT_FOUND_BLOCK_VIEW: ResolvedBlockView = { kind: 'not-found' }

async function checkBackingPdfExists(highlight: PdfHighlight): Promise<boolean> {
  try {
    if (highlight.sourceKind === 'file_note') {
      const file = await notesService.getFile(highlight.sourceId)
      return file !== null
    }
    if (!highlight.ownerNoteId) {
      return false
    }
    const resolved = await notesService
      .resolveAttachment(highlight.ownerNoteId, highlight.sourceId)
      .catch(() => null)
    return Boolean(resolved?.exists)
  } catch {
    return false
  }
}

export function PdfHighlightBlockRenderer({
  block,
  editor,
  contentRef
}: {
  block: PdfHighlightBlockNode
  editor: PdfHighlightBlockEditor
  contentRef: (node: HTMLElement | null) => void
}): React.JSX.Element {
  const { t } = useT('notes')
  const isDarkTheme = useDarkTheme()
  const settingsModal = useSettingsModalOptional()
  const openSettings = settingsModal?.open ?? (() => {})
  const tabActions = useTabActionsOptional()
  const { openPdfHighlight, openPdfPage } = useOpenPdfHighlight()
  const host = usePdfHighlightEditorContext()

  const rawText = extractCodeBlockText(block.content)
  const payload = parsePdfHighlightBlock(rawText)
  const highlightId = payload ? parsePdfHighlightUri(payload.uri) : null

  const [fetched, setFetched] = useState<{
    readonly id: string | null
    readonly view: ResolvedBlockView
  }>({ id: null, view: LOADING_BLOCK_VIEW })
  const [locateTarget, setLocateTarget] = useState<PdfHighlight | null>(null)
  const resolveRef = useRef<(() => Promise<void>) | null>(null)

  const state: ResolvedBlockView = !highlightId
    ? NOT_FOUND_BLOCK_VIEW
    : fetched.id === highlightId
      ? fetched.view
      : LOADING_BLOCK_VIEW

  const reload = useCallback(() => {
    void resolveRef.current?.()
  }, [])

  useEffect(() => {
    if (!highlightId) {
      resolveRef.current = null
      return undefined
    }

    let cancelled = false

    const resolve = async () => {
      try {
        const ref = await pdfHighlightsService.resolveReference(highlightId)
        if (cancelled) return
        if (ref.status === 'excluded') {
          setFetched({ id: highlightId, view: { kind: 'excluded' } })
          return
        }
        if (ref.status === 'deleted') {
          setFetched({ id: highlightId, view: { kind: 'deleted', page: ref.page } })
          return
        }
        if (ref.status === 'notFound') {
          setFetched({ id: highlightId, view: { kind: 'not-found' } })
          return
        }

        const exists = await checkBackingPdfExists(ref.highlight)
        if (cancelled) return
        if (!exists) {
          setFetched({
            id: highlightId,
            view: { kind: 'missing-pdf', highlight: ref.highlight, privacy: ref.privacy }
          })
          return
        }
        if (ref.highlight.anchorState !== 'anchored') {
          setFetched({
            id: highlightId,
            view: {
              kind: 'anchor-recovery',
              highlight: ref.highlight,
              privacy: ref.privacy,
              reason: ref.highlight.anchorState
            }
          })
          return
        }
        setFetched({
          id: highlightId,
          view: { kind: 'active', highlight: ref.highlight, privacy: ref.privacy }
        })
      } catch {
        if (!cancelled) setFetched({ id: highlightId, view: { kind: 'not-found' } })
      }
    }

    resolveRef.current = resolve
    void resolve()

    const unsubscribe = onPdfHighlightChanged((event) => {
      const relevant =
        !event.highlightId ||
        event.highlightId === highlightId ||
        event.reason === 'privacy_changed' ||
        event.reason === 'synced' ||
        event.reason === 'reconciled'
      if (relevant) {
        void resolve()
      }
    })

    return () => {
      cancelled = true
      if (resolveRef.current === resolve) resolveRef.current = null
      unsubscribe()
    }
  }, [highlightId])

  const removeFromNote = useCallback(() => {
    if (!host.editable) return
    editor.removeBlocks([block.id])
  }, [editor, block.id, host.editable])

  const convertToShortCitation = useCallback(() => {
    if (!host.editable || !payload || !highlightId) return
    const filename =
      state.kind === 'active' || state.kind === 'missing-pdf' || state.kind === 'anchor-recovery'
        ? state.highlight.sourceFilename
        : (payload.fallbackFilename ?? 'PDF')
    const page =
      state.kind === 'active' || state.kind === 'missing-pdf' || state.kind === 'anchor-recovery'
        ? state.highlight.page
        : (payload.fallbackPage ?? 1)
    const citation = formatPdfHighlightShortCitation({
      id: highlightId,
      sourceFilename: filename,
      page
    })
    editor.updateBlock(block.id, {
      type: 'paragraph',
      content: [createWikiLinkInlineContent(citation.target, citation.alias)]
    })
  }, [editor, block.id, host.editable, payload, highlightId, state])

  const toggleIncludeComment = useCallback(() => {
    if (!host.editable || !payload) return
    const nextPayload: PdfHighlightBlockPayload = {
      ...payload,
      includeComment: !payload.includeComment
    }
    editor.updateBlock(block.id, {
      type: 'codeBlock',
      props: { language: PDF_HIGHLIGHT_BLOCK_LANGUAGE },
      content: [{ type: 'text', text: serializePdfHighlightBlock(nextPayload), styles: {} }]
    })
  }, [editor, block.id, host.editable, payload])

  const handleJump = useCallback(() => {
    if (!highlightId) return
    const fromNote =
      host.noteId !== undefined
        ? { noteId: host.noteId, noteTitle: host.noteTitle ?? 'Note' }
        : null
    void openPdfHighlight(highlightId, { fromNote })
  }, [highlightId, host.noteId, host.noteTitle, openPdfHighlight])

  const handleOpenDeletedPage = useCallback(
    (page: number) => {
      if (!payload?.fallbackSourceKind || !payload.fallbackSourceId) return
      const fromNote =
        host.noteId !== undefined
          ? { noteId: host.noteId, noteTitle: host.noteTitle ?? 'Note' }
          : null
      void openPdfPage(
        {
          sourceKind: payload.fallbackSourceKind,
          sourceId: payload.fallbackSourceId,
          ownerNoteId: payload.fallbackOwnerNoteId ?? null,
          page,
          filename: payload.fallbackFilename
        },
        { fromNote }
      )
    },
    [payload, host.noteId, host.noteTitle, openPdfPage]
  )

  const handleOpenSourceNote = useCallback(
    (highlight: PdfHighlight) => {
      if (highlight.ownerNoteId) {
        tabActions?.openTab({
          type: 'note',
          title: shortCitationTitle(highlight.sourceFilename),
          icon: 'file-text',
          path: `/notes/${highlight.ownerNoteId}`,
          entityId: highlight.ownerNoteId,
          isPinned: false,
          isModified: false,
          isPreview: false,
          isDeleted: false
        })
        return
      }
      void openPdfHighlight(highlight.id)
    },
    [tabActions, openPdfHighlight]
  )

  const handleKeepUnplaced = useCallback(
    async (highlight: PdfHighlight) => {
      await pdfHighlightsService
        .relocate({
          id: highlight.id,
          page: highlight.page,
          rects: [],
          anchorState: 'unplaced'
        })
        .catch(() => null)
      reload()
    },
    [reload]
  )

  if (block.props.language !== PDF_HIGHLIGHT_BLOCK_LANGUAGE) {
    return (
      <pre>
        <code ref={contentRef} />
      </pre>
    )
  }

  return (
    <div
      className="my-2 w-full"
      data-testid="pdf-linked-highlight-block"
      data-highlight-id={highlightId ?? ''}
      data-highlight-state={state.kind}
    >
      <div contentEditable={false}>
        {/* Loading state */}
        {state.kind === 'loading' && (
          <div className="rounded-lg border border-border bg-surface/60 px-4 py-3 text-xs text-muted-foreground">
            {t('pdfAnnotations.usedIn.loading')}
          </div>
        )}

        {/* H6 State 2: Source excluded — strictly redacted (zero title, quote, or preview leak) */}
        {state.kind === 'excluded' && (
          <div
            data-testid="pdf-block-excluded"
            className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface px-4 py-3"
          >
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <EyeOff className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span>{t('pdfAnnotations.privacy.sourceExcludedTitle')}</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('pdfAnnotations.privacy.sourceExcludedDescription')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="pdf-block-review-exclusions-btn"
                onClick={() => openSettings('vault')}
                className="h-7 gap-1.5 px-2.5 text-xs"
              >
                <Shield className="h-3.5 w-3.5" />
                <span>{t('pdfAnnotations.privacy.reviewExclusions')}</span>
              </Button>
              {host.editable && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="pdf-block-remove-reference-btn"
                  onClick={removeFromNote}
                  className="h-7 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t('pdfAnnotations.privacy.removeReference')}</span>
                </Button>
              )}
            </div>
          </div>
        )}

        {/* H4 State 2: Highlight deleted — never reconstruct quote from copied text */}
        {state.kind === 'deleted' && (
          <div
            data-testid="pdf-block-deleted"
            className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface px-4 py-3"
          >
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <FileWarning className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span>{t('pdfAnnotations.broken.highlightDeletedTitle')}</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t('pdfAnnotations.broken.highlightDeletedDescription')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {payload?.fallbackSourceKind && payload.fallbackSourceId && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="pdf-block-open-page-btn"
                  onClick={() => handleOpenDeletedPage(state.page)}
                  className="h-7 gap-1.5 px-2.5 text-xs"
                >
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  <span>{t('pdfAnnotations.broken.openPage', { page: state.page })}</span>
                </Button>
              )}
              {host.editable && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="pdf-block-remove-btn"
                  onClick={removeFromNote}
                  className="h-7 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t('pdfAnnotations.broken.removeFromNote')}</span>
                </Button>
              )}
            </div>
          </div>
        )}

        {/* Not found fallback */}
        {state.kind === 'not-found' && (
          <div
            data-testid="pdf-block-not-found"
            className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-xs text-muted-foreground"
          >
            <span>{t('pdfAnnotations.broken.highlightNotFound')}</span>
            {host.editable && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="pdf-block-remove-btn"
                onClick={removeFromNote}
                className="h-7 px-2 text-xs hover:text-destructive"
              >
                {t('pdfAnnotations.broken.removeFromNote')}
              </Button>
            )}
          </div>
        )}

        {/* H4 State 1: Missing PDF */}
        {state.kind === 'missing-pdf' && (
          <div
            data-testid="pdf-block-missing-pdf"
            className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface px-4 py-3"
          >
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <FileWarning className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{t('pdfAnnotations.broken.pdfNotFoundTitle')}</span>
              <span className="truncate text-muted-foreground">
                · {state.highlight.sourceFilename}
              </span>
            </div>
            {state.highlight.quote && (
              <blockquote className="border-s-2 border-border ps-3 text-xs leading-relaxed text-muted-foreground">
                {state.highlight.quote}
              </blockquote>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="pdf-block-locate-pdf-btn"
                onClick={() => setLocateTarget(state.highlight)}
                className="h-7 gap-1.5 px-2.5 text-xs"
              >
                <FileSearch className="h-3.5 w-3.5" />
                <span>{t('pdfAnnotations.broken.locatePdf')}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="pdf-block-open-source-note-btn"
                onClick={() => handleOpenSourceNote(state.highlight)}
                className="h-7 gap-1.5 px-2.5 text-xs"
              >
                <span>{t('pdfAnnotations.broken.openSourceNote')}</span>
              </Button>
              {host.editable && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="pdf-block-remove-btn"
                  onClick={removeFromNote}
                  className="ms-auto h-7 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t('pdfAnnotations.broken.removeFromNote')}</span>
                </Button>
              )}
            </div>
          </div>
        )}

        {/* E4, E5, H4 State 3: Changed PDF with ambiguous or unplaced passage */}
        {state.kind === 'anchor-recovery' && (
          <div
            data-testid="pdf-block-anchor-recovery"
            data-anchor-state={state.reason}
            className="flex flex-col gap-2.5 rounded-lg border border-amber-500/40 bg-surface px-4 py-3"
          >
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                {state.reason === 'ambiguous'
                  ? t('pdfAnnotations.recovery.ambiguousTitle')
                  : t('pdfAnnotations.recovery.unmatchedTitle')}
              </span>
              <span className="truncate text-muted-foreground">
                · {shortCitationTitle(state.highlight.sourceFilename)} ·{' '}
                {t('pdfAnnotations.popover.pageNumber', { page: state.highlight.page })}
              </span>
            </div>
            {state.highlight.quote && (
              <blockquote className="border-s-2 border-amber-500/60 ps-3 text-[13px] leading-relaxed text-foreground">
                {state.highlight.quote}
              </blockquote>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="pdf-block-find-passage-btn"
                onClick={handleJump}
                className="h-7 gap-1.5 px-2.5 text-xs"
              >
                <Search className="h-3.5 w-3.5" />
                <span>{t('pdfAnnotations.recovery.findPassage')}</span>
              </Button>
              {state.reason === 'ambiguous' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="pdf-block-keep-unplaced-btn"
                  onClick={() => void handleKeepUnplaced(state.highlight)}
                  className="h-7 px-2.5 text-xs"
                >
                  {t('pdfAnnotations.recovery.keepUnplaced')}
                </Button>
              )}
              {host.editable && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="pdf-block-remove-btn"
                  onClick={removeFromNote}
                  className="ms-auto h-7 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t('pdfAnnotations.broken.removeFromNote')}</span>
                </Button>
              )}
            </div>
          </div>
        )}

        {/* A6 / H2: Live canonical linked highlight block */}
        {state.kind === 'active' &&
          (() => {
            const { highlight, privacy } = state
            const tokens = PDF_HIGHLIGHT_PALETTE[highlight.color] ?? PDF_HIGHLIGHT_PALETTE.yellow
            const accentColor = isDarkTheme ? tokens.nightAccent : tokens.lightRing
            const hasComment = Boolean(highlight.comment && highlight.comment.trim().length > 0)
            const showComment = hasComment && payload?.includeComment === true
            const isArea = highlight.kind === 'area'

            return (
              <div
                data-testid="pdf-block-active"
                data-highlight-color={highlight.color}
                className="group rounded-lg border border-border bg-card px-4 py-3 transition-colors hover:border-foreground/25"
              >
                {/* Quote or area passage */}
                <div
                  style={{ borderInlineStartColor: accentColor }}
                  className="border-s-[3px] ps-3.5"
                >
                  {isArea ? (
                    <div className="flex items-center gap-2 py-1 text-sm text-foreground">
                      <Crop className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span>{t('pdfAnnotations.area.regionOnPage', { page: highlight.page })}</span>
                    </div>
                  ) : (
                    <p
                      data-testid="pdf-block-quote"
                      className="text-[14px] leading-relaxed text-foreground"
                    >
                      {highlight.quote}
                    </p>
                  )}

                  {showComment && (
                    <div
                      data-testid="pdf-block-comment"
                      className="mt-2.5 rounded-md border border-border/70 bg-surface px-3 py-2"
                    >
                      <div className="mb-1 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        <MessageCircle className="h-3 w-3" />
                        <span>{t('pdfAnnotations.popover.commentLabel')}</span>
                      </div>
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                        {highlight.comment}
                      </p>
                    </div>
                  )}
                </div>

                {/* Footer: source title + page jump, comment badge, privacy indicator, convert/remove */}
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <button
                    type="button"
                    data-testid="pdf-block-jump-btn"
                    onClick={handleJump}
                    className="inline-flex items-center gap-1.5 rounded font-medium text-foreground transition-colors hover:text-[var(--tint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full border border-black/15"
                      style={{ backgroundColor: tokens.swatch }}
                    />
                    <span className="max-w-[240px] truncate">
                      {shortCitationTitle(highlight.sourceFilename)}
                    </span>
                    <span>·</span>
                    <span className="tabular-nums">
                      {t('pdfAnnotations.popover.pageNumber', { page: highlight.page })}
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>

                  {hasComment && (
                    <button
                      type="button"
                      data-testid="pdf-block-comment-badge"
                      onClick={toggleIncludeComment}
                      disabled={!host.editable}
                      title={
                        showComment
                          ? t('pdfAnnotations.citation.hideComment')
                          : t('pdfAnnotations.citation.showComment')
                      }
                      className={cn(
                        'inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground',
                        !host.editable && 'pointer-events-none'
                      )}
                    >
                      <MessageCircle className="h-3 w-3" />
                      <span className="tabular-nums">1</span>
                    </button>
                  )}

                  {privacy === 'local_only' && (
                    <span
                      data-testid="pdf-block-local-badge"
                      className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      {t('pdfAnnotations.privacy.localOnlyBadge')}
                    </span>
                  )}

                  <div className="flex-1" />

                  {host.editable && (
                    <div className="flex items-center gap-1 opacity-75 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      <button
                        type="button"
                        data-testid="pdf-block-to-citation-btn"
                        onClick={convertToShortCitation}
                        className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
                      >
                        <Link2 className="h-3 w-3" />
                        <span>{t('pdfAnnotations.citation.convertToShort')}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="pdf-block-remove-btn"
                        aria-label={t('pdfAnnotations.broken.removeFromNote')}
                        title={t('pdfAnnotations.broken.removeFromNote')}
                        onClick={removeFromNote}
                        className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-surface-active hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )
          })()}
      </div>

      <pre hidden>
        <code ref={contentRef} />
      </pre>

      <PdfLocateDialog
        highlight={locateTarget}
        onLocated={() => reload()}
        onClose={() => setLocateTarget(null)}
      />
    </div>
  )
}

export const createPdfHighlightBlockSpec = createReactBlockSpec(
  {
    type: 'codeBlock' as const,
    propSchema: {
      language: { default: memryCodeBlockOptions.defaultLanguage ?? 'text' }
    },
    content: 'plain' as const
  },
  {
    render: (props) => (
      <PdfHighlightBlockRenderer
        // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- BlockNote's block/editor generics are wider than the structural view read here
        block={props.block as unknown as PdfHighlightBlockNode}
        // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- BlockNote's block/editor generics are wider than the structural view read here
        editor={props.editor as unknown as PdfHighlightBlockEditor}
        contentRef={props.contentRef}
      />
    )
  }
)
