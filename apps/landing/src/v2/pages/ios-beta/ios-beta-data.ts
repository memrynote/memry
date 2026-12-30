export interface IosBetaPhoneShot {
  readonly id: string
  readonly label: string
  readonly lightSrc: string
  readonly darkSrc: string
  readonly alt: string
  readonly caption: string
}

export const IOS_BETA_PHONE_SHOTS: readonly IosBetaPhoneShot[] = [
  {
    id: 'tasks',
    label: 'Tasks',
    lightSrc: '/hero-v2/iphone/light/tasks.webp',
    darkSrc: '/hero-v2/iphone/dark/tasks.webp',
    alt: 'memrynote on iPhone showing Tasks with overdue items, due dates, priorities and projects',
    caption: 'Due dates, priorities and projects, the same list as your desktop.'
  },
  {
    id: 'notes',
    label: 'Notes',
    lightSrc: '/hero-v2/iphone/light/notes.webp',
    darkSrc: '/hero-v2/iphone/dark/notes.webp',
    alt: 'memrynote on iPhone showing a Markdown note with tags, properties and cover photo',
    caption: 'Tags, properties and images, in the same Markdown note.'
  },
  {
    id: 'inbox',
    label: 'Inbox',
    lightSrc: '/hero-v2/iphone/light/inbox.webp',
    darkSrc: '/hero-v2/iphone/dark/inbox.webp',
    alt: 'memrynote on iPhone showing the Inbox with clipped links, photos and voice memos',
    caption: 'Links, photos and voice memos, sorted when you are ready.'
  },
  {
    id: 'journal',
    label: 'Journal',
    lightSrc: '/hero-v2/iphone/light/journal.webp',
    darkSrc: '/hero-v2/iphone/dark/journal.webp',
    alt: 'memrynote on iPhone showing the Daily Journal with calendar strip and reflections',
    caption: 'One page a day, with its links and tasks.'
  },
  {
    id: 'home',
    label: 'Calendar',
    lightSrc: '/hero-v2/iphone/light/home.webp',
    darkSrc: '/hero-v2/iphone/dark/home.webp',
    alt: 'memrynote on iPhone showing today’s schedule with events and tasks together',
    caption: 'Your day with events and tasks together.'
  },
  {
    id: 'library',
    label: 'Vault',
    lightSrc: '/hero-v2/iphone/light/library.webp',
    darkSrc: '/hero-v2/iphone/dark/library.webp',
    alt: 'memrynote on iPhone showing vault folders, bookmarks and tags',
    caption: 'The same folders, synced and end-to-end encrypted.'
  }
]

export const IN_THE_BETA_ITEMS = [
  { title: 'Notes', detail: 'Write and edit, with tags and properties' },
  { title: 'Tasks', detail: 'Plan and check off, same list as desktop' },
  { title: 'Journal', detail: 'One page a day, with its links and tasks' },
  { title: 'Calendar', detail: 'Your day with events and tasks together' },
  { title: 'Search', detail: 'Across notes, tasks and journal' },
  { title: 'Share to Inbox', detail: 'Links, photos and files from any app' },
  { title: 'Voice memos', detail: 'Turned into text on the phone' },
  { title: 'Same vault', detail: 'Synced with macOS, Windows and Linux when sync is on' }
] as const

export const DESKTOP_ONLY_ITEMS = ['Home boards', 'Graph', 'Canvas', 'Agent Chat'] as const

export const DONE_MESSAGE = {
  success:
    'You’re in. Apple is sending your TestFlight invite to that address. Check your spam folder if it does not show up.',
  resent:
    'You were already invited, so Apple is sending your TestFlight invite again. Check your spam folder if it does not show up.',
  joined:
    'You already joined the beta with this address. Open the TestFlight app on your iPhone to install or update memrynote.'
} as const
