import { memo } from 'react'
import { useT } from '@memry/i18n/renderer'
import type { TFunction } from 'i18next'
import type { TaskActivityEntry } from '@memry/contracts/tasks-api'
import { TASK_FIELD_ACTIVITY_PREFIX } from '@memry/contracts/tasks-api'
import { cn } from '@/lib/utils'
import { getCachedDateTimeFormat, getCachedRelativeTimeFormat, isHour12 } from '@/lib/time-format'

// ============================================================================
// VALUE FORMATTING
// ============================================================================

/**
 * Field names are system vocabulary; the row shows the label the properties
 * grid already uses. An unmapped field falls back to its raw name rather than
 * disappearing — a missing entry should look like a gap, not like nothing
 * happened.
 */
export function fieldLabel(field: string | null, t: TFunction<'tasks'>): string {
  if (!field) return ''
  if (field.startsWith(TASK_FIELD_ACTIVITY_PREFIX)) {
    return field.slice(TASK_FIELD_ACTIVITY_PREFIX.length)
  }
  const key = `drawer.activityField${field.charAt(0).toUpperCase()}${field.slice(1)}`
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- i18n key is assembled at runtime from the value; a missing translation falls back to the raw value
  const label = t(key as never)
  return label === key ? field : label
}

function decode(value: string | null): unknown {
  if (value === null) return null
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

const PRIORITY_KEYS = [
  'priorityLabels.none',
  'priorityLabels.low',
  'priorityLabels.medium',
  'priorityLabels.high'
] as const

const DATE_ONLY_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  year: 'numeric'
}
const DATE_ONLY_KEY = 'day=numeric&month=short&year=numeric'

const DATE_TIME_12_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true
}
const DATE_TIME_12_KEY =
  'day=numeric&hour=numeric&hour12=true&minute=2-digit&month=short&year=numeric'

const DATE_TIME_24_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: false
}
const DATE_TIME_24_KEY =
  'day=numeric&hour=numeric&hour12=false&minute=2-digit&month=short&year=numeric'

const RELATIVE_AUTO_OPTIONS: Intl.RelativeTimeFormatOptions = { numeric: 'auto' }
const RELATIVE_AUTO_KEY = 'numeric=auto'

/** ISO timestamps and bare dates both reach the feed; neither should read as machine output. */
function formatTemporal(value: string, language: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  if (!value.includes('T')) {
    return getCachedDateTimeFormat(language, DATE_ONLY_OPTIONS, DATE_ONLY_KEY).format(date)
  }
  const use12h = isHour12()
  return getCachedDateTimeFormat(
    language,
    use12h ? DATE_TIME_12_OPTIONS : DATE_TIME_24_OPTIONS,
    use12h ? DATE_TIME_12_KEY : DATE_TIME_24_KEY
  ).format(date)
}

const TEMPORAL_FIELDS = new Set([
  'dueDate',
  'startDate',
  'completedAt',
  'archivedAt',
  'dueTime',
  'repeatFrom'
])

/**
 * Values are shown the way the properties grid shows them, not the way the
 * database stores them. Entity ids are already resolved to names in the main
 * process; everything left here is a scalar that still needs a human form.
 */
export function formatValue(
  raw: string | null,
  field: string | null,
  language: string,
  t: TFunction<'tasks'>
): string {
  const value = decode(raw)
  if (value === null || value === undefined || value === '') return t('drawer.activityEmptyValue')

  if (field === 'priority' && typeof value === 'number') {
    const key = PRIORITY_KEYS[value]
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- i18n key is assembled at runtime from the value; a missing translation falls back to the raw value
    return key ? t(key as never) : String(value)
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? value.join(', ') : t('drawer.activityEmptyValue')
  }

  if (typeof value === 'object') {
    // repeatConfig and friends are structured; the feed says that they changed,
    // not what their JSON looks like.
    return t('drawer.activityValueChanged')
  }

  if (typeof value === 'string' && field && TEMPORAL_FIELDS.has(field)) {
    return formatTemporal(value, language)
  }

  // Only scalar primitives reach here; objects/arrays return earlier above.
  // oxlint-disable-next-line typescript/no-base-to-string
  return String(value)
}

/** `description` rows carry `{ delta }` instead of the body — never the text. */
function descriptionSummary(raw: string | null, t: TFunction<'tasks'>): string {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- decoded activity JSON for description rows; read defensively through `?.` and `?? 0`
  const value = decode(raw) as { delta?: number } | null
  const delta = value?.delta ?? 0
  if (delta > 0) return t('drawer.activityCharsAdded', { count: delta })
  if (delta < 0) return t('drawer.activityCharsRemoved', { count: delta })
  return t('drawer.activityCharsSame')
}

export function actionLabel(action: string, t: TFunction<'tasks'>): string {
  const key = `drawer.activityAction${action.charAt(0).toUpperCase()}${action.slice(1)}`
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- i18n key is assembled at runtime from the value; a missing translation falls back to the raw value
  const label = t(key as never)
  return label === key ? action : label
}

function actorLabel(entry: TaskActivityEntry, t: TFunction<'tasks'>): string {
  if (entry.actor === 'google_calendar') return t('drawer.activityByGoogle')
  if (entry.isThisDevice) return t('drawer.activityByYou')
  return t('drawer.activityBySync')
}

export function formatRelativeTime(iso: string, language: string, now = Date.now()): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const seconds = Math.round((then - now) / 1000)
  const formatter = getCachedRelativeTimeFormat(language, RELATIVE_AUTO_OPTIONS, RELATIVE_AUTO_KEY)
  const abs = Math.abs(seconds)
  if (abs < 60) return formatter.format(Math.round(seconds), 'second')
  if (abs < 3600) return formatter.format(Math.round(seconds / 60), 'minute')
  if (abs < 86400) return formatter.format(Math.round(seconds / 3600), 'hour')
  return formatter.format(Math.round(seconds / 86400), 'day')
}

// ============================================================================
// ROW
// ============================================================================

export interface TaskActivityRowProps {
  entry: TaskActivityEntry
  language: string
}

/**
 * One entry on the timeline.
 *
 * The rail is drawn as a `border-s` on a fixed-width gutter with the dot
 * centered inside it, rather than an absolutely positioned dot nudged with a
 * physical translate — that keeps it correct in RTL.
 */
export const TaskActivityRow = memo(function TaskActivityRow({
  entry,
  language
}: TaskActivityRowProps): React.JSX.Element {
  const { t } = useT('tasks')
  const isSuperseded = entry.action === 'superseded'
  const isDescription = entry.field === 'description'

  const label = entry.field ? fieldLabel(entry.field, t) : actionLabel(entry.action, t)
  const oldText =
    entry.oldValue !== null ? formatValue(entry.oldValue, entry.field, language, t) : null
  const newText =
    entry.newValue !== null ? formatValue(entry.newValue, entry.field, language, t) : null
  const time = formatRelativeTime(entry.createdAt, language)

  // The `→` is decorative and points the wrong way in RTL, so the meaning of
  // the row lives here instead of in the glyph — this is the only thing a
  // screen reader is given.
  const description = isDescription
    ? `${label}: ${descriptionSummary(entry.newValue, t)}`
    : [
        label,
        oldText && t('drawer.activityFrom', { value: oldText }),
        newText && t('drawer.activityTo', { value: newText })
      ]
        .filter(Boolean)
        .join(' ')

  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- semantic tag would change default styles/behavior; ARIA role kept to preserve visuals and semantics
    <div className="flex gap-2.5" role="listitem" aria-label={`${description} · ${time}`}>
      <div className="relative flex w-3 shrink-0 justify-center">
        <span
          className={cn('absolute inset-y-0 w-px', isSuperseded ? 'bg-amber-500/40' : 'bg-border')}
          aria-hidden="true"
        />
        <span
          className={cn(
            'relative mt-1.5 size-1.5 shrink-0 rounded-full',
            isSuperseded ? 'bg-amber-500' : 'bg-text-tertiary'
          )}
          aria-hidden="true"
        />
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-0.5 pb-3" aria-hidden="true">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[12px] leading-4">
          <span className="text-text-secondary">{label}</span>

          {isDescription ? (
            <span className="text-text-tertiary">{descriptionSummary(entry.newValue, t)}</span>
          ) : (
            <>
              {oldText !== null && (
                <span
                  className={cn(
                    'truncate text-text-tertiary',
                    isSuperseded && 'line-through decoration-1 [text-underline-position:from-font]'
                  )}
                >
                  {oldText}
                </span>
              )}
              {oldText !== null && newText !== null && (
                <span className="text-text-tertiary rtl:rotate-180">→</span>
              )}
              {newText !== null && <span className="truncate text-text-primary">{newText}</span>}
            </>
          )}
        </div>

        <span className="text-[11px] leading-3.5 text-text-tertiary/70">
          {/* Superseded rows keep their time: "when did I lose that edit?" is
              the whole question the row exists to answer. */}
          {isSuperseded
            ? `${t('drawer.activitySupersededNote')} · ${time}`
            : `${actorLabel(entry, t)} · ${time}`}
        </span>
      </div>
    </div>
  )
})
