/**
 * Reminder Notifications Hook
 *
 * Listens for reminder due events and shows in-app toast notifications
 * with snooze options. Also handles desktop notification click events.
 *
 * T232: In-app toast notification for due reminders
 * T233: Snooze options in notification
 *
 * @module hooks/use-reminder-notifications
 */

import { useEffect, useCallback, useRef } from 'react'
import { createLogger } from '@/lib/logger'
import { toast } from 'sonner'
import { useTabs } from '@/contexts/tabs'
import { useT } from '@memry/i18n/renderer'
import { useDismissReminder } from '@/hooks/use-reminders'
import { buildReminderTargetTab } from '@/lib/open-reminder-target'
import { formatTaskDue } from '@/lib/format-task-due'
import {
  onReminderClicked,
  onReminderDue,
  type ReminderWithTarget
} from '@/services/reminder-service'

const log = createLogger('Hook:ReminderNotifications')

// ============================================================================
// Types
// ============================================================================

interface ReminderDueEvent {
  reminders: ReminderWithTarget[]
  count: number
}

interface ReminderClickedEvent {
  reminder: ReminderWithTarget
}

// ============================================================================
// Hook
// ============================================================================

/**
 * Hook that listens for reminder events and shows notifications.
 * Should be used once at the app level.
 */
export function useReminderNotifications(): void {
  const { openTab } = useTabs()
  const { t } = useT('common')
  // The reminder target fallbacks live in the inbox namespace, beside the other
  // reminder strings the detail panel and the reminder list already use.
  const { t: inboxT } = useT('inbox')
  const dismissMutation = useDismissReminder()

  // Navigate to reminder target.
  //
  // Deliberately the SAME builder the inbox reminder detail and the reminder
  // list use. This path used to carry its own switch, which opened a journal as
  // `path: '/journal?date=<date>'` with no `viewState` — the journal page reads
  // the day off `viewState.date` and ignores the query, and the singleton-tab
  // dedup matches on `path`, so clicking a due journal reminder focused the
  // open journal tab and left it on today (#2071). It also had no `task` case
  // at all, so a due task reminder's "View" did nothing.
  const navigateToTarget = useCallback(
    (reminder: ReminderWithTarget) => {
      const tab = buildReminderTargetTab({
        targetType: reminder.targetType,
        targetId: reminder.targetId,
        targetTitle: reminder.targetTitle,
        projectId: reminder.projectId ?? undefined,
        anchorId: reminder.anchorId ?? undefined,
        highlightStart: reminder.highlightStart ?? undefined,
        highlightEnd: reminder.highlightEnd ?? undefined,
        highlightText: reminder.highlightText ?? undefined,
        fallbacks: {
          note: inboxT('reminder.noteFallback'),
          journal: inboxT('reminder.journalFallback'),
          task: inboxT('reminder.taskFallback')
        }
      })

      // A journal reminder whose stored date is unusable has no day to open.
      // Say so rather than dropping the user on today's entry.
      if (!tab) {
        log.warn(`Reminder ${reminder.id} has an unusable target: ${reminder.targetId}`)
        toast.error(inboxT('reminder.dataUnavailable'))
        return
      }

      openTab(tab)
    },
    [openTab, inboxT]
  )

  // Show toast notification for a reminder
  const showReminderToast = useCallback(
    (reminder: ReminderWithTarget) => {
      // The item's own name leads, so the toast says which task or note it is
      // about even when the reminder carries a title of its own (#7200).
      const title = reminder.targetTitle || reminder.title || 'Reminder'
      const reminderTitle = reminder.title && reminder.title !== title ? reminder.title : null

      let detail = ''
      if (reminder.targetType === 'highlight' && reminder.highlightText) {
        detail = `"${reminder.highlightText.slice(0, 80)}${reminder.highlightText.length > 80 ? '...' : ''}"`
      } else if (reminder.note) {
        detail = reminder.note
      }

      // A task adds its due date and project, so the toast says when it is due
      // and where it lives (#7200).
      let due = ''
      if (reminder.targetDueDate) {
        const formatted = formatTaskDue({
          dueDate: reminder.targetDueDate,
          dueTime: reminder.targetDueTime
        })
        due = formatted.isOverdue
          ? formatted.label
          : inboxT('reminder.due', { date: formatted.label })
      }

      let description = [due, reminder.projectName, reminderTitle, detail]
        .filter(Boolean)
        .join(' · ')
      if (!description) {
        const typeLabels: Record<string, string> = {
          note: 'Note reminder',
          journal: 'Journal reminder',
          highlight: 'Highlight reminder',
          note_date: 'Note reminder',
          task: 'Task reminder'
        }
        description = typeLabels[reminder.targetType] || 'Reminder due'
      }

      // Simple toast with View and Dismiss options
      toast(title, {
        description,
        duration: 10000,
        action: {
          label: 'View',
          onClick: () => navigateToTarget(reminder)
        },
        cancel: {
          label: 'Dismiss',
          onClick: () => dismissMutation.mutate(reminder.id)
        }
      })
    },
    [navigateToTarget, dismissMutation, inboxT]
  )

  // The subscriptions read the latest callbacks through a ref, so a re-render (a new
  // `dismissMutation` every time) never resubscribes and drops a due event whose
  // read-back is still in flight.
  const latest = useRef({ showReminderToast, navigateToTarget, t })
  useEffect(() => {
    latest.current = { showReminderToast, navigateToTarget, t }
  })

  // Handle reminder due events
  useEffect(() => {
    const unsubscribeDue = onReminderDue((event: ReminderDueEvent) => {
      const { showReminderToast: show, t: translate } = latest.current
      log.info(`${event.count} reminder(s) due`)

      // Show toast for each due reminder (limit to avoid toast spam)
      const remindersToShow = event.reminders.slice(0, 5)
      for (const reminder of remindersToShow) {
        show(reminder)
      }

      // If there are more than 5, show a summary
      if (event.count > 5) {
        toast.info(translate('toast.moreRemindersDue', { count: event.count - 5 }), {
          description: translate('toast.moreRemindersDueHint')
        })
      }
    })

    return () => {
      unsubscribeDue()
    }
  }, [])

  // Handle desktop notification click events (navigate to target)
  useEffect(() => {
    const unsubscribeClicked = onReminderClicked((event: ReminderClickedEvent) => {
      log.info(`Desktop notification clicked for reminder ${event.reminder.id}`)
      latest.current.navigateToTarget(event.reminder)
    })

    return () => {
      unsubscribeClicked()
    }
  }, [])
}

export default useReminderNotifications
