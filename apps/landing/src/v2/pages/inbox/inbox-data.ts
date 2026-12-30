import type { V2FaqItem, V2WorksWithCard } from '@/v2/components/V2InnerPrimitives'

export const VOICE_WAVEFORM_HEIGHTS: readonly number[] = [
  6, 10, 16, 9, 20, 26, 14, 8, 18, 24, 12, 7, 15, 22, 28, 17, 10, 6, 13, 19, 11, 8, 16, 9, 5
]

export interface InboxQueueItem {
  readonly id: string
  readonly kind: 'voice' | 'link' | 'image' | 'pdf' | 'note'
  readonly title: string
  readonly subtitle: string
  readonly badgeTone: 'peach' | 'lilac' | 'sage' | 'rose' | 'stone'
}

export const INBOX_QUEUE_ITEMS: readonly InboxQueueItem[] = [
  {
    id: 'voice-memo',
    kind: 'voice',
    title: 'Voice memo — 0:42',
    subtitle: '“Book the ferry before ten…”',
    badgeTone: 'peach'
  },
  {
    id: 'tasca-menu',
    kind: 'link',
    title: 'Tasca do Alfama — menu',
    subtitle: 'alfama-tasca.pt',
    badgeTone: 'lilac'
  },
  {
    id: 'tram-route',
    kind: 'image',
    title: 'Tram 28 route.png',
    subtitle: '1240 × 860',
    badgeTone: 'sage'
  },
  {
    id: 'ferry-pdf',
    kind: 'pdf',
    title: 'ferry-timetable.pdf',
    subtitle: 'Ferry times · 3 pages',
    badgeTone: 'rose'
  },
  {
    id: 'groceries',
    kind: 'note',
    title: 'Buy basil, lemons, sparkling water',
    subtitle: 'Note',
    badgeTone: 'stone'
  }
] as const

export const FILING_SUGGESTIONS = [
  { key: '1', folder: 'travel / Lisbon', match: 'Strong match', primary: true },
  { key: '2', folder: 'recipes', match: 'Likely match', primary: false },
  { key: '3', folder: 'reading', match: 'Weak match', primary: false }
] as const

export const SNOOZE_PRESETS = [
  { id: 'later', label: 'Later Today', detail: 'In 3 hours' },
  { id: 'tomorrow', label: 'Tomorrow', detail: 'Tomorrow at 9 AM' },
  { id: 'next-week', label: 'Next Week', detail: 'Monday at 9 AM' }
] as const

// 10 columns x 7 rows of intensity levels (0..4) matching Paper's Capture Activity heatmap
const RAW_HEATMAP_COLUMNS: readonly (readonly number[])[] = [
  [0, 1, 0, 2, 1, 0, 0],
  [1, 2, 3, 1, 0, 1, 0],
  [0, 1, 2, 2, 4, 1, 0],
  [2, 3, 1, 0, 1, 2, 1],
  [0, 1, 3, 4, 2, 0, 1],
  [1, 0, 2, 1, 3, 2, 0],
  [0, 2, 1, 0, 1, 1, 3],
  [2, 1, 0, 3, 4, 2, 1],
  [1, 0, 1, 2, 0, 1, 2],
  [0, 3, 2, 1, 2, 4, 1]
]

export const CAPTURE_HEATMAP_COLUMNS: readonly {
  readonly id: string
  readonly cells: readonly { readonly id: string; readonly level: number }[]
}[] = RAW_HEATMAP_COLUMNS.map((levels, col) => ({
  id: `w${col}`,
  cells: levels.map((level, day) => ({ id: `w${col}-d${day}`, level }))
}))

export const INBOX_WORKS_WITH: readonly V2WorksWithCard[] = [
  {
    label: 'Notes',
    title: 'File straight into your vault',
    description: 'File a capture into a folder, or link it to a note you already have.',
    to: '/features/notes',
    badgeTone: 'sage'
  },
  {
    label: 'Tasks',
    title: 'Turn any capture into a task',
    description: 'Turn a capture into a task with a project, a due date and a priority.',
    to: '/features/tasks',
    badgeTone: 'sky'
  },
  {
    label: 'Web Clipper',
    title: 'Clip pages from your browser',
    description: 'Send the page you are reading in Chrome or Firefox straight to Inbox.',
    to: '/features/web-clipper',
    badgeTone: 'peach'
  }
] as const

export const INBOX_FAQ: readonly V2FaqItem[] = [
  {
    id: 'captures-live',
    question: 'Where do my captures live?',
    answer:
      'On your device, in your vault. Images, PDFs and recordings are saved as files under attachments/inbox in the vault folder. If you turn on sync, each item is encrypted on your device before it uploads.'
  },
  {
    id: 'what-can-capture',
    question: 'What can I capture?',
    answer:
      'Plain text, URLs with rich link previews, voice memos, screenshots and images, PDFs, audio and video files, social posts, and full web articles via the Chrome and Firefox Web Clipper.'
  },
  {
    id: 'voice-transcription',
    question: 'How does voice transcription work?',
    answer:
      'Record a memo from Quick Capture, Inbox or the iOS beta app. Whisper transcribes your audio into editable text on your device by default, and the original recording stays attached beside the transcript.'
  },
  {
    id: 'need-ai',
    question: 'Do I need AI to file things?',
    answer:
      'No. Filing with F and number keys 1–5 works with AI turned completely off. When local AI is enabled, a model on your device ranks suggested folders and tags based on your vault — nothing leaves your machine.'
  },
  {
    id: 'snoozed-items',
    question: 'What happens to snoozed items?',
    answer:
      'They leave the active Inbox list until the time you picked. When they return, the original capture, attachments, source URL and snooze note are still right there.'
  },
  {
    id: 'capture-shortcut',
    question: 'Can I change the capture shortcut?',
    answer:
      'Yes. The default global shortcut is ⌘⇧Space on macOS and Ctrl+Shift+Space on Windows and Linux, and you can rebind it in Settings → Keyboard Shortcuts.'
  }
] as const
