import { format, parse, isValid } from 'date-fns'
import type { GeneralSettings } from '@memry/contracts/settings-schemas'

export type DateFormat = GeneralSettings['dateFormat']

const PATTERNS: Record<DateFormat, string> = {
  'MM/DD/YYYY': 'MM/dd/yyyy',
  'DD/MM/YYYY': 'dd/MM/yyyy',
  'YYYY-MM-DD': 'yyyy-MM-dd',
  'DD.MM.YYYY': 'dd.MM.yyyy'
}

// ponytail: module-scoped current format so pure (non-React) helpers can format
// without threading a param. Default until useDateFormat() hydrates it; upgrade
// path is passing an explicit `f` at any call site.
let current: DateFormat = 'DD.MM.YYYY'

export function setDateFormatPref(f: DateFormat): void {
  current = f
}

export function getDateFormatPref(): DateFormat {
  return current
}

export function dateFnsPattern(f: DateFormat = current): string {
  return PATTERNS[f]
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n))

function pad4(n: number): string {
  if (n >= 1000) return String(n)
  if (n >= 100) return `0${n}`
  if (n >= 10) return `00${n}`
  return `000${n}`
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
    case 4:
    case 6:
    case 9:
    case 11:
      return 30
    default:
      return 31
  }
}

function formatDateParts(year: number, month: number, day: number, f: DateFormat): string {
  const yyyy = pad4(year)
  const mm = pad2(month)
  const dd = pad2(day)
  switch (f) {
    case 'MM/DD/YYYY':
      return `${mm}/${dd}/${yyyy}`
    case 'DD/MM/YYYY':
      return `${dd}/${mm}/${yyyy}`
    case 'YYYY-MM-DD':
      return `${yyyy}-${mm}-${dd}`
    case 'DD.MM.YYYY':
    default:
      return `${dd}.${mm}.${yyyy}`
  }
}

export function formatDate(date: Date, f: DateFormat = current): string {
  // date-fns format() throws RangeError on an invalid Date. Unparseable date
  // properties reach here as `new Date('...')` (Invalid Date), so guard instead
  // of letting the throw escape into React render and blow up the whole tab.
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return ''
  const year = date.getFullYear()
  if (year <= 0 || !(f in PATTERNS)) return format(date, PATTERNS[f])
  return formatDateParts(year, date.getMonth() + 1, date.getDate(), f)
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * A date property value for display in the user's format. A date-only value
 * (`2026-10-13`) names a calendar day, so it shows as that local day with no
 * time. `new Date` would read it as UTC midnight and shift it in other zones.
 */
export function formatDateValue(value: string, f: DateFormat = current): string {
  const match = DATE_ONLY.exec(value)
  if (match) {
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    if (
      year >= 100 &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= daysInMonth(year, month) &&
      f in PATTERNS
    ) {
      return formatDateParts(year, month, day, f)
    }
    return formatDate(new Date(year, month - 1, day), f) || value
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const year = date.getFullYear()
  if (year <= 0 || !(f in PATTERNS)) {
    return `${formatDate(date, f)} - ${format(date, 'HH:mm:ss')}`
  }
  return `${formatDateParts(year, date.getMonth() + 1, date.getDate(), f)} - ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

export function parseDateInput(input: string, f: DateFormat = current): Date | null {
  const parsed = parse(input, PATTERNS[f], new Date())
  if (!isValid(parsed) || formatDate(parsed, f) !== input) return null
  return parsed
}
