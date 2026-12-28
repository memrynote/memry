/**
 * Reminder & Calendar Event Alert Notifications Hook
 *
 * Listens for reminder due/repeat events and calendar event alert events,
 * showing in-app toast notifications with quick actions (View, Snooze, Dismiss).
 * Also handles desktop notification click events for both reminders and
 * calendar events.
 *
 * @module hooks/use-reminder-notifications
 */

import { createElement, useEffect, useCallback, useRef } from 'react'
import { createLogger } from '@/lib/logger'
import { toast } from 'sonner'
import { useTabActions } from '@/contexts/tabs'
import { useT } from '@memry/i18n/renderer'
import { useSnoozeReminder } from '@/hooks/use-reminders'
import { buildReminderTargetTab } from '@/lib/open-reminder-target'
import { formatTaskDue } from '@/lib/format-task-due'
import { CalendarAlertToastBody } from '@/components/calendar/calendar-alert-toast'
import { toLocalDateKey } from '@/components/calendar/date-utils'
import {
  calendarService,
  onCalendarEventAlertClicked,
  onCalendarEventAlertDue,
  type CalendarEventAlertClickedEvent,
  type CalendarEventAlertDueEvent,
  type CalendarEventAlertView
} from '@/services/calendar-service'
import {
  onReminderClicked,
  onReminderDue,
  type ReminderWithTarget
} from '@/services/reminder-service'

const log = createLogger('Hook:ReminderNotifications')

const REMINDER_QUICK_SNOOZE_MS = 15 * 60_000
const CALENDAR_ALERT_QUICK_SNOOZE_MS = 10 * 60_000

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

function formatCalendarAlertTiming(
  alert: CalendarEventAlertView,
  calT: (key: string, params?: Record<string, unknown>) => string
): string {
  const minutes = alert.minutesBefore
  if (minutes <= 0) return calT('alert.startingNow')
  if (minutes % 1440 === 0) return calT('alert.startsInDays', { days: minutes / 1440 })
  if (minutes % 60 === 0) return calT('alert.startsInHours', { hours: minutes / 60 })
  return calT('alert.startsInMinutes', { minutes })
}

// ============================================================================
// Hook
// ============================================================================

/**
 * Hook that listens for reminder and calendar event alert events and shows notifications.
 * Should be used once at the app level.
 */
export function useReminderNotifications(): void {
  const { openTab } = useTabActions()
  const { t } = useT('common')
  // The reminder target fallbacks live in the inbox namespace, beside the other
  // reminder strings the detail panel and the reminder list already use.
  const { t: inboxT } = useT('inbox')
  const { t: calT } = useT('calendar')
  const snoozeMutation = useSnoozeReminder()

  // Navigate to reminder target.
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

      if (!tab) {
        log.warn(`Reminder ${reminder.id} has an unusable target: ${reminder.targetId}`)
        toast.error(inboxT('reminder.dataUnavailable'))
        return
      }

      openTab(tab)
    },
    [openTab, inboxT]
  )

  const navigateToCalendarEvent = useCallback(
    (eventId: string, startAt: string) => {
      openTab({
        type: 'calendar',
        title: calT('view.week'),
        icon: 'calendar',
        path: '/calendar',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: {
          focusCalendarEventId: eventId,
          focusDate: toLocalDateKey(startAt),
          focusedAt: Date.now()
        }
      })
    },
    [openTab, calT]
  )

  // Show toast notification for a reminder (with View and quick Snooze 15m)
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

      toast(title, {
        id: `reminder-${reminder.id}`,
        description,
        duration: 10000,
        action: {
          label: t('toast.reminderView'),
          onClick: () => navigateToTarget(reminder)
        },
        cancel: {
          label: t('toast.reminderSnooze15m'),
          onClick: () => {
            const snoozeUntil = new Date(Date.now() + REMINDER_QUICK_SNOOZE_MS).toISOString()
            snoozeMutation.mutate({ id: reminder.id, snoozeUntil })
          }
        }
      })
    },
    [navigateToTarget, snoozeMutation, inboxT, t]
  )

  const showCalendarAlertToast = useCallback(
    (alert: CalendarEventAlertView) => {
      const timing = formatCalendarAlertTiming(alert, calT)
      const subtitle = [timing, alert.location].filter(Boolean).join(' · ')
      const toastId = `calendar-alert-${alert.alertKey}`

      toast(alert.title, {
        id: toastId,
        duration: 15000,
        description: createElement(CalendarAlertToastBody, {
          subtitle,
          snoozeLabel: calT('alert.snooze'),
          dismissLabel: calT('alert.dismiss'),
          onSnooze: () => {
            const until = Date.now() + CALENDAR_ALERT_QUICK_SNOOZE_MS
            void calendarService
              .snoozeEventAlert(alert.alertKey, until)
              .catch((error: unknown) => log.warn('Failed to snooze calendar alert', error))
            toast.dismiss(toastId)
          },
          onDismiss: () => {
            void calendarService
              .dismissEventAlert(alert.alertKey)
              .catch((error: unknown) => log.warn('Failed to dismiss calendar alert', error))
            toast.dismiss(toastId)
          }
        }),
        action: {
          label: calT('alert.view'),
          onClick: () => navigateToCalendarEvent(alert.eventId, alert.startAt)
        }
      })
    },
    [calT, navigateToCalendarEvent]
  )

  // The subscriptions read the latest callbacks through a ref, so a re-render
  // never resubscribes and drops a due event whose read-back is still in flight.
  const latest = useRef({
    showReminderToast,
    showCalendarAlertToast,
    navigateToTarget,
    navigateToCalendarEvent,
    t
  })
  useEffect(() => {
    latest.current = {
      showReminderToast,
      showCalendarAlertToast,
      navigateToTarget,
      navigateToCalendarEvent,
      t
    }
  })

  // Handle reminder due & repeat events
  useEffect(() => {
    const unsubscribeDue = onReminderDue((event: ReminderDueEvent) => {
      const { showReminderToast: show, t: translate } = latest.current
      log.info(`${event.count} reminder(s) due`)

      const remindersToShow = event.reminders.slice(0, 5)
      for (const reminder of remindersToShow) {
        show(reminder)
      }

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

  // Handle desktop notification click events for reminders
  useEffect(() => {
    const unsubscribeClicked = onReminderClicked((event: ReminderClickedEvent) => {
      log.info(`Desktop notification clicked for reminder ${event.reminder.id}`)
      latest.current.navigateToTarget(event.reminder)
    })

    return () => {
      unsubscribeClicked()
    }
  }, [])

  // Handle calendar event alert due/repeat events
  useEffect(() => {
    const unsubscribeDue = onCalendarEventAlertDue((event: CalendarEventAlertDueEvent) => {
      const { showCalendarAlertToast: show } = latest.current
      for (const alert of event.alerts.slice(0, 5)) {
        show(alert)
      }
    })

    return () => {
      unsubscribeDue()
    }
  }, [])

  // Handle calendar event alert desktop notification click events
  useEffect(() => {
    const unsubscribeClicked = onCalendarEventAlertClicked(
      (event: CalendarEventAlertClickedEvent) => {
        log.info(`Desktop notification clicked for calendar event ${event.eventId}`)
        latest.current.navigateToCalendarEvent(event.eventId, event.startAt)
      }
    )

    return () => {
      unsubscribeClicked()
    }
  }, [])
}

export default useReminderNotifications
