/**
 * Reminder & Calendar Event Alert Notifications Hook
 *
 * Listens for reminder due/click events and calendar event alert due/click
 * events, showing in-app toasts with View, Snooze, and Dismiss actions.
 *
 * @module hooks/use-reminder-notifications
 */

import { createElement, useEffect, useCallback } from 'react'
import { createLogger } from '@/lib/logger'
import { toast } from 'sonner'
import { useTabs } from '@/contexts/tabs'
import { useT } from '@memry/i18n/renderer'
import { useDismissReminder, useSnoozeReminder } from '@/hooks/use-reminders'
import { buildReminderTargetTab } from '@/lib/open-reminder-target'
import { formatTaskDue } from '@/lib/format-task-due'
import { toLocalDateString } from '@/components/calendar/date-utils'
import { ReminderToastActions } from '@/components/reminders/reminder-toast-actions'
import type { ReminderWithTarget } from '@/services/reminder-service'
import type {
  CalendarEventAlert,
  CalendarEventAlertClickedEvent,
  CalendarEventAlertDueEvent
} from '@memry/contracts/calendar-api'

const log = createLogger('Hook:ReminderNotifications')

const REMINDER_SNOOZE_MS = 15 * 60_000
const CALENDAR_ALERT_SNOOZE_MS = 5 * 60_000

// ============================================================================
// Types
// ============================================================================

interface ReminderDueEvent {
  reminders: ReminderWithTarget[]
  count: number
  isRepeat?: boolean
}

interface ReminderClickedEvent {
  reminder: ReminderWithTarget
}

// ============================================================================
// Helpers
// ============================================================================

function formatCalendarAlertTiming(
  alert: CalendarEventAlert,
  tCalendar: ReturnType<typeof useT>['t']
): string {
  const startMs = Date.parse(alert.startAt)
  const diffMs = startMs - Date.now()

  if (alert.isAllDay) {
    if (diffMs <= 0) return tCalendar('alert.allDayToday')
    const remainingMinutes = Math.ceil(diffMs / 60_000)
    if (remainingMinutes >= 1440) {
      return tCalendar('alert.startsInDays', {
        days: Math.max(1, Math.round(remainingMinutes / 1440))
      })
    }
    if (remainingMinutes >= 60) {
      return tCalendar('alert.startsInHours', {
        hours: Math.max(1, Math.round(remainingMinutes / 60))
      })
    }
    return tCalendar('alert.allDayUpcoming')
  }

  if (diffMs <= 0) {
    return Math.abs(diffMs) < 60_000 ? tCalendar('alert.startingNow') : tCalendar('alert.started')
  }

  const remainingMinutes = Math.ceil(diffMs / 60_000)
  if (remainingMinutes >= 1440 && remainingMinutes % 1440 === 0) {
    return tCalendar('alert.startsInDays', { days: Math.round(remainingMinutes / 1440) })
  }
  if (remainingMinutes >= 60 && remainingMinutes % 60 === 0) {
    return tCalendar('alert.startsInHours', { hours: Math.round(remainingMinutes / 60) })
  }
  return tCalendar('alert.startsInMinutes', { minutes: Math.max(1, remainingMinutes) })
}

// ============================================================================
// Hook
// ============================================================================

/**
 * Hook that listens for reminder and calendar alert events and shows notifications.
 * Should be used once at the app level.
 */
export function useReminderNotifications(): void {
  const { openTab } = useTabs()
  const { t } = useT('common')
  const { t: inboxT } = useT('inbox')
  const { t: calendarT } = useT('calendar')
  const dismissMutation = useDismissReminder()
  const snoozeMutation = useSnoozeReminder()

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

  const navigateToCalendarAlert = useCallback(
    (alert: CalendarEventAlert) => {
      const parsed = new Date(alert.startAt)
      const focusDate = Number.isNaN(parsed.getTime())
        ? toLocalDateString(new Date())
        : toLocalDateString(parsed)

      openTab({
        type: 'calendar',
        title: t('toast.calendarTitle'),
        icon: 'calendar',
        path: '/calendar',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: {
          focusCalendarEventId: alert.eventId,
          focusDate,
          focusedAt: Date.now()
        }
      })
    },
    [openTab, t]
  )

  const showReminderToast = useCallback(
    (reminder: ReminderWithTarget) => {
      const title = reminder.targetTitle || reminder.title || t('toast.reminderFallbackTitle')
      const reminderTitle = reminder.title && reminder.title !== title ? reminder.title : null

      let detail = ''
      if (reminder.targetType === 'highlight' && reminder.highlightText) {
        detail = `"${reminder.highlightText.slice(0, 80)}${reminder.highlightText.length > 80 ? '...' : ''}"`
      } else if (reminder.note) {
        detail = reminder.note
      }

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
          note: t('toast.reminderTypeNote'),
          journal: t('toast.reminderTypeJournal'),
          highlight: t('toast.reminderTypeHighlight'),
          note_date: t('toast.reminderTypeNote'),
          task: t('toast.reminderTypeTask')
        }
        description = typeLabels[reminder.targetType] || t('toast.reminderTypeFallback')
      }

      const toastId = `reminder:${reminder.id}`
      toast(title, {
        id: toastId,
        description,
        duration: 10000,
        action: createElement(ReminderToastActions, {
          viewLabel: t('toast.reminderView'),
          snoozeLabel: t('toast.reminderSnooze15m'),
          dismissLabel: t('toast.reminderDismiss'),
          onView: () => {
            toast.dismiss(toastId)
            navigateToTarget(reminder)
          },
          onSnooze: () => {
            toast.dismiss(toastId)
            snoozeMutation.mutate({
              id: reminder.id,
              snoozeUntil: new Date(Date.now() + REMINDER_SNOOZE_MS).toISOString()
            })
          },
          onDismiss: () => {
            toast.dismiss(toastId)
            dismissMutation.mutate(reminder.id)
          }
        })
      })
    },
    [navigateToTarget, dismissMutation, snoozeMutation, inboxT, t]
  )

  const showCalendarAlertToast = useCallback(
    (alert: CalendarEventAlert) => {
      const timing = formatCalendarAlertTiming(alert, calendarT)
      const description = alert.location ? `${timing} · ${alert.location}` : timing
      const toastId = alert.alertKey

      toast(alert.title, {
        id: toastId,
        description,
        duration: 10000,
        action: createElement(ReminderToastActions, {
          viewLabel: t('toast.reminderView'),
          snoozeLabel: t('toast.reminderSnooze5m'),
          dismissLabel: t('toast.reminderDismiss'),
          onView: () => {
            toast.dismiss(toastId)
            navigateToCalendarAlert(alert)
          },
          onSnooze: () => {
            toast.dismiss(toastId)
            const snoozeUntil = new Date(Date.now() + CALENDAR_ALERT_SNOOZE_MS).toISOString()
            void window.api.calendar
              .snoozeEventAlert({ alertKey: alert.alertKey, snoozeUntil })
              .catch((err: unknown) => {
                log.error('Failed to snooze calendar alert', err)
                toast.error(t('toast.reminderSnoozeFailed'))
              })
          },
          onDismiss: () => {
            toast.dismiss(toastId)
            void window.api.calendar
              .dismissEventAlert({ alertKey: alert.alertKey })
              .catch((err: unknown) => {
                log.error('Failed to dismiss calendar alert', err)
              })
          }
        })
      })
    },
    [calendarT, navigateToCalendarAlert, t]
  )

  // Handle reminder due events
  useEffect(() => {
    const unsubscribeDue = window.api.onReminderDue((event: ReminderDueEvent) => {
      log.info(`${event.count} reminder(s) due`)

      const remindersToShow = event.reminders.slice(0, 5)
      for (const reminder of remindersToShow) {
        showReminderToast(reminder)
      }

      if (event.count > 5) {
        toast.info(t('toast.moreRemindersDue', { count: event.count - 5 }), {
          description: t('toast.moreRemindersDueHint')
        })
      }
    })

    return () => {
      unsubscribeDue()
    }
  }, [showReminderToast, t])

  // Handle desktop notification click events (navigate to target)
  useEffect(() => {
    const unsubscribeClicked = window.api.onReminderClicked((event: ReminderClickedEvent) => {
      log.info(`Desktop notification clicked for reminder ${event.reminder.id}`)
      navigateToTarget(event.reminder)
    })

    return () => {
      unsubscribeClicked()
    }
  }, [navigateToTarget])

  // Handle calendar event alert due events
  useEffect(() => {
    const subscribe = window.api.onCalendarEventAlertDue
    if (!subscribe) return undefined
    const unsubscribe = subscribe((event: CalendarEventAlertDueEvent) => {
      log.info(`${event.count} calendar event alert(s) due`)

      const alertsToShow = event.alerts.slice(0, 5)
      for (const alert of alertsToShow) {
        showCalendarAlertToast(alert)
      }

      if (event.count > 5) {
        toast.info(calendarT('alert.moreDue', { count: event.count - 5 }), {
          description: calendarT('alert.moreDueHint')
        })
      }
    })

    return () => {
      unsubscribe()
    }
  }, [showCalendarAlertToast, calendarT])

  // Handle calendar event alert desktop notification click events
  useEffect(() => {
    const subscribe = window.api.onCalendarEventAlertClicked
    if (!subscribe) return undefined
    const unsubscribe = subscribe((event: CalendarEventAlertClickedEvent) => {
      log.info(`Desktop notification clicked for calendar event ${event.alert.eventId}`)
      navigateToCalendarAlert(event.alert)
    })

    return () => {
      unsubscribe()
    }
  }, [navigateToCalendarAlert])
}

export default useReminderNotifications
