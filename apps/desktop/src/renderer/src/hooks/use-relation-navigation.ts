import { useCallback } from 'react'
import { useTabActions } from '@/contexts/tabs'
import { useT } from '@memry/i18n/renderer'
import { toLocalDateKey } from '@/components/calendar/date-utils'
import { buildMemryHref, tabFromMemryHref } from '@/lib/memry-links'
import type { ResolvedRelationRef } from '@memry/contracts/properties-api'
import { isJournalDay } from '@/lib/journal-link-days'

/**
 * A relation to a journal day nobody has written yet. Its URI carries the
 * date, which is the day's whole identity, so it is a ghost chip that still
 * opens the day rather than a dangling one.
 */
export function isUnwrittenJournalDay(ref: ResolvedRelationRef): boolean {
  return ref.targetType === 'journal' && !ref.exists && isJournalDay(ref.targetId)
}

/**
 * The calendar's `anchorDate` is a local `YYYY-MM-DD` string, not an instant:
 * `parseLocalDate` splits it on `-` and feeds the parts to `new Date(y, m, d)`.
 * Handing it a full ISO timestamp yields `Number('30T12:00:00.000Z')` → NaN →
 * an Invalid Date, and the range memo then throws `RangeError: Invalid time
 * value`, taking the whole calendar tab down with it.
 *
 * `toLocalDateKey` converts through a real Date, so an event late in the day
 * lands on the local day the user sees it on rather than its UTC day.
 * Returns null for a missing or unparseable instant, in which case the caller
 * omits `focusDate` — the calendar then opens unfocused instead of crashing.
 */
function toCalendarFocusDate(startAt: string | undefined): string | null {
  if (!startAt) return null
  const parsed = new Date(startAt)
  if (Number.isNaN(parsed.getTime())) return null
  return toLocalDateKey(startAt)
}

/**
 * Opens the target a relation chip points at. Shared by every surface that
 * renders relation chips (the note/journal property row and the folder-view
 * cell) so all of them navigate identically.
 *
 * Each kind rides a viewState contract the destination page already honours;
 * nothing new is introduced here:
 *
 * - note/file — a note or file tab, keyed by entityId so `openTab` dedups.
 * - task      — the tasks tab reads `openTaskId` (detail drawer) and
 *               `selectedProjectId` (scopes the list), the same pair
 *               `journal-day-panel` already sends.
 * - event / external-event — the calendar reads `focusCalendarEventId`, `focusDate` and
 *               `focusedAt`. All three are required: its first effect needs the
 *               date to switch to day view and move the range, because its
 *               second effect can only find the event once the range that
 *               contains it has loaded. `focusedAt` is the re-trigger token —
 *               without a fresh one, a second click on the same event is a
 *               no-op, since both effects short-circuit on the consumed token.
 *
 * - canvas/journal — delegated to the shared `memry://` grammar in
 *               `memry-links`, which is already the one place that knows how a
 *               canvas tab and a journal day open. Relations deliberately do
 *               not mint a second scheme for the same two destinations.
 *
 * A dangling ref (`exists: false`) has nothing to open and is ignored, except
 * an unwritten journal day, which opens the empty day.
 */
export function useRelationNavigation(): (ref: ResolvedRelationRef) => void {
  const { openTab } = useTabActions()
  const { t } = useT('common')

  return useCallback(
    (ref: ResolvedRelationRef) => {
      if (!ref.exists && !isUnwrittenJournalDay(ref)) return

      const base = {
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      } as const

      if (ref.targetType === 'note') {
        // Files are note rows discriminated by fileType; markdown has none set.
        const isFile = Boolean(ref.fileType)
        openTab({
          ...base,
          type: isFile ? 'file' : 'note',
          title: ref.title,
          icon: isFile ? 'file' : 'file-text',
          path: isFile ? `/file/${ref.targetId}` : `/notes/${ref.targetId}`,
          entityId: ref.targetId,
          ...(ref.emoji ? { emoji: ref.emoji } : {})
        })
        return
      }

      if (ref.targetType === 'task') {
        openTab({
          ...base,
          type: 'tasks',
          title: t('phaseF.componentsTabsNewTabMenu.tasks'),
          icon: 'list-checks',
          path: '/tasks',
          viewState: {
            openTaskId: ref.targetId,
            // A task with no project leaves the list filter alone rather than
            // scoping it to nothing.
            ...(ref.projectId ? { selectedProjectId: ref.projectId } : {})
          }
        })
        return
      }

      if (ref.targetType === 'canvas' || ref.targetType === 'journal') {
        const href = buildMemryHref({ kind: ref.targetType, id: ref.targetId })
        const tab = href
          ? tabFromMemryHref(href, { title: ref.title || undefined, now: Date.now() })
          : null
        if (tab) openTab(tab)
        return
      }

      const focusDate = toCalendarFocusDate(ref.startAt)
      openTab({
        ...base,
        type: 'calendar',
        title: t('phaseF.componentsTabsNewTabMenu.calendar'),
        icon: 'calendar',
        path: '/calendar',
        viewState: {
          focusCalendarEventId: ref.calendarItemId ?? ref.targetId,
          ...(focusDate ? { focusDate } : {}),
          focusedAt: Date.now()
        }
      })
    },
    [openTab, t]
  )
}
