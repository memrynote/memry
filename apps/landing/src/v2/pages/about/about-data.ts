import { ALTERNATIVES } from '@/lib/alternatives'
import { DISCORD_URL, GITHUB_URL, REDDIT_URL, TWITTER_DEV_URL, YOUTUBE_URL } from '@/lib/constants'
import { getAboutPageJsonLd } from '@/lib/seo'

export const FOUNDER_GITHUB_URL = 'https://github.com/h4yfans'

export type AboutServiceIconId =
  | 'notes'
  | 'tasks'
  | 'journal'
  | 'inbox'
  | 'calendar'
  | 'sync'
  | 'cli'
  | 'clipper'

export type AboutTone = 'sky' | 'sage' | 'peach' | 'lilac' | 'rose' | 'mint'

export interface AboutServiceItem {
  readonly id: AboutServiceIconId
  readonly title: string
  readonly href: string
  readonly body: string
  readonly tone: AboutTone
}

export const ABOUT_SERVICES: readonly AboutServiceItem[] = [
  {
    id: 'notes',
    title: 'Notes',
    href: '/features/notes',
    tone: 'sky',
    body: 'Markdown with wiki-links, backlinks, typed properties and version history. Each note is a .md file.'
  },
  {
    id: 'tasks',
    title: 'Tasks',
    href: '/features/tasks',
    tone: 'sage',
    body: 'Projects, custom statuses, subtasks and repeats, as a list, a board or on the calendar.'
  },
  {
    id: 'journal',
    title: 'Journal',
    href: '/features/journal',
    tone: 'peach',
    body: 'One page a day, with your schedule and tasks beside it, and templates for each weekday.'
  },
  {
    id: 'inbox',
    title: 'Inbox',
    href: '/features/inbox',
    tone: 'lilac',
    body: 'Links, voice memos, web clips and PDFs land in one place. File them in a single pass.'
  },
  {
    id: 'calendar',
    title: 'Calendar',
    href: '/features/calendar',
    tone: 'rose',
    body: 'Tasks and events on one grid, with Google, CalDAV and ICS calendars beside them.'
  },
  {
    id: 'sync',
    title: 'Encrypted sync',
    href: '/security',
    tone: 'mint',
    body: 'Optional and paid. Encrypted on your device, merged without conflicts, new devices added by QR code.'
  },
  {
    id: 'cli',
    title: 'Command line',
    href: '/cli',
    tone: 'sky',
    body: 'The memrynote CLI ships with the desktop app. Script notes, tasks, journal and sync.'
  },
  {
    id: 'clipper',
    title: 'Web clipper',
    href: '/features/web-clipper',
    tone: 'sage',
    body: 'For Chrome and Firefox. Sends a page, its text and its link to your Inbox in one click.'
  }
]

export const ABOUT_MILESTONES: readonly {
  readonly date: string
  readonly label: string
  readonly current?: boolean
}[] = [
  { date: 'Dec 2025', label: 'First line of code' },
  { date: 'Feb 2026', label: 'End-to-end encrypted sync' },
  { date: 'May 2026', label: 'Agent Chat' },
  { date: 'Jul 2026', label: 'Public launch' },
  { date: 'Nov 2026', label: 'iPhone app, TestFlight beta', current: true }
]

export const ABOUT_DIFFERENTIATORS: readonly {
  readonly index: string
  readonly title: string
  readonly body: string
}[] = [
  {
    index: '01',
    title: 'Free, with no note cap.',
    body: 'The local app is free with unlimited notes and no account. Evernote Free caps you at 50 notes on one device, and UpNote’s free plan stops at 50 notes.'
  },
  {
    index: '02',
    title: 'Zero-knowledge encryption, not just TLS.',
    body: 'Sync encrypts every note on your device before upload. Notion and Evernote encrypt in transit and at rest, but their servers can still read your content.'
  },
  {
    index: '03',
    title: 'Plain Markdown files you own.',
    body: 'Every note is a .md file with YAML frontmatter in a folder you pick. Notion, Evernote, Capacities and Tana keep notes in their own databases.'
  },
  {
    index: '04',
    title: 'Tasks, calendar, journal and inbox built in.',
    body: 'In Obsidian these come from community plugins you install and maintain, and sync is a separate add-on.'
  },
  {
    index: '05',
    title: 'Every desktop platform, and open source.',
    body: 'macOS, Windows and Linux, while Bear, Apple Notes and NotePlan are Apple-only. The source is public under AGPL-3.0; Obsidian is closed source.'
  }
]

export const ABOUT_AUDIENCES = [
  'People who juggle Notion, Todoist and a journal app',
  'Students with lectures, deadlines and study logs',
  'Freelancers keeping several clients in one vault',
  'Writers linking research, characters and drafts',
  'Founders who want reflections private, even from the vendor',
  'People with ADHD who need capture before order',
  'Obsidian users tired of maintaining plugins',
  'People leaving Notion, Evernote or Google Keep',
  'Windows and Linux users who can’t run Bear or NotePlan',
  'Developers who script their notes from the terminal'
] as const

export const ABOUT_HOW_STEPS: readonly {
  readonly step: string
  readonly title: string
  readonly body: string
  readonly href?: string
}[] = [
  {
    step: '1',
    title: 'Download and write',
    body: 'macOS, Windows or Linux. Pick a folder for your vault and start. No account, email or card.',
    href: '/download'
  },
  {
    step: '2',
    title: 'Turn on sync when you want it',
    body: 'Create an account and pick a plan. Paddle handles payment, VAT and sales tax.',
    href: '/pricing'
  },
  {
    step: '3',
    title: 'Add your other devices',
    body: 'Approve each one by QR code from a device you already trust.'
  }
]

export const ABOUT_EMAIL_CHANNELS: readonly {
  readonly email: string
  readonly label: string
  readonly sla?: string
}[] = [
  { email: 'hey@memrynote.com', label: 'General questions', sla: 'within 5 business days' },
  { email: 'billing@memrynote.com', label: 'Billing and refunds' },
  { email: 'support@memrynote.com', label: 'Account and privacy requests', sla: 'within 30 days' },
  { email: 'security@memrynote.com', label: 'Vulnerability reports', sla: 'within 24 hours' }
]

export const ABOUT_COMMUNITY_LINKS: readonly {
  readonly label: string
  readonly href: string
  readonly target: string
}[] = [
  { label: 'Discord', href: DISCORD_URL, target: 'discord' },
  { label: 'r/MemryNote', href: REDDIT_URL, target: 'reddit' },
  { label: 'YouTube', href: YOUTUBE_URL, target: 'youtube' },
  { label: 'GitHub issues', href: GITHUB_URL, target: 'github' }
]

export const ABOUT_FOUNDER_PILLS = ['Independent', 'No outside investors', 'No ads'] as const

export const ABOUT_COMPETITOR_COUNT = ALTERNATIVES.length

export const ABOUT_FAQS: readonly { readonly question: string; readonly answer: string }[] = [
  {
    question: 'Who makes memrynote?',
    answer:
      'memrynote is built by Kaan Karaca, an independent developer who started the project in December 2025. It is founder-run and not VC-funded, so the product answers to its users rather than to investors.'
  },
  {
    question: 'Is memrynote open source?',
    answer:
      'Yes. The full source code is public at github.com/memrynote/memry under the AGPL-3.0 license. Anyone can audit how notes are stored and encrypted.'
  },
  {
    question: 'Is memrynote free?',
    answer:
      'Yes. The desktop app is free for local use with unlimited notes and no account. Plus, Pro, and Believer pay only for hosted end-to-end encrypted sync.'
  },
  {
    question: 'Can memrynote read my notes?',
    answer:
      'No. Local notes never leave your device, and synced notes are encrypted on your device before upload, so the server only stores them as ciphertext. The keys that decrypt them never reach memrynote’s servers.'
  },
  {
    question: 'What happens to my notes if memrynote shuts down?',
    answer:
      'Nothing. Your notes are plain Markdown files in a folder on your own disk, so they keep opening in any text editor with or without memrynote installed.'
  },
  {
    question: 'Is there a mobile app?',
    answer:
      'memrynote is desktop-first on macOS, Windows, and Linux. An iPhone app is in beta on TestFlight, on the same vault as your desktop (join at memrynote.com/ios-beta). There is no Android app yet.'
  },
  {
    question: 'How do I contact the team?',
    answer:
      'Email hey@memrynote.com for general questions, billing@memrynote.com for billing, and security@memrynote.com for vulnerability reports. Kaan reads every message, and replies go out within five business days.'
  }
]

export const ABOUT_JSON_LD = getAboutPageJsonLd(ABOUT_FAQS)
export { TWITTER_DEV_URL }
