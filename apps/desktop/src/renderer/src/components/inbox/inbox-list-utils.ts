import type { InboxItemListItem } from '@/types'
import { getActiveLocale } from '@/lib/active-locale'

type InboxItem = InboxItemListItem

const MAX_SHORT_DATE_FORMATTERS = 16
const shortDateFormatterCache = new Map<string, Intl.DateTimeFormat>()

/** Locale-aware short month+day label (e.g. "Oct 5") backed by a bounded Intl cache. */
export function formatShortMonthDay(date: Date | string): string {
  const d = date instanceof Date ? date : new Date(date)
  const locale = getActiveLocale()
  let formatter = shortDateFormatterCache.get(locale)
  if (!formatter) {
    if (shortDateFormatterCache.size >= MAX_SHORT_DATE_FORMATTERS) {
      shortDateFormatterCache.clear()
    }
    formatter = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
    shortDateFormatterCache.set(locale, formatter)
  }
  return formatter.format(d)
}

/**
 * Reminders show metadata.targetTitle rather than their own title, and note
 * titles derive from the body's first line — renaming either from the row
 * would appear to do nothing.
 */
export function canRenameInboxItem(item: Pick<InboxItem, 'type'>): boolean {
  return item.type !== 'reminder' && item.type !== 'note'
}

/** Strip light markdown/markup and collapse whitespace for a one-glance preview. */
function normalizePreview(raw: string | null | undefined): string | null {
  if (!raw) return null
  const text = raw
    .replace(/<!--[\s\S]*?-->/g, ' ') // html comments (e.g. memry block markers)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> label
    .replace(/[#>*_`~]+/g, ' ') // md heading/quote/emphasis markers
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > 0 ? text : null
}

/**
 * Fast O(1) check used by virtualizer size estimation before row measurement;
 * avoids running preview markdown regexes across off-screen rows.
 */
export function hasRawInboxItemPreview(item: InboxItem): boolean {
  const raw =
    item.type === 'voice' ? (item.transcription ?? item.content) : (item.excerpt ?? item.content)
  return Boolean(raw && raw.trim().length > 0)
}

/**
 * Preview text for the comfortable (two-line) row: transcription for voice,
 * excerpt for link/clip, else the captured content. Null when there's nothing
 * worth showing — the row stays single-line in that case.
 */
export function getInboxItemPreview(item: InboxItem): string | null {
  const raw =
    item.type === 'voice' ? (item.transcription ?? item.content) : (item.excerpt ?? item.content)
  return normalizePreview(raw)
}

/**
 * Focuses an inbox row element matching `itemId` without selector string
 * interpolation (CodeQL-safe).
 */
export function focusInboxItemElement(container: HTMLElement | null, itemId: string): boolean {
  if (!container) return false
  for (const el of container.querySelectorAll('[data-item-id]')) {
    if (el.getAttribute('data-item-id') === itemId && el instanceof HTMLElement) {
      el.focus({ preventScroll: true })
      return true
    }
  }
  return false
}

/**
 * True when moving DOM focus to a list row will not steal focus from an input,
 * dialog, or external widget outside the list.
 */
export function canManageInboxDomFocus(container: HTMLElement | null): boolean {
  const active = document.activeElement
  if (!active || active === document.body || active === document.documentElement) {
    return true
  }
  return Boolean(container?.contains(active))
}

/**
 * True when Space originated on a nested interactive control inside a row so
 * keyboard activation reaches that control instead of triggering row preview.
 */
export function isInteractiveSpaceTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(
      target.closest(
        'button, a, [role="button"], [role="checkbox"], [role="menuitem"], [role="option"]'
      )
    )
  )
}
