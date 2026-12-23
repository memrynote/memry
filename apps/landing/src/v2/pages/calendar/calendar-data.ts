import type { V2FaqItem, V2WorksWithCard } from '../../components/V2InnerPrimitives'

export interface CalendarSourceRow {
  readonly id: string
  readonly badge: string
  readonly badgeBg: string
  readonly name: string
  readonly detail: string
  readonly mode: 'Two-way' | 'Read-only'
  readonly iconKind: 'letter' | 'link' | 'desktop'
}

export const CALENDAR_SOURCES: readonly CalendarSourceRow[] = [
  {
    id: 'google',
    badge: 'G',
    badgeBg: 'bg-[#4A86E8] text-white',
    name: 'Google Calendar',
    detail: '2 accounts · 5 calendars',
    mode: 'Two-way',
    iconKind: 'letter'
  },
  {
    id: 'caldav',
    badge: 'C',
    badgeBg: 'bg-[#3F7D58] text-white',
    name: 'CalDAV',
    detail: 'Fastmail · 2 calendars',
    mode: 'Two-way',
    iconKind: 'letter'
  },
  {
    id: 'ics',
    badge: '',
    badgeBg: 'bg-[#8C8780] text-white',
    name: 'Subscribed calendars',
    detail: 'Holidays · checked about once an hour',
    mode: 'Read-only',
    iconKind: 'link'
  },
  {
    id: 'local-mac',
    badge: '',
    badgeBg: 'bg-[var(--v2-ink)] text-[var(--v2-paper)]',
    name: 'This Mac',
    detail: 'Every calendar in Calendar.app',
    mode: 'Read-only',
    iconKind: 'desktop'
  }
]

export const UNSCHEDULED_TASKS = [
  { id: 'sardine', label: 'Book the sardine place', dragging: true },
  { id: 'museum', label: 'Renew museum pass', dragging: false },
  { id: 'itinerary', label: 'Share itinerary', dragging: false }
] as const

export const WEEK_HEADER_DAYS = [
  { label: 'Mon', num: 3, today: false },
  { label: 'Tue', num: 4, today: false },
  { label: 'Wed', num: 5, today: false },
  { label: 'Thu', num: 6, today: false },
  { label: 'Fri', num: 7, today: true },
  { label: 'Sat', num: 8, today: false },
  { label: 'Sun', num: 9, today: false }
] as const

export type TimelineZoom = 'Weeks' | 'Months' | 'Quarters'

export const TIMELINE_COLUMNS: Record<TimelineZoom, readonly [string, string, string]> = {
  Weeks: ['W31', 'W32', 'W33'],
  Months: ['Jul', 'Aug', 'Sep'],
  Quarters: ['Q2', 'Q3', 'Q4']
}

export const TIMELINE_BARS: Record<
  TimelineZoom,
  {
    readonly bookStart: string
    readonly bookWidth: string
    readonly daysStart: string
    readonly daysWidth: string
    readonly kitchenStart: string
    readonly kitchenWidth: string
    readonly taxStart: string
    readonly todayStart: string
  }
> = {
  Weeks: {
    bookStart: '12%',
    bookWidth: '38%',
    daysStart: '52%',
    daysWidth: '16%',
    kitchenStart: '34%',
    kitchenWidth: '46%',
    taxStart: '84%',
    todayStart: '48%'
  },
  Months: {
    bookStart: '18%',
    bookWidth: '22%',
    daysStart: '41%',
    daysWidth: '7%',
    kitchenStart: '47%',
    kitchenWidth: '24%',
    taxStart: '82%',
    todayStart: '43%'
  },
  Quarters: {
    bookStart: '32%',
    bookWidth: '14%',
    daysStart: '46%',
    daysWidth: '6%',
    kitchenStart: '48%',
    kitchenWidth: '18%',
    taxStart: '74%',
    todayStart: '45%'
  }
}

export interface MonthCell {
  readonly day: number
  readonly outside?: boolean
  readonly today?: boolean
  readonly dots?: readonly string[]
}

export const AUGUST_CELLS: readonly MonthCell[] = [
  { day: 27, outside: true },
  { day: 28, outside: true },
  { day: 29, outside: true },
  { day: 30, outside: true },
  { day: 31, outside: true },
  { day: 1 },
  { day: 2 },
  { day: 3, dots: ['#4A86E8'] },
  { day: 4, dots: ['#4A86E8', '#EA580C'] },
  { day: 5, dots: ['#4CA36B'] },
  { day: 6, dots: ['#8E6CC8', '#EA580C'] },
  { day: 7, today: true, dots: ['#E0904F', '#EA580C', '#8E6CC8'] },
  { day: 8, dots: ['#8E6CC8'] },
  { day: 9, dots: ['#8E6CC8'] },
  { day: 10 },
  { day: 11, dots: ['#4A86E8'] },
  { day: 12 },
  { day: 13, dots: ['#4CA36B'] },
  { day: 14 },
  { day: 15 },
  { day: 16 },
  { day: 17 },
  { day: 18, dots: ['#4A86E8'] },
  { day: 19 },
  { day: 20 },
  { day: 21, dots: ['#EA580C'] },
  { day: 22 },
  { day: 23 },
  { day: 24 },
  { day: 25, dots: ['#4A86E8'] },
  { day: 26 },
  { day: 27, dots: ['#8E6CC8'] },
  { day: 28 },
  { day: 29 },
  { day: 30 }
]

export const CALENDAR_WORKS_WITH: readonly V2WorksWithCard[] = [
  {
    label: 'Tasks',
    title: 'Tasks',
    description: 'Tasks with a date land on their day.',
    to: '/features/tasks',
    badgeTone: 'peach'
  },
  {
    label: 'Journal',
    title: 'Journal',
    description: 'Each journal page shows that day’s events.',
    to: '/features/journal',
    badgeTone: 'sage'
  },
  {
    label: 'Notes',
    title: 'Notes',
    description: 'Turn it on and each note sits on the day you made it.',
    to: '/features/notes',
    badgeTone: 'sky'
  }
]

export const CALENDAR_FAQ: readonly V2FaqItem[] = [
  {
    id: 'google-sync',
    question: 'Does memrynote sync with Google Calendar?',
    answer:
      'Yes, both ways. Connect one or more Google accounts in Settings → Calendar. Events you create or move in memrynote appear in Google, and changes made in Google come back. Turn off “Show memrynote events in Google Calendar” for one-way sync.'
  },
  {
    id: 'caldav',
    question: 'Can I use iCloud, Fastmail or Nextcloud?',
    answer:
      'Yes, over CalDAV. Add your CalDAV server and app-specific password in Settings → Calendar for two-way sync with iCloud, Fastmail, Nextcloud, and any standard CalDAV provider.'
  },
  {
    id: 'ics-link',
    question: 'Can I add a calendar from a link?',
    answer:
      'Yes. Paste any ICS calendar URL—like holidays, team schedules, or shared feeds—to subscribe to it as a read-only calendar. memrynote refreshes subscribed feeds about once an hour.'
  },
  {
    id: 'this-mac',
    question: 'What does This Mac show?',
    answer:
      'On macOS, memrynote can read the calendars already set up in Apple’s Calendar.app as read-only sources, so existing accounts appear on your grid without extra logins.'
  },
  {
    id: 'agent-events',
    question: 'Can the AI agent see my events?',
    answer:
      'Only after you allow it. Calendar access for the optional AI agent is off by default and granted one calendar service at a time. You keep seeing your events in memrynote either way.'
  },
  {
    id: 'tasks-calendar',
    question: 'Do tasks show up on the calendar?',
    answer:
      'Yes. Every task with a due date lands on its day, tasks with both start and due dates render as bars on the timeline, and you can drag unscheduled tasks straight onto an hour to schedule them.'
  }
]
