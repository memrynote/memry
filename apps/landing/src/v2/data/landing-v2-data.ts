import type {
  AgentThreadSpec,
  CalendarSource,
  CaptureCardSpec,
  DemoTabSpec,
  FaqEntry,
  FeatureModuleSpec,
  GraphEdge,
  GraphNode,
  HeroWord,
  ImportAppSpec,
  PlanDayId,
  PricingPlanSpec,
  ScheduledEvent,
  UnscheduledTask
} from '../types'

export const V2_NAV_LINKS = [
  { label: 'How it works', href: '#v2-capture' },
  { label: 'Agent', href: '#v2-agent' },
  { label: 'Privacy', href: '#v2-own' },
  { label: 'Pricing', href: '#v2-pricing' },
  { label: 'FAQ', href: '#v2-faq' }
] as const

export const HERO_ROTATING_WORDS: readonly HeroWord[] = [
  {
    id: 'notes',
    word: 'notes,',
    iconSrc: '/mascots/notes.webp',
    darkIconSrc: '/mascots/notes-dark.webp',
    iconAlt: 'Notes icon'
  },
  {
    id: 'inbox',
    word: 'inbox,',
    iconSrc: '/mascots/inbox.webp',
    darkIconSrc: '/mascots/inbox-dark.webp',
    iconAlt: 'Inbox icon'
  },
  {
    id: 'tasks',
    word: 'tasks,',
    iconSrc: '/mascots/tasks.webp',
    darkIconSrc: '/mascots/tasks-dark.webp',
    iconAlt: 'Tasks icon'
  },
  {
    id: 'journal',
    word: 'journal,',
    iconSrc: '/mascots/journal.webp',
    darkIconSrc: '/mascots/journal-dark.webp',
    iconAlt: 'Journal icon'
  },
  {
    id: 'calendar',
    word: 'calendar,',
    iconSrc: '/mascots/calendar.webp',
    darkIconSrc: '/mascots/calendar-dark.webp',
    iconAlt: 'Calendar icon'
  }
] as const

export const DEMO_TABS: readonly DemoTabSpec[] = [
  {
    id: 'notes',
    label: 'Notes',
    lightSrc: '/hero-v2/light/notes.webp',
    darkSrc: '/hero-v2/dark/notes.webp',
    alt: 'MemryNote Notes editor showing a cover photo, tags, wiki-links, callout, and itinerary table in Markdown',
    companion: {
      kind: 'ipad',
      side: 'end',
      lightSrc: '/hero-v2/ipad/light/notes.webp',
      darkSrc: '/hero-v2/ipad/dark/notes.webp',
      alt: 'MemryNote iPad landscape split view showing collections, tags, and Lisbon Notes with cover photo and callout'
    }
  },
  {
    id: 'inbox',
    label: 'Inbox',
    lightSrc: '/hero-v2/light/inbox.webp',
    darkSrc: '/hero-v2/dark/inbox.webp',
    alt: 'MemryNote Inbox with voice memos, links, images, PDFs, and an open audio waveform player with local transcription',
    companion: {
      kind: 'iphone',
      side: 'end',
      lightSrc: '/hero-v2/iphone/light/inbox.webp',
      darkSrc: '/hero-v2/iphone/dark/inbox.webp',
      alt: 'MemryNote iPhone Inbox showing voice memos, links, clips, and PDFs ready to file'
    }
  },
  {
    id: 'tasks',
    label: 'Tasks',
    lightSrc: '/hero-v2/light/tasks.webp',
    darkSrc: '/hero-v2/dark/tasks.webp',
    alt: 'MemryNote Tasks view organized by overdue, today, and upcoming with an open task drawer and sub-issues',
    companion: {
      kind: 'iphone',
      side: 'end',
      lightSrc: '/hero-v2/iphone/light/tasks.webp',
      darkSrc: '/hero-v2/iphone/dark/tasks.webp',
      alt: 'MemryNote iPhone Tasks list showing overdue, today, project badges, priorities, and subtasks'
    }
  },
  {
    id: 'journal',
    label: 'Journal',
    lightSrc: '/hero-v2/light/journal.webp',
    darkSrc: '/hero-v2/dark/journal.webp',
    alt: 'MemryNote Daily Journal with wiki-links, embedded 30-day sleep chart, and right day panel calendar',
    companion: {
      kind: 'iphone',
      side: 'end',
      lightSrc: '/hero-v2/iphone/light/journal.webp',
      darkSrc: '/hero-v2/iphone/dark/journal.webp',
      alt: 'MemryNote iPhone daily journal for Wednesday, December 23 synced with desktop'
    }
  },
  {
    id: 'calendar',
    label: 'Calendar',
    lightSrc: '/hero-v2/light/calendar.webp',
    darkSrc: '/hero-v2/dark/calendar.webp',
    alt: 'MemryNote Calendar week view combining multi-day events, daytime schedule blocks, and due tasks'
  },
  {
    id: 'home',
    label: 'Home',
    lightSrc: '/hero-v2/light/home.webp',
    darkSrc: '/hero-v2/dark/home.webp',
    alt: 'MemryNote Home dashboard with today tasks, calendar agenda, sleep trend chart, and live inbox widgets',
    companion: {
      kind: 'iphone',
      lightSrc: '/hero-v2/iphone/light/home.webp',
      darkSrc: '/hero-v2/iphone/dark/home.webp',
      alt: 'MemryNote iPhone calendar and daily agenda view synced with the same vault'
    }
  },
  {
    id: 'canvas',
    label: 'Canvas',
    lightSrc: '/hero-v2/light/canvas.webp',
    darkSrc: '/hero-v2/dark/canvas.webp',
    alt: 'MemryNote spatial Canvas whiteboard combining photos, live note and task cards, calendar events, and connectors'
  },
  {
    id: 'agent',
    label: 'Agent',
    lightSrc: '/hero-v2/light/agent.webp',
    darkSrc: '/hero-v2/dark/agent.webp',
    alt: 'MemryNote Agent running vault MCP tools and proposing an inline note diff awaiting approval'
  }
] as const

export const CAPTURE_CARDS: readonly CaptureCardSpec[] = [
  { id: 'link', kind: 'link', label: 'Link', age: '19m', folder: 'Recipes' },
  { id: 'voice', kind: 'voice', label: 'Voice', age: '2h', folder: 'Lisbon' },
  { id: 'clip', kind: 'clip', label: 'Clip', age: '5h', folder: 'Travel' },
  { id: 'image', kind: 'image', label: 'Image', age: 'Mon', folder: 'Home' },
  { id: 'post', kind: 'post', label: 'Post', age: 'Sun', folder: 'Writing' },
  { id: 'pdf', kind: 'pdf', label: 'PDF', age: '2d', folder: 'Home admin' }
] as const

export const GRAPH_NODES: readonly GraphNode[] = [
  {
    id: 'lisbon',
    x: 146,
    y: 120,
    r: 9,
    kind: 'note',
    label: 'Lisbon Notes',
    labelX: 155,
    labelY: 114,
    featured: true
  },
  { id: 'alfama', x: 60, y: 60, r: 6, kind: 'note' },
  {
    id: 'sardines',
    x: 240,
    y: 52,
    r: 6,
    kind: 'task',
    label: 'Book sardines',
    labelX: 136,
    labelY: 60
  },
  { id: 'aug7', x: 250, y: 150, r: 7, kind: 'day', label: 'Aug 7', labelX: 254, labelY: 144 },
  { id: 'ferry', x: 70, y: 190, r: 6, kind: 'task' },
  { id: 'travel', x: 200, y: 230, r: 8, kind: 'tag', label: '#travel', labelX: 207, labelY: 221 },
  { id: 'pack', x: 30, y: 120, r: 4, kind: 'task' },
  { id: 'cacilhas', x: 280, y: 220, r: 4, kind: 'note' },
  { id: 'aug8', x: 110, y: 250, r: 5, kind: 'day' },
  { id: 'tram', x: 190, y: 30, r: 4, kind: 'note' },
  { id: 'taxi', x: 290, y: 95, r: 4, kind: 'task' },
  { id: 'guide', x: 20, y: 240, r: 4, kind: 'note' }
] as const

export const GRAPH_EDGES: readonly GraphEdge[] = [
  ['lisbon', 'alfama'],
  ['lisbon', 'sardines'],
  ['lisbon', 'aug7'],
  ['lisbon', 'ferry'],
  ['lisbon', 'travel'],
  ['alfama', 'pack'],
  ['travel', 'cacilhas'],
  ['travel', 'aug8'],
  ['sardines', 'tram'],
  ['aug7', 'taxi'],
  ['ferry', 'guide'],
  ['alfama', 'tram'],
  ['travel', 'aug7'],
  ['ferry', 'aug8']
] as const

export const PLAN_DAYS: readonly {
  readonly id: PlanDayId
  readonly short: string
  readonly date: string
  readonly today?: boolean
  readonly weekend?: boolean
}[] = [
  { id: 'mon', short: 'Mon', date: '3' },
  { id: 'tue', short: 'Tue', date: '4' },
  { id: 'wed', short: 'Wed', date: '5', today: true },
  { id: 'thu', short: 'Thu', date: '6' },
  { id: 'fri', short: 'Fri', date: '7' },
  { id: 'sat', short: 'Sat', date: '8', weekend: true },
  { id: 'sun', short: 'Sun', date: '9', weekend: true }
] as const

export const PLAN_UNSCHEDULED_TASKS: readonly UnscheduledTask[] = [
  { id: 'sardine', title: 'Book the sardine place', defaultDay: 'fri' },
  { id: 'museum', title: 'Renew museum pass' },
  { id: 'mom', title: 'Call Mom' }
] as const

export const PLAN_INITIAL_EVENTS: readonly ScheduledEvent[] = [
  {
    id: 'deep-mon',
    day: 'mon',
    title: 'Deep work',
    time: '9–11 AM',
    topPx: 2,
    heightPx: 41,
    tone: 'calendar'
  },
  {
    id: 'taxi-tue',
    day: 'tue',
    title: 'Book taxi',
    topPx: 46,
    heightPx: 24,
    tone: 'task'
  },
  {
    id: 'deep-wed',
    day: 'wed',
    title: 'Deep work',
    time: '9–11 AM',
    topPx: 2,
    heightPx: 41,
    tone: 'calendar'
  },
  {
    id: 'coffee-thu',
    day: 'thu',
    title: 'Coffee with R.',
    time: '12:30 PM',
    topPx: 79,
    heightPx: 30,
    tone: 'calendar'
  },
  {
    id: 'pack-thu',
    day: 'thu',
    title: 'Pack bags',
    topPx: 134,
    heightPx: 24,
    tone: 'task'
  },
  {
    id: 'dinner-fri',
    day: 'fri',
    title: 'Dinner with Mina',
    time: '7 PM',
    topPx: 222,
    heightPx: 30,
    tone: 'calendar'
  },
  {
    id: 'ferry-sat',
    day: 'sat',
    title: 'Ferry to Cacilhas',
    time: '10 AM',
    topPx: 24,
    heightPx: 30,
    tone: 'calendar'
  }
] as const

export const CALENDAR_SOURCES: readonly CalendarSource[] = [
  {
    id: 'work',
    name: 'Work',
    detail: 'Google · two-way',
    badgeBg: '#4285F4',
    badgeText: 'G',
    initialEnabled: true,
    icon: 'letter'
  },
  {
    id: 'personal',
    name: 'Personal',
    detail: 'CalDAV',
    badgeBg: '#5B7F6A',
    badgeText: 'C',
    initialEnabled: true,
    icon: 'letter'
  },
  {
    id: 'holidays',
    name: 'Holidays',
    detail: 'ICS feed',
    badgeBg: '#8E8984',
    badgeText: '↓',
    initialEnabled: false,
    icon: 'arrow'
  },
  {
    id: 'device',
    name: 'Local calendar',
    detail: 'On this device',
    badgeBg: '#1D2521',
    badgeText: '',
    initialEnabled: true,
    icon: 'device'
  }
] as const

export const SLEEP_CHART_VALUES: readonly { readonly day: string; readonly hours: number }[] = [
  { day: 'Jul 9', hours: 6.8 },
  { day: 'Jul 10', hours: 6.1 },
  { day: 'Jul 11', hours: 7.5 },
  { day: 'Jul 12', hours: 7.9 },
  { day: 'Jul 13', hours: 6.6 },
  { day: 'Jul 14', hours: 5.5 },
  { day: 'Jul 15', hours: 7.1 },
  { day: 'Jul 16', hours: 7.6 },
  { day: 'Jul 17', hours: 8.1 },
  { day: 'Jul 18', hours: 6.9 },
  { day: 'Jul 19', hours: 6.3 },
  { day: 'Jul 20', hours: 6.7 },
  { day: 'Jul 21', hours: 7.4 },
  { day: 'Jul 22', hours: 7.8 },
  { day: 'Jul 23', hours: 5.9 },
  { day: 'Jul 24', hours: 5.6 },
  { day: 'Jul 25', hours: 7.0 },
  { day: 'Jul 26', hours: 7.3 },
  { day: 'Jul 27', hours: 7.7 },
  { day: 'Jul 28', hours: 7.1 },
  { day: 'Jul 29', hours: 6.5 },
  { day: 'Jul 30', hours: 6.8 },
  { day: 'Jul 31', hours: 7.6 },
  { day: 'Aug 1', hours: 8.0 },
  { day: 'Aug 2', hours: 7.2 },
  { day: 'Aug 3', hours: 6.1 },
  { day: 'Aug 4', hours: 6.7 },
  { day: 'Aug 5', hours: 7.5 },
  { day: 'Aug 6', hours: 7.8 },
  { day: 'Aug 7', hours: 7.3 }
] as const

export const AGENT_THREADS: readonly AgentThreadSpec[] = [
  {
    id: 'lisbon',
    title: 'Lisbon, three days',
    prompt:
      'Turn everything I saved about Lisbon into a three-day plan in Lisbon Notes. Keep Friday dinner.',
    tools: [
      { tool: 'vault_search_notes', arg: '“Lisbon”', result: '9 notes' },
      { tool: 'vault_list_inbox_items', arg: 'tag: travel', result: '4 captures' },
      { tool: 'vault_read_note', arg: 'Lisbon Notes', result: 'read' }
    ],
    proposalTitle: 'Wants to edit Lisbon Notes',
    additions: 24,
    deletions: 2,
    proposalSummary:
      'Adds “Friday / Saturday / Sunday” with the ferry, Tram 28 and your dinner at 8:00 PM.',
    appliedSummary: 'Updated Lisbon Notes.md (+24, −2) with Friday–Sunday schedule.'
  },
  {
    id: 'inbox',
    title: 'Sort this week’s inbox',
    prompt: 'Group my 6 unread inbox captures by folder and suggest tasks for anything actionable.',
    tools: [
      { tool: 'vault_list_inbox_items', arg: 'status: open', result: '6 items' },
      { tool: 'vault_list_folders', arg: 'depth: 2', result: '11 folders' },
      { tool: 'vault_propose_filing', arg: 'batch: 6', result: 'ready' }
    ],
    proposalTitle: 'Wants to file 4 captures & add 2 tasks',
    additions: 14,
    deletions: 0,
    proposalSummary:
      'Files clips to Recipes, Travel and Home; queues “Book sardine place” and “Buy basil”.',
    appliedSummary: 'Filed 4 items and created 2 tasks in Inbox.'
  },
  {
    id: 'may',
    title: 'What did I read in May?',
    prompt: 'Summarize the books and essays I clipped in May with links back to the source notes.',
    tools: [
      { tool: 'vault_search_notes', arg: 'month: 2026-05', result: '12 notes' },
      { tool: 'vault_read_properties', arg: 'tag: reading', result: '5 books' }
    ],
    proposalTitle: 'Wants to create May Reading Digest',
    additions: 31,
    deletions: 0,
    proposalSummary:
      'Creates a reading/May 2026 Digest.md note linking Four Thousand Weeks and 4 essays.',
    appliedSummary: 'Created reading/May 2026 Digest.md with 5 backlinks.'
  }
] as const

export const IMPORT_WHEEL_APPS: readonly ImportAppSpec[] = [
  { id: 'notion', name: 'Notion', logoSrc: '/compare-logos/notion.png' },
  { id: 'obsidian', name: 'Obsidian', logoSrc: '/compare-logos/obsidian.svg' },
  { id: 'bear', name: 'Bear', logoSrc: '/compare-logos/bear.png' },
  { id: 'apple-notes', name: 'Apple Notes', logoSrc: '/compare-logos/apple-notes.png' },
  { id: 'evernote', name: 'Evernote', logoSrc: '/compare-logos/evernote.svg' },
  { id: 'todoist', name: 'Todoist', logoSrc: '/compare-logos/todoist.jpg' },
  { id: 'roam', name: 'Roam', logoSrc: '/compare-logos/roam-research.png' },
  { id: 'google-keep', name: 'Google Keep', logoSrc: '/compare-logos/google-keep.svg' },
  { id: 'ticktick', name: 'TickTick', logoSrc: '/compare-logos/ticktick.jpg' },
  { id: 'onenote', name: 'OneNote', logoSrc: '/compare-logos/onenote.png' },
  { id: 'noteplan', name: 'NotePlan', logoSrc: '/compare-logos/noteplan.png' },
  { id: 'day-one', name: 'Day One', logoSrc: '/compare-logos/day-one.png' }
] as const

export const FEATURE_MODULES: readonly FeatureModuleSpec[] = [
  {
    id: 'inbox',
    label: 'Inbox',
    description: 'Capture now, file later',
    defaultEnabled: true
  },
  {
    id: 'journal',
    label: 'Journal',
    description: 'A page for every day',
    defaultEnabled: true
  },
  {
    id: 'tasks',
    label: 'Tasks',
    description: 'Projects, due dates, repeats',
    defaultEnabled: true
  },
  {
    id: 'calendar',
    label: 'Calendar',
    description: 'Events and scheduled tasks',
    defaultEnabled: false
  },
  {
    id: 'graph',
    label: 'Graph',
    description: 'See how notes connect',
    defaultEnabled: true
  },
  {
    id: 'canvas',
    label: 'Canvas',
    description: 'Boards of live cards',
    defaultEnabled: false
  }
] as const

export const PRICING_PLANS: readonly PricingPlanSpec[] = [
  {
    id: 'free',
    badge: 'Free',
    price: '$0',
    unit: '',
    cardUnit: 'forever on your device',
    title: 'Free',
    line1: 'On your device',
    line2: 'No account'
  },
  {
    id: 'plus',
    badge: 'Plus',
    price: '$4',
    unit: '/mo',
    cardUnit: '/ month, billed yearly',
    title: 'Plus',
    line1: '1 GB sync, 1 vault',
    line2: '30-day history'
  },
  {
    id: 'pro',
    badge: 'Pro',
    price: '$8',
    unit: '/mo',
    cardUnit: '/ month, billed yearly',
    title: 'Pro',
    popular: true,
    line1: '10 GB sync, 10 vaults',
    line2: '1-year history'
  },
  {
    id: 'believer',
    badge: 'Believer',
    price: '$500',
    unit: 'once',
    cardUnit: 'one-time · founding supporter',
    title: 'Believer',
    line1: '50 GB, unlimited vaults',
    line2: 'Founding supporter, limited'
  }
] as const

export const V2_FAQ_ITEMS: readonly FaqEntry[] = [
  {
    id: 'what-is-memrynote',
    question: 'What is memrynote?',
    answer:
      'A desktop app for notes, tasks, journal, inbox and calendar. Everything lives on your device as Markdown files and a local database, and it is encrypted before it syncs.'
  },
  {
    id: 'account',
    question: 'Do I need an account?',
    answer:
      'No. Download the app, pick a folder on your computer for your vault, and start writing. You only create an account if you choose to turn on end-to-end encrypted Sync between devices.'
  },
  {
    id: 'server-sees',
    question: 'What does your server see?',
    answer:
      'Only ciphertext and the routing metadata needed to sync it (item IDs, byte sizes, change timestamps, and folder/tag identifiers). Notes, tasks, journals, and attachments are encrypted with XChaCha20-Poly1305 on your device using keys derived from your recovery phrase, which never leaves your devices.'
  },
  {
    id: 'ai',
    question: 'Which AI does it use, and can I turn it off?',
    answer:
      'AI is optional and can be switched off cleanly. When enabled, memrynote uses the agent CLIs already on your machine (Claude Code, Codex, Antigravity) or a local model via Ollama, LM Studio, or llama.cpp. Voice memos transcribe locally with Whisper, and external MCP tools get read-only access while edits ask for your approval.'
  },
  {
    id: 'import',
    question: 'Can I bring my notes from Notion or Obsidian?',
    answer:
      'Yes. memrynote ships with 17 importers — including Markdown folders and Obsidian vaults, Notion, Evernote, OneNote, Apple Notes, Apple Journal, Bear, Roam Research, Google Keep, NotePlan, Readwise, Todoist, TickTick, Raindrop, HTML, and CSV — preserving folders, tags, and dates.'
  },
  {
    id: 'stop-paying',
    question: 'What happens if I stop paying?',
    answer:
      'Hosted sync pauses, and the app keeps working locally with every note, task, journal entry, and file already on your disk. Your notes are plain Markdown files in your own folder — nothing is locked behind a subscription.'
  },
  {
    id: 'phone-app',
    question: 'Is there a phone app?',
    answer:
      'An iPhone and iPad app is in private beta on TestFlight (join the beta list at memrynote.com/ios-beta). Android is coming soon.',
    link: {
      label: 'memrynote.com/ios-beta',
      to: '/ios-beta'
    }
  },
  {
    id: 'computers',
    question: 'Which computers does it run on?',
    answer:
      'macOS (Apple Silicon and Intel), Windows, and Linux. A command-line tool ships with the desktop app, and the Web Clipper works in Chrome and Firefox.'
  }
] as const
