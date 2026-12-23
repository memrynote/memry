import { memo } from 'react'
import { splitWikiTarget } from '@memry/shared/wiki-target'
import { createPortal } from 'react-dom'
import type { WikiLinkPreview } from '@/services/notes-service'
import { getTagColors, tagLabelColor, withAlpha } from '../tags-row/tag-colors'
import { formatDate } from '@/lib/format-date'
import { useDateFormat } from '@/hooks/use-date-format'
import { BookOpen, FileText } from '@/lib/icons'
import { isJournalDay } from '@/lib/journal-link-days'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { useT } from '@memry/i18n/renderer'
import { ObjectPreviewBody } from '@/features/tag-fields/object-preview-card'
import { useObjectIdentity } from '@/features/tag-fields/use-tag-schemas'

interface WikiLinkPreviewCardProps {
  preview: WikiLinkPreview | null
  /** Set instead of `preview` for a link that resolves to nothing (#1716). */
  missingTarget?: string | null
  position: { top: number; left: number; placement: 'above' | 'below' }
  onMouseEnter: () => void
  onMouseLeave: () => void
  onTagClick?: (name: string, color: string) => void
  onNoteClick?: (title: string) => void
}

export const WikiLinkPreviewCard = memo(function WikiLinkPreviewCard({
  preview,
  missingTarget,
  position,
  onMouseEnter,
  onMouseLeave,
  onTagClick,
  onNoteClick
}: WikiLinkPreviewCardProps) {
  const dateFormat = useDateFormat()
  const { t } = useT('notes')
  const identity = useObjectIdentity(preview?.id)

  if (preview && identity && !preview.emoji) {
    return createPortal(
      <div
        data-wiki-link-preview=""
        className="fixed z-50 w-[304px] rounded-[10px] border border-border/40 bg-popover shadow-[var(--shadow-dropdown)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 duration-150"
        style={{
          top: position.top,
          left: position.left,
          transformOrigin: position.placement === 'below' ? 'top left' : 'bottom left',
          color: 'var(--text-primary)'
        }}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        {preview.matchedName && (
          <p className="truncate px-3.5 pt-3 text-[11px]/3.5 text-text-tertiary">
            {t('names.previewVia', { name: preview.matchedName, title: preview.title })}
          </p>
        )}
        <ObjectPreviewBody
          noteId={preview.id}
          title={preview.title}
          look={identity}
          onOpen={() => onNoteClick?.(preview.title)}
        />
      </div>,
      document.body
    )
  }

  if (!preview) {
    if (!missingTarget) return null
    // The not-found card: one clickable line. The click goes through the same
    // internal-link handler the chip itself does, which opens the
    // create-confirm dialog, or the day for a journal day nobody wrote yet.
    const day = splitWikiTarget(missingTarget).note
    const unwrittenDay = isJournalDay(day)
    const Icon = unwrittenDay ? BookOpen : FileText
    return createPortal(
      <div
        data-wiki-link-preview=""
        className="fixed z-50 w-[280px] rounded-[10px] border border-border/40 bg-popover shadow-[var(--shadow-dropdown)] animate-in fade-in-0 zoom-in-95 duration-150"
        style={{
          top: position.top,
          left: position.left,
          transformOrigin: position.placement === 'below' ? 'top left' : 'bottom left',
          color: 'var(--text-primary)'
        }}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        <button
          type="button"
          onClick={() => onNoteClick?.(missingTarget)}
          className="flex w-full items-center gap-1.5 py-3 px-3.5 text-start cursor-pointer rounded-[10px] transition-colors duration-150 hover:bg-[var(--surface-active)]"
        >
          <Icon className="size-3.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
          <span className="text-xs/[18px]" style={{ color: 'var(--text-tertiary)' }}>
            {unwrittenDay
              ? t('wikiLinkPreview.journalUnwritten', { date: day })
              : t('wikiLinkPreview.notFound', { title: missingTarget })}
          </span>
        </button>
      </div>,
      document.body
    )
  }

  return createPortal(
    <div
      data-wiki-link-preview=""
      className="fixed z-50 w-[280px] rounded-[10px] border border-border/40 bg-popover shadow-[var(--shadow-dropdown)] animate-in fade-in-0 zoom-in-95 duration-150"
      style={{
        top: position.top,
        left: position.left,
        transformOrigin: position.placement === 'below' ? 'top left' : 'bottom left',
        color: 'var(--text-primary)'
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="flex flex-col gap-1.5 py-3 px-3.5">
        {preview.matchedName && (
          <p className="truncate text-[11px]/3.5 text-text-tertiary">
            {t('names.previewVia', { name: preview.matchedName, title: preview.title })}
          </p>
        )}
        {/* Title + Snippet — clickable to open note */}
        <button
          type="button"
          onClick={() => onNoteClick?.(preview.title)}
          className="flex flex-col gap-1.5 text-start cursor-pointer rounded-md -mx-1 px-1 -my-0.5 py-0.5 transition-colors duration-150 hover:bg-[var(--surface-active)]"
        >
          <div className="flex items-center gap-1.5">
            {preview.emoji ? (
              <NoteIconDisplay
                value={preview.emoji}
                badge
                iconColor={preview.iconColor}
                badgeClassName="size-[18px] rounded-[5px] text-[11px]"
              />
            ) : (
              <FileText className="size-3.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
            )}
            <span className="font-semibold text-[13px]/4 truncate text-text-bright">
              {preview.title}
            </span>
          </div>

          {preview.snippet && (
            <p className="text-xs/[18px] line-clamp-3" style={{ color: 'var(--text-tertiary)' }}>
              {preview.snippet}
            </p>
          )}
        </button>

        {/* Tags */}
        {preview.tags.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            {preview.tags.map((tag) => {
              const colors = getTagColors(tag.color, tag.name)
              return (
                <button
                  key={tag.name}
                  type="button"
                  onClick={() => onTagClick?.(tag.name, tag.color)}
                  className="inline-flex items-center rounded-[10px] py-0.5 px-2 text-[11px]/3.5 font-medium cursor-pointer transition-opacity duration-150 hover:opacity-80"
                  style={{
                    backgroundColor: withAlpha(colors.text, 0.12),
                    color: tagLabelColor(colors.text)
                  }}
                >
                  {tag.name}
                </button>
              )
            })}
          </div>
        )}

        {/* Date — always bottom-right */}
        <div className="flex justify-end">
          <span className="text-[11px]/3.5" style={{ color: 'var(--text-tertiary)' }}>
            {formatDate(new Date(preview.createdAt), dateFormat)}
          </span>
        </div>
      </div>
    </div>,
    document.body
  )
})
