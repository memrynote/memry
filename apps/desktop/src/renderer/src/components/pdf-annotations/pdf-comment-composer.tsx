/**
 * Independent floating comment composer for PDF highlights (Paper A5, H3, H5).
 *
 * - Supports `Cmd+Enter` (macOS) / `Ctrl+Enter` (other platforms) to commit.
 * - Preserves the unsaved draft on persistence failure and offers Copy text +
 *   Try again recovery (Paper H5 State 1).
 * - In edit mode, lets the user delete only the comment while keeping the
 *   underlying highlight and references intact (Paper H3).
 */

import { useEffect, useRef } from 'react'
import { AlertCircle, Copy, MessageCircle, Trash2, X } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { placeFloatingPanel, type FloatingAnchorRect } from './selection-geometry'

interface PdfCommentComposerProps {
  mode: 'new' | 'edit'
  page: number
  anchor: FloatingAnchorRect
  draft: string
  hasSavedComment: boolean
  saving: boolean
  error: string | null
  onDraftChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  onDeleteComment?: () => void
  onCopyDraft: () => void
}

const COMPOSER_WIDTH = 358
const COMPOSER_HEIGHT = 236

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
}

export function PdfCommentComposer({
  mode,
  page,
  anchor,
  draft,
  hasSavedComment,
  saving,
  error,
  onDraftChange,
  onSubmit,
  onCancel,
  onDeleteComment,
  onCopyDraft
}: PdfCommentComposerProps): React.JSX.Element {
  const { t } = useT('notes')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const position = placeFloatingPanel(anchor, COMPOSER_WIDTH, COMPOSER_HEIGHT, 'below')
  const isMac = isMacPlatform()

  useEffect(() => {
    textareaRef.current?.focus()
  }, [])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.stopPropagation()
      if (!saving) onSubmit()
    }
  }

  const canSubmit = !saving && (mode === 'edit' || draft.trim().length > 0)

  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- floating non-modal popover uses role="dialog" instead of native <dialog>
      role="dialog"
      aria-label={
        mode === 'new'
          ? t('pdfAnnotations.composer.newTitle')
          : t('pdfAnnotations.composer.editTitle')
      }
      data-testid="pdf-comment-composer"
      data-pdf-annotation-ui="true"
      style={{ left: `${position.left}px`, top: `${position.top}px`, width: `${COMPOSER_WIDTH}px` }}
      className="fixed z-50 flex flex-col gap-3 rounded-[10px] border border-border bg-popover p-4 text-popover-foreground shadow-lg"
    >
      {/* Header: title + page reference + close */}
      <div className="flex items-center gap-2">
        <MessageCircle className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="text-sm font-semibold text-foreground">
          {mode === 'new'
            ? t('pdfAnnotations.composer.newTitle')
            : t('pdfAnnotations.composer.editTitle')}
        </span>
        <span className="text-[13px] text-muted-foreground">
          · {t('pdfAnnotations.popover.pageNumber', { page })}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onCancel}
          aria-label={t('pdfAnnotations.composer.cancel')}
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Multiline draft input */}
      <textarea
        ref={textareaRef}
        data-testid="pdf-comment-textarea"
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t('pdfAnnotations.composer.placeholder')}
        rows={3}
        disabled={saving}
        className={cn(
          'min-h-[84px] w-full resize-none rounded-md border bg-background px-2.5 py-2 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-foreground/70',
          error ? 'border-destructive' : 'border-input'
        )}
      />

      {/* Paper H5 State 1: preserve draft + offer Copy text and Try again on failure */}
      {error && (
        <div
          role="alert"
          data-testid="pdf-comment-error"
          className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-xs"
        >
          <div className="flex items-start gap-1.5 text-destructive">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t('pdfAnnotations.composer.saveFailedTitle')}</p>
              <p className="mt-0.5 text-muted-foreground">
                {error || t('pdfAnnotations.composer.saveFailedHint')}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="pdf-comment-copy-draft-btn"
              onClick={onCopyDraft}
              className="h-7 gap-1.5 px-2.5 text-xs"
            >
              <Copy className="h-3.5 w-3.5" />
              {t('pdfAnnotations.composer.copyDraft')}
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="pdf-comment-retry-btn"
              disabled={saving}
              onClick={onSubmit}
              className="h-7 px-2.5 text-xs"
            >
              {t('pdfAnnotations.composer.tryAgain')}
            </Button>
          </div>
        </div>
      )}

      {/* Footer: shortcut hint + Cancel + Commit */}
      <div className="flex items-center gap-2">
        <span className="font-mono text-xs text-muted-foreground">
          {isMac
            ? t('pdfAnnotations.composer.shortcutMac')
            : t('pdfAnnotations.composer.shortcutOther')}
        </span>
        <div className="flex-1" />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          data-testid="pdf-comment-cancel-btn"
          onClick={onCancel}
          disabled={saving}
          className="h-8 px-3 text-[13px]"
        >
          {t('pdfAnnotations.composer.cancel')}
        </Button>
        <Button
          type="button"
          size="sm"
          data-testid="pdf-comment-submit-btn"
          onClick={onSubmit}
          disabled={!canSubmit}
          className="h-8 bg-[var(--tint)] px-3 text-[13px] font-medium text-[var(--tint-foreground)] hover:bg-[var(--tint-hover)]"
        >
          {mode === 'new'
            ? t('pdfAnnotations.composer.submitNew')
            : t('pdfAnnotations.composer.submitEdit')}
        </Button>
      </div>

      {/* Paper H3: separate comment deletion without touching the highlight */}
      {mode === 'edit' && hasSavedComment && onDeleteComment && (
        <div className="border-t border-border pt-2">
          <button
            type="button"
            data-testid="pdf-comment-delete-btn"
            disabled={saving}
            onClick={onDeleteComment}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t('pdfAnnotations.composer.deleteComment')}</span>
          </button>
        </div>
      )}
    </div>
  )
}
