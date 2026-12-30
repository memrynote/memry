import type { V2FaqItem, V2WorksWithCard } from '../../components/V2InnerPrimitives'

export const DOCS_CLI_URL = 'https://docs.memrynote.com/user-guide/cli-reference'

export type TerminalLine =
  | { readonly kind: 'prompt'; readonly text: string }
  | { readonly kind: 'out'; readonly text: string }
  | { readonly kind: 'err'; readonly text: string }

export interface HeroTerminalTab {
  readonly id: string
  readonly label: string
  readonly copyCommand: string
  readonly lines: readonly TerminalLine[]
}

export const HERO_TERMINAL_TABS: readonly HeroTerminalTab[] = [
  {
    id: 'session',
    label: '~ — zsh',
    copyCommand: "memrynote --json tasks today | jq -r '.[].title'",
    lines: [
      { kind: 'prompt', text: 'memrynote sync status' },
      { kind: 'out', text: '{' },
      { kind: 'out', text: '  "status": "idle",' },
      { kind: 'out', text: '  "pendingCount": 0,' },
      { kind: 'out', text: '  "lastSyncAt": 1784043512000' },
      { kind: 'out', text: '}' },
      { kind: 'prompt', text: "memrynote --json tasks today | jq -r '.[].title'" },
      { kind: 'out', text: 'Book the sardine place in Alfama' },
      { kind: 'out', text: 'Ride Tram 28 up to Graça' },
      { kind: 'out', text: 'Pack light layers and charger' },
      {
        kind: 'prompt',
        text: 'memrynote tasks create "Ferry to Cacilhas" --due 2026-07-18 --tag lisbon'
      },
      { kind: 'out', text: '{' },
      { kind: 'out', text: '  "id": "task_k3Vq9xN2bT7w",' },
      { kind: 'out', text: '  "projectId": "project_Lq8sW2mZ0aRt",' },
      { kind: 'out', text: '  "statusId": null,' },
      { kind: 'out', text: '  "parentId": null,' },
      { kind: 'out', text: '  "title": "Ferry to Cacilhas",' },
      { kind: 'out', text: '  "description": null,' },
      { kind: 'out', text: '  "priority": 0,' },
      { kind: 'out', text: '  "position": 4,' },
      { kind: 'out', text: '  "dueDate": "2026-07-18",' },
      { kind: 'out', text: '  "dueTime": null,' },
      { kind: 'out', text: '  "durationMinutes": null' },
      { kind: 'out', text: '}' }
    ]
  },
  {
    id: 'notes',
    label: 'notes & journal',
    copyCommand: 'memrynote journal append 2026-07-18 "- shipped the CLI"',
    lines: [
      { kind: 'prompt', text: 'memrynote notes create "Weekly review"' },
      { kind: 'out', text: '{' },
      { kind: 'out', text: '  "id": "note_7ac1f9d2e0b4",' },
      { kind: 'out', text: '  "title": "Weekly review",' },
      { kind: 'out', text: '  "path": "notes/Weekly review.md"' },
      { kind: 'out', text: '}' },
      { kind: 'prompt', text: 'memrynote journal append 2026-07-18 "- shipped the CLI page"' },
      { kind: 'out', text: '{' },
      { kind: 'out', text: '  "date": "2026-07-18",' },
      { kind: 'out', text: '  "appended": true' },
      { kind: 'out', text: '}' },
      { kind: 'prompt', text: 'memrynote search "Lisbon" --limit 3' },
      { kind: 'out', text: '[ "notes/Lisbon Notes.md", "journal/2026-07-18.md" ]' }
    ]
  },
  {
    id: 'tasks',
    label: 'tasks & inbox',
    copyCommand: 'memrynote tasks create "Review PR" --tag work',
    lines: [
      { kind: 'prompt', text: 'memrynote tasks create "Review PR" --tag work' },
      { kind: 'out', text: '{ "id": "task_9f3c2a1b", "title": "Review PR", "tags": ["work"] }' },
      { kind: 'prompt', text: 'memrynote inbox list --limit 3' },
      { kind: 'out', text: '[' },
      { kind: 'out', text: '  { "id": "inb_01", "title": "A local’s guide to Lisbon" },' },
      { kind: 'out', text: '  { "id": "inb_02", "title": "Four Thousand Weeks" }' },
      { kind: 'out', text: ']' }
    ]
  }
]

export interface CliCommandEntry {
  readonly name: string
  readonly primary?: boolean
  readonly example: string
  readonly summary: string
}

// All 26 top-level commands mirrored from apps/cli/src/run.ts.
export const CLI_COMMANDS: readonly CliCommandEntry[] = [
  {
    name: 'vault',
    example: 'memrynote vault list',
    summary: 'Inspect vaults and default vault path'
  },
  {
    name: 'notes',
    primary: true,
    example: 'memrynote notes create "Standup"',
    summary: 'Create, read, list and update Markdown notes'
  },
  { name: 'folders', example: 'memrynote folders list', summary: 'List and create vault folders' },
  {
    name: 'properties',
    example: 'memrynote properties list',
    summary: 'Read and set typed frontmatter properties'
  },
  {
    name: 'folder-view',
    example: 'memrynote folder-view get Travel',
    summary: 'Query folder database views and columns'
  },
  {
    name: 'tasks',
    primary: true,
    example: 'memrynote tasks today',
    summary: 'List, create, complete and filter tasks'
  },
  {
    name: 'projects',
    example: 'memrynote projects list',
    summary: 'Manage task projects and statuses'
  },
  {
    name: 'inbox',
    primary: true,
    example: 'memrynote inbox list',
    summary: 'Capture, inspect, snooze and file inbox items'
  },
  {
    name: 'journal',
    primary: true,
    example: 'memrynote journal append 2026-07-18 "- shipped"',
    summary: 'Read and append to daily journal files'
  },
  { name: 'tags', example: 'memrynote tags list', summary: 'List, rename and inspect vault tags' },
  {
    name: 'settings',
    example: 'memrynote settings get',
    summary: 'Inspect and update vault settings'
  },
  {
    name: 'locale',
    example: 'memrynote locale get',
    summary: 'Inspect and change language preferences'
  },
  {
    name: 'reminders',
    example: 'memrynote reminders list',
    summary: 'List and schedule reminders'
  },
  {
    name: 'templates',
    example: 'memrynote templates list',
    summary: 'List and apply note templates'
  },
  {
    name: 'bookmarks',
    example: 'memrynote bookmarks list',
    summary: 'List and toggle bookmarked items'
  },
  {
    name: 'saved-filters',
    example: 'memrynote saved-filters list',
    summary: 'Run saved task and note filters'
  },
  {
    name: 'calendar',
    primary: true,
    example: 'memrynote calendar list --today',
    summary: 'Query calendar events and connected sources'
  },
  {
    name: 'sync',
    primary: true,
    example: 'memrynote sync status',
    summary: 'Check sync state, pending queue and devices'
  },
  {
    name: 'agent',
    example: 'memrynote agent status',
    summary: 'Inspect local AI agent and MCP configuration'
  },
  {
    name: 'graph',
    example: 'memrynote graph backlinks "Lisbon Notes"',
    summary: 'Inspect wiki-links and backlinks'
  },
  {
    name: 'search',
    primary: true,
    example: 'memrynote search "Lisbon"',
    summary: 'Full-text search across the vault'
  },
  {
    name: 'canvas',
    example: 'memrynote canvas list',
    summary: 'List and inspect .excalidraw canvases'
  },
  {
    name: 'home-pages',
    example: 'memrynote home-pages list',
    summary: 'Inspect custom Home boards'
  },
  { name: 'icons', example: 'memrynote icons list', summary: 'Inspect folder and note icons' },
  {
    name: 'import',
    example: 'memrynote import markdown ./export',
    summary: 'Import notes and archives into your vault'
  },
  {
    name: 'readwise',
    example: 'memrynote readwise status',
    summary: 'Check and trigger Readwise highlight sync'
  }
]

export const JSON_PIPE_LINES: readonly TerminalLine[] = [
  { kind: 'prompt', text: 'memrynote --json tasks overdue | jq length' },
  { kind: 'out', text: '2' },
  { kind: 'prompt', text: "memrynote --json tasks list --tag lisbon | jq -r '.[].title'" },
  { kind: 'out', text: 'Book the sardine place in Alfama' },
  { kind: 'out', text: 'Ride Tram 28 up to Graça' },
  { kind: 'out', text: 'Ferry to Cacilhas' },
  { kind: 'prompt', text: 'memrynote tasks delete task_k3Vq9xN2bT7w' },
  { kind: 'err', text: 'Pass --yes to delete a task' },
  { kind: 'prompt', text: 'echo $?' },
  { kind: 'out', text: '1' }
]

export const CLI_WORKS_WITH: readonly V2WorksWithCard[] = [
  {
    label: 'Tasks',
    title: 'Tasks',
    description: 'Projects, statuses and repeats. Script any of it with tasks create.',
    to: '/features/tasks',
    badgeTone: 'peach'
  },
  {
    label: 'Journal',
    title: 'Journal',
    description: 'One Markdown file per day. Add a line to it with journal append.',
    to: '/features/journal',
    badgeTone: 'sage'
  },
  {
    label: 'AI Agent',
    title: 'AI agent',
    description: 'Ask in the app. The agent reads the same vault the command does.',
    to: '/features/ai-agent',
    badgeTone: 'lilac'
  }
]

export const CLI_FAQ: readonly V2FaqItem[] = [
  {
    id: 'install',
    question: 'How do I install it?',
    answer:
      'Install the desktop app, open Settings › Command Line and turn on Install memrynote command. It adds a small launcher to your PATH. There is nothing else to install.'
  },
  {
    id: 'app-open',
    question: 'Does the app need to be open?',
    answer:
      'For almost everything, no. Notes, tasks, journal, inbox, search, tags, templates and sync status open your local vault files and database directly. Only live actions like Sync now, device management and calendar sign-in need the desktop app open.'
  },
  {
    id: 'which-vault',
    question: 'Which vault does it use?',
    answer:
      'Your default vault from Settings › Command Line. Pass --vault <path> on any command to target another vault on disk.'
  },
  {
    id: 'output',
    question: 'What does the output look like?',
    answer:
      'Structured JSON. Add --json to any command for compact one-line output you can pipe straight into jq, fzf or your scripts. Errors print to stderr with exit code 1.'
  },
  {
    id: 'platforms',
    question: 'Does it work on Windows and Linux?',
    answer:
      'Yes. The CLI ships inside the desktop app on macOS, Windows and Linux, and installs onto your PATH from Settings › Command Line.'
  },
  {
    id: 'free',
    question: 'Is the command line free?',
    answer:
      'Yes. The CLI is included with the free desktop app—no account or paid Sync plan required.'
  }
]
