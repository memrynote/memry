import type { ReminderWithTarget } from '@memry/contracts/reminders-api'

/** Looks up a `system` namespace string, `notification.reminder.*`. */
type Translate = (key: string, args?: Record<string, string>) => string

/**
 * The title and body of a due reminder's desktop notification.
 *
 * The title is the item's own name, so the banner says which task or note it
 * is about even when the reminder carries a title of its own (#7200). A task
 * adds its due date and project as the body's first line; the reminder's own
 * title and its highlight or note follow, one per line. With none of those,
 * the body is the target type.
 */
export function reminderNotificationText(
  reminder: ReminderWithTarget,
  t: Translate,
  locale: string
): { title: string; body: string } {
  const title = reminder.targetTitle || reminder.title || t('notification.reminder.default')
  const reminderTitle = reminder.title && reminder.title !== title ? reminder.title : null

  let detail = ''
  if (reminder.targetType === 'highlight' && reminder.highlightText) {
    detail = `"${reminder.highlightText.slice(0, 100)}${reminder.highlightText.length > 100 ? '...' : ''}"`
  } else if (reminder.note) {
    detail = reminder.note
  }

  const due = reminder.targetDueDate
    ? t('notification.reminder.due', {
        date: formatDue(reminder.targetDueDate, reminder.targetDueTime, locale)
      })
    : null
  const context = [due, reminder.projectName].filter(Boolean).join(' · ')

  const body = [context, reminderTitle, detail].filter(Boolean).join('\n')
  if (body) return { title, body }

  const typeLabels: Record<string, string> = {
    note: t('notification.reminder.note'),
    journal: t('notification.reminder.journal'),
    highlight: t('notification.reminder.highlight'),
    task: t('notification.reminder.task')
  }
  return { title, body: typeLabels[reminder.targetType] || t('notification.reminder.fallback') }
}

/** `Mon, Dec 8` or `Mon, Dec 8, 2:00 PM` in `locale`, read as local wall time. */
function formatDue(dueDate: string, dueTime: string | null | undefined, locale: string): string {
  const [year, month, day] = dueDate.split('-').map(Number)
  const [hour, minute] = (dueTime ?? '').split(':').map(Number)
  const at = new Date(year, month - 1, day, hour || 0, minute || 0)
  const date = at.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })
  if (!dueTime) return date
  return `${date}, ${at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}`
}
