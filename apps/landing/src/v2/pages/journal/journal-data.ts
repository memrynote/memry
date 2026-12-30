import type { V2FaqItem, V2WorksWithCard } from '@/v2/components/V2InnerPrimitives'

export const SCHEDULE_HOURS = [
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
  '16:00'
] as const

export interface UnscheduledDayTask {
  readonly id: string
  readonly title: string
  readonly status: 'progress-amber' | 'progress-blue' | 'todo'
}

export const DAY_UNSCHEDULED_TASKS: readonly UnscheduledDayTask[] = [
  { id: 'sardine', title: 'Book the sardine place', status: 'progress-amber' },
  { id: 'itinerary', title: 'Share the itinerary', status: 'progress-blue' },
  { id: 'museum', title: 'Renew museum pass', status: 'todo' },
  { id: 'layers', title: 'Pack light layers', status: 'todo' }
] as const

export const TEMPLATE_CHOICES = [
  'Default · Daily',
  'Two-line check-in',
  'Morning pages',
  'Travel day',
  'Weekly review'
] as const

export const INITIAL_WEEKDAY_TEMPLATES: readonly {
  readonly day: string
  readonly template: (typeof TEMPLATE_CHOICES)[number]
}[] = [
  { day: 'Monday', template: 'Two-line check-in' },
  { day: 'Tuesday', template: 'Default · Daily' },
  { day: 'Wednesday', template: 'Default · Daily' },
  { day: 'Thursday', template: 'Morning pages' },
  { day: 'Friday', template: 'Default · Daily' },
  { day: 'Saturday', template: 'Travel day' },
  { day: 'Sunday', template: 'Weekly review' }
] as const

export const ON_THIS_DAY_ENTRIES = [
  {
    id: '2025',
    date: 'Aug 7, 2025',
    age: '1 year ago',
    excerpt: 'Moved the desk to the window. Wrote two pages before anyone was awake.',
    cardClass: 'v2-otd-card-0',
    opacityClass: 'opacity-100'
  },
  {
    id: '2024',
    date: 'Aug 7, 2024',
    age: '2 years ago',
    excerpt: 'Mina’s birthday. We got lost in Alfama and found the sardine place.',
    cardClass: 'v2-otd-card-1',
    opacityClass: 'opacity-[0.92]'
  },
  {
    id: '2023',
    date: 'Aug 7, 2023',
    age: '3 years ago',
    excerpt: 'Too hot to think. Started a list of places to go next summer.',
    cardClass: 'v2-otd-card-2',
    opacityClass: 'opacity-80'
  }
] as const

export const JOURNAL_CONNECTIONS: readonly {
  readonly id: string
  readonly title: string
  readonly date: string
  readonly score: string
  readonly featured?: boolean
}[] = [
  {
    id: 'new-flat',
    title: 'First week in the new flat',
    date: 'Jul 2, 2025',
    score: '86%',
    featured: true
  },
  { id: 'porto', title: 'Porto, the slow version', date: 'Oct 19, 2024', score: '79%' },
  { id: 'long-walk', title: 'Long walk, short list', date: 'Mar 14, 2026', score: '71%' }
] as const

export const DATE_FORMAT_PRESETS = [
  {
    id: 'nested',
    format: 'YYYY/MMMM/YYYY-MM-DD',
    folderPath: 'My Vault / journal / 2026 / August /',
    fileName: '2026-08-07.md'
  },
  {
    id: 'flat',
    format: 'YYYY-MM-DD',
    folderPath: 'My Vault / journal /',
    fileName: '2026-08-07.md'
  },
  {
    id: 'numeric',
    format: 'YYYY/MM/DD',
    folderPath: 'My Vault / journal / 2026 / 08 /',
    fileName: '07.md'
  }
] as const

export const JOURNAL_WORKS_WITH: readonly V2WorksWithCard[] = [
  {
    label: 'Calendar',
    title: 'Events beside every day',
    description: 'Today’s events sit beside every entry, past days included.',
    to: '/features/calendar',
    badgeTone: 'sky'
  },
  {
    label: 'Tasks',
    title: 'Tasks for the date, in view',
    description: 'Tasks due that day are listed next to the page.',
    to: '/features/tasks',
    badgeTone: 'peach'
  },
  {
    label: 'Notes',
    title: 'Wiki-links across your vault',
    description: 'Link any note with [[ and see the notes you made that day.',
    to: '/features/notes',
    badgeTone: 'sage'
  }
] as const

export const JOURNAL_FAQ: readonly V2FaqItem[] = [
  {
    id: 'private-journal',
    question: 'Is memrynote a private journal app?',
    answer:
      'Yes. Entries stay on your computer, and the journal works offline with no account. Turn on sync and each entry is encrypted on your device with XChaCha20-Poly1305 before upload, so the server never holds your keys. The code is open source under AGPL-3.0.'
  },
  {
    id: 'where-stored',
    question: 'Where are my entries stored?',
    answer:
      'Every entry is a plain .md file inside your vault folder, organized by your chosen date format (such as journal/2026/August/2026-08-07.md). Open them in any Markdown editor or back them up however you like.'
  },
  {
    id: 'past-future-days',
    question: 'Can I write about past or future days?',
    answer:
      'Yes. Jump to any past or future date from the calendar strip or year overview. Past days keep their schedule and completed tasks in the day panel, while future days show your plan.'
  },
  {
    id: 'server-sees-sync',
    question: 'What can the server see when I sync?',
    answer:
      'Only ciphertext and the routing metadata needed to sync it (item IDs, byte sizes, timestamps, and folder/tag identifiers). Entry titles, body text and journal properties are encrypted on your device with XChaCha20-Poly1305 using keys derived from your recovery phrase.'
  },
  {
    id: 'import-old-journal',
    question: 'Can I bring my old journal with me?',
    answer:
      'Yes. Settings → Import supports Apple Journal exports, Day One, NotePlan daily notes and folders of dated Markdown files. You can also drop dated .md files directly into your journal folder.'
  },
  {
    id: 'journal-iphone',
    question: 'Does the journal work on iPhone?',
    answer:
      'Yes. The iPhone app is in beta on TestFlight and shares the same daily entries, templates, tasks and encrypted sync as desktop. Join at memrynote.com/ios-beta.'
  }
] as const
