import type { V2FaqItem, V2WorksWithCard } from '@/v2/components/V2InnerPrimitives'

export interface FolderViewRow {
  readonly id: string
  readonly name: string
  readonly status: 'Booked' | 'Planning' | 'Idea' | 'Done'
  readonly statusTone: 'sage' | 'peach' | 'stone' | 'lilac'
  readonly dateLabel: string
  readonly dateOrder: number
  readonly budget: number
  readonly nights: number | null
  readonly summary: string
}

export const FOLDER_VIEW_ROWS: readonly FolderViewRow[] = [
  {
    id: 'lisbon',
    name: 'Lisbon weekend',
    status: 'Booked',
    statusTone: 'sage',
    dateLabel: 'Aug 7',
    dateOrder: 1,
    budget: 640,
    nights: 2,
    summary: 'Alfama, ferry to Cacilhas, dinner with Mina.'
  },
  {
    id: 'cacilhas',
    name: 'Cacilhas day trip',
    status: 'Done',
    statusTone: 'lilac',
    dateLabel: 'Aug 8',
    dateOrder: 2,
    budget: 40,
    nights: null,
    summary: 'River ferry, lunch by the pier, back before sunset.'
  },
  {
    id: 'istanbul',
    name: 'Istanbul weekend',
    status: 'Planning',
    statusTone: 'peach',
    dateLabel: 'Sep 18',
    dateOrder: 3,
    budget: 520,
    nights: 2,
    summary: 'Kadikoy morning coffee, ferry to Karakoy.'
  },
  {
    id: 'porto',
    name: 'Porto, the slow version',
    status: 'Idea',
    statusTone: 'stone',
    dateLabel: 'Oct 2',
    dateOrder: 4,
    budget: 900,
    nights: 4,
    summary: 'Four days, bookshops, train along the Douro.'
  }
] as const

export const FOLDER_VIEW_ROWS_BY_BUDGET: readonly FolderViewRow[] = [
  FOLDER_VIEW_ROWS[3],
  FOLDER_VIEW_ROWS[0],
  FOLDER_VIEW_ROWS[2],
  FOLDER_VIEW_ROWS[1]
] as const

export interface SlashBlockOption {
  readonly id: string
  readonly label: string
  readonly tag?: string
  readonly preview: string
  readonly iconPath: string
}

export const SLASH_BLOCK_OPTIONS: readonly SlashBlockOption[] = [
  {
    id: 'table',
    label: 'Table',
    preview: 'Sortable rows & columns, saved as plain Markdown.',
    iconPath: 'M3 5h18v14H3zM3 10h18M9 5v14'
  },
  {
    id: 'code',
    label: 'Code block',
    preview: 'Fenced code with syntax highlighting for 40+ languages.',
    iconPath: 'm8 8-4 4 4 4M16 8l4 4-4 4'
  },
  {
    id: 'math',
    label: 'Math',
    tag: 'KaTeX',
    preview: 'Inline and display LaTeX equations rendered locally.',
    iconPath: 'M5 19 12 5l7 14M8 13h8'
  },
  {
    id: 'diagram',
    label: 'Diagram',
    tag: 'Mermaid',
    preview: 'Flowcharts, sequences and state diagrams from text.',
    iconPath: 'M5 5h5v5H5zM14 14h5v5h-5zM10 7.5h4v9'
  },
  {
    id: 'whiteboard',
    label: 'Whiteboard',
    preview: 'Embed a spatial canvas block right inside a note.',
    iconPath: 'M4 18c4-8 8 4 16-10'
  },
  {
    id: 'view',
    label: 'View',
    tag: 'Live list',
    preview: 'Query any folder or tag live as a table, list or gallery.',
    iconPath: 'M4 6h16M4 12h16M4 18h10'
  }
] as const

export interface SnapshotItem {
  readonly id: string
  readonly label: string
  readonly words: number
  readonly excerpt: string
}

export const VERSION_SNAPSHOTS: readonly SnapshotItem[] = [
  {
    id: 'snap-1',
    label: 'Today, 14:32',
    words: 412,
    excerpt: 'Added Cacilhas ferry times and Sunday beach note for Mina.'
  },
  {
    id: 'snap-2',
    label: 'Today, 11:05',
    words: 356,
    excerpt: 'Booked Tasca do Alfama for 20:00 and linked Lisbon Notes.'
  },
  {
    id: 'snap-3',
    label: 'Yesterday, 22:10',
    words: 298,
    excerpt: 'Drafted Friday morning walk and Tram 28 stops.'
  },
  {
    id: 'snap-4',
    label: 'Aug 5, 09:41',
    words: 120,
    excerpt: 'Initial weekend outline and hotel confirmation.'
  }
] as const

export const NOTES_WORKS_WITH: readonly V2WorksWithCard[] = [
  {
    label: 'Inbox',
    title: 'File captures straight into notes',
    description: 'File a capture into a folder or an existing note with one key.',
    to: '/features/inbox',
    badgeTone: 'peach'
  },
  {
    label: 'Journal',
    title: 'Daily pages linked to your vault',
    description: 'Link a day to the notes you wrote about. It shows up in their backlinks.',
    to: '/features/journal',
    badgeTone: 'lilac'
  },
  {
    label: 'Tasks',
    title: 'Checkboxes become real tasks',
    description: 'Checkboxes in notes appear in Tasks. Tasks link back with [[note]].',
    to: '/features/tasks',
    badgeTone: 'sky'
  }
] as const

export const NOTES_FAQ: readonly V2FaqItem[] = [
  {
    id: 'plain-markdown',
    question: 'Are my notes really plain Markdown files?',
    answer:
      'Yes. Every note is a .md file in a vault folder you pick, with its properties in YAML frontmatter. Open the same files in Obsidian, iA Writer, VS Code or any text editor. The .memry folder beside them holds the search index.'
  },
  {
    id: 'rename-links',
    question: 'Do links break if I rename a note?',
    answer:
      'No. memrynote tracks notes by identity and rewrites every [[wikilink]] across your notes, journal days and task descriptions automatically when you rename a file.'
  },
  {
    id: 'external-editor',
    question: 'Can I edit notes in another editor while memrynote is open?',
    answer:
      'Yes. memrynote watches the vault folder, so edits made in VS Code, iA Writer or any external editor appear in the app. Changes made while memrynote is closed are indexed at the next launch.'
  },
  {
    id: 'import-obsidian-notion',
    question: 'Can I bring my notes from Obsidian or Notion?',
    answer:
      'Obsidian vaults open directly because they share the same .md files and [[wikilink]] syntax. For Notion, export as HTML or Markdown and run Settings → Import to preserve folders, links and database properties as frontmatter.'
  },
  {
    id: 'notes-encrypted',
    question: 'Are my notes encrypted?',
    answer:
      'On disk your notes stay plain Markdown so any editor can open them (use FileVault, BitLocker or LUKS for disk encryption). When you turn on sync, each note is encrypted on your device with XChaCha20-Poly1305 before upload, so the server stores ciphertext and never holds your keys.'
  },
  {
    id: 'version-history',
    question: 'How does version history work?',
    answer:
      'Snapshots save locally as you write, and you can inspect older versions side by side and restore any point in one click. Every snapshot stays inside your local vault.'
  }
] as const
