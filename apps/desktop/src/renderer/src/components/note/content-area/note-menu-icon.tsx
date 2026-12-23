import type { ReactNode } from 'react'
import { FileText } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { NoteIconDisplay } from '@/lib/render-note-icon'

/**
 * The icon in front of a note in a suggestion menu (`@`, `[[`, portals): the
 * note's own icon (emoji, library icon or custom image) when it has one, the
 * generic note glyph otherwise. One box size, so rows line up either way.
 */
export function NoteMenuIcon({
  icon,
  iconColor,
  className
}: {
  icon?: string | null
  iconColor?: string | null
  className?: string
}): ReactNode {
  const box = cn('size-[18px] shrink-0', className)
  if (icon) {
    return (
      <NoteIconDisplay
        value={icon}
        badge
        iconColor={iconColor}
        badgeClassName={cn('size-[18px] rounded-[5px] text-[11px]', className)}
      />
    )
  }
  return <FileText className={cn(box, 'text-text-secondary')} aria-hidden />
}
