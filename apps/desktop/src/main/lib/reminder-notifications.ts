import { Notification } from 'electron'
import { ReminderChannels, type ReminderWithTarget } from '@memry/contracts/reminders-api'
import { getMainWindow } from '../main-window'
import { createLogger } from './logger'
import { getMainI18n } from './main-i18n'
import { reminderNotificationText } from './reminder-notification-text'
import { trackMainError } from '../telemetry/diagnostics'

const logger = createLogger('Reminders:Notifications')

/**
 * Reminder notifications that are still alive, keyed by reminder id.
 *
 * Two jobs: (1) an in-app dismiss/snooze can pull its own banner down on
 * Windows/Linux, where the macOS-only `Notification.remove` is a no-op, and
 * (2) the `click`/`failed` listeners — which capture the whole
 * `ReminderWithTarget` — get detached once the banner's life is over instead of
 * being held for as long as the OS keeps the notification around.
 */
const liveNotifications = new Map<string, Notification>()

/**
 * Ceiling on tracked notifications. `close` is not guaranteed on every platform
 * (macOS can park a banner in Notification Center indefinitely), so the map is
 * evicted oldest-first rather than trusted to drain on its own.
 */
const MAX_LIVE_NOTIFICATIONS = 50

export function releaseReminderNotification(reminderId: string, dismissBanner = false): void {
  const notification = liveNotifications.get(reminderId)
  if (!notification) return

  liveNotifications.delete(reminderId)

  if (dismissBanner) {
    try {
      notification.close()
    } catch (error) {
      logger.warn(`Failed to close notification for reminder ${reminderId}:`, error)
    }
  }

  notification.removeAllListeners()
}

function trackNotification(reminderId: string, notification: Notification): void {
  liveNotifications.set(reminderId, notification)

  while (liveNotifications.size > MAX_LIVE_NOTIFICATIONS) {
    const oldest = liveNotifications.keys().next().value
    if (oldest === undefined) break
    releaseReminderNotification(oldest)
  }
}

export function showReminderDesktopNotification(reminder: ReminderWithTarget): void {
  if (!Notification.isSupported()) {
    logger.warn('Desktop notifications not supported')
    return
  }

  const i18n = getMainI18n()
  const { title, body } = reminderNotificationText(
    reminder,
    i18n.getFixedT(null, 'system'),
    i18n.language
  )

  releaseReminderNotification(reminder.id, true)

  try {
    const notification = new Notification({
      id: reminder.id,
      groupId: 'memry-reminders',
      title: `🔔 ${title}`,
      body,
      silent: false
    })

    notification.on('click', () => {
      releaseReminderNotification(reminder.id)
      const win = getMainWindow()
      if (!win) return
      if (win.isMinimized()) win.restore()
      win.focus()
      win.webContents.send(ReminderChannels.events.CLICKED, { reminder })
    })

    notification.on('close', () => {
      releaseReminderNotification(reminder.id)
    })

    notification.on('failed', (_event, error) => {
      logger.error(`Desktop notification failed for reminder ${reminder.id}:`, error)
      trackMainError('reminders', 'reminder_notification_failed', error)
      releaseReminderNotification(reminder.id)
    })

    notification.show()
    trackNotification(reminder.id, notification)
    logger.debug(`Showed desktop notification for reminder ${reminder.id}`)
  } catch (error) {
    logger.error('Failed to show desktop notification:', error)
    trackMainError('reminders', 'reminder_notification_show', error)
  }
}

export function removeDeliveredReminderNotification(reminderId: string): void {
  releaseReminderNotification(reminderId, true)

  if (process.platform !== 'darwin') return
  if (typeof Notification.remove !== 'function') return

  try {
    Notification.remove(reminderId)
  } catch (error) {
    logger.warn(`Failed to remove delivered notification for reminder ${reminderId}:`, error)
  }
}

/**
 * Fire a test desktop notification from Settings → General → Notifications so
 * the user can confirm OS notification delivery and permission.
 */
export function sendTestReminderNotification(): { supported: boolean } {
  if (!Notification.isSupported()) {
    logger.warn('Desktop notifications not supported')
    return { supported: false }
  }
  try {
    const t = getMainI18n().getFixedT(null, 'system')
    const notification = new Notification({
      title: `🔔 ${t('notification.reminder.testTitle')}`,
      body: t('notification.reminder.testBody'),
      silent: false
    })
    notification.on('click', () => {
      const win = getMainWindow()
      if (!win) return
      if (win.isMinimized()) win.restore()
      win.focus()
    })
    notification.show()
    return { supported: true }
  } catch (error) {
    logger.error('Failed to show test reminder notification:', error)
    return { supported: false }
  }
}
