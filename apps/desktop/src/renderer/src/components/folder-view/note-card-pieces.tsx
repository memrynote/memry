/**
 * Shared presentational pieces for the non-table folder views (list / gallery).
 * Kept tiny and dependency-free so the views render notes consistently.
 */

import { observeElementRect, type Rect, type Virtualizer } from '@tanstack/react-virtual'
import { useT } from '@memry/i18n/renderer'
import { PageInboxIcon, PageTasksIcon } from '@/lib/icons/page-icons'
import { cn } from '@/lib/utils'
import { getActiveLocale } from '@/lib/active-locale'
import type { NoteWithProperties } from '@memry/contracts/folder-view-api'
import type { Tag } from '@/components/note/tags-row/TagChip'

const MAX_INTL_CACHE_SIZE = 16
const numberFormatterCache = new Map<string, Intl.NumberFormat>()
const shortDateFormatterCache = new Map<string, Intl.DateTimeFormat>()

function getNumberFormatter(locale: string): Intl.NumberFormat {
  let formatter = numberFormatterCache.get(locale)
  if (!formatter) {
    if (numberFormatterCache.size >= MAX_INTL_CACHE_SIZE) numberFormatterCache.clear()
    formatter = new Intl.NumberFormat(locale)
    numberFormatterCache.set(locale, formatter)
  }
  return formatter
}

function getShortDateFormatter(locale: string): Intl.DateTimeFormat {
  let formatter = shortDateFormatterCache.get(locale)
  if (!formatter) {
    if (shortDateFormatterCache.size >= MAX_INTL_CACHE_SIZE) shortDateFormatterCache.clear()
    formatter = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
    shortDateFormatterCache.set(locale, formatter)
  }
  return formatter
}

export const VIRTUAL_FALLBACK_RECT: Rect = { width: 900, height: 720 }

/**
 * Wraps TanStack Virtual's `observeElementRect` so zero-height containers
 * (jsdom tests without layout or first-paint before layout settles) render a
 * single bounded viewport instead of an empty list, while any measured
 * non-zero container uses its exact DOM rect.
 */
export function observeElementRectWithFallback<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): (() => void) | undefined {
  return observeElementRect(instance, (rect) => {
    cb(rect.height > 0 ? rect : VIRTUAL_FALLBACK_RECT)
  })
}

export function findNoteIdFromTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  return target.closest('[data-note-id]')?.getAttribute('data-note-id') ?? null
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest('input, textarea, [contenteditable="true"], [contenteditable=""]') !== null
}

export function findRowIdFromTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  return target.closest('[data-row-id]')?.getAttribute('data-row-id') ?? null
}

export function findRowElementById(
  container: HTMLElement | null,
  rowId: string
): HTMLElement | null {
  if (!container) return null
  for (const el of container.querySelectorAll('[data-row-id]')) {
    if (el.getAttribute('data-row-id') === rowId && el instanceof HTMLElement) {
      return el
    }
  }
  return null
}

export function focusNoteElement(container: HTMLElement | null, noteId: string): boolean {
  if (!container) return false
  for (const el of container.querySelectorAll('[data-note-id]')) {
    if (el.getAttribute('data-note-id') === noteId && el instanceof HTMLElement) {
      el.focus({ preventScroll: true })
      return true
    }
  }
  return false
}

/** Locale-aware number formatting using a cached Intl.NumberFormat. */
export function formatNumber(value: number): string {
  return getNumberFormatter(getActiveLocale()).format(value)
}

/** Locale-aware compact word count ("1,234w" / "1.234w") using a cached Intl.NumberFormat. */
export function formatWordCount(wordCount: number): string {
  return `${formatNumber(wordCount)}w`
}

/** Color + icon for a tag, keyed by lowercased tag name. */
export interface TagMeta {
  color: string
  icon: string | null
}

export type TagMetaMap = Map<string, TagMeta>

/**
 * Build the shared {@link Tag} model that {@link TagChip} renders, from a bare
 * folder-view tag string and its metadata. Keeps tag pills identical to the
 * sidebar / note tags (same colors + icon) everywhere in the app.
 */
export function toTagChip(tag: string, meta?: TagMeta): Tag {
  return { id: tag, name: tag, color: meta?.color ?? '', icon: meta?.icon ?? null }
}

// Theme-aware pastel cover backgrounds (mapped from --card-* tokens in base.css).
const PASTELS = [
  'bg-card-sage',
  'bg-card-lavender',
  'bg-card-rose',
  'bg-card-sand',
  'bg-card-grey'
] as const

/** Deterministically pick a pastel cover for a card based on a stable seed. */
export function pastelFor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return PASTELS[h % PASTELS.length]
}

export interface NoteCardKindIconProps {
  kind: NoteWithProperties['kind']
  className?: string
}

/**
 * Small kind indicator for list/gallery cards. Folder views only ever contain
 * notes, so absent kind (and the explicit 'note' kind) renders nothing — a
 * plain note needs no disambiguation. Only tag scope mixes in tasks and inbox
 * items, so only those two kinds get an icon.
 */
export function NoteCardKindIcon({
  kind,
  className
}: NoteCardKindIconProps): React.JSX.Element | null {
  const { t: tPhaseF } = useT('notes')

  if (!kind || kind === 'note') return null

  const Icon = kind === 'task' ? PageTasksIcon : PageInboxIcon
  const label = tPhaseF(
    `phaseF.componentsFolderViewFolderTableView.kind.${kind.charAt(0).toUpperCase()}${kind.slice(1)}`
  )

  return (
    <Icon
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- role=img labels an SVG icon component; no <img> applies
      role="img"
      aria-label={label}
      data-testid={`kind-icon-${kind}`}
      className={cn('size-3 shrink-0 text-muted-foreground/70', className)}
    />
  )
}

/** Compact relative timestamp ("2h ago" / "Jun 16") for card + row metadata. */
export function formatRelative(iso: string): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const diff = Date.now() - t
  const m = Math.floor(diff / 60000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d ago`
  return getShortDateFormatter(getActiveLocale()).format(t)
}
