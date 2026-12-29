import {
  FAQ_ITEMS,
  FEATURES,
  GITHUB_URL,
  REDDIT_URL,
  DISCORD_URL,
  YOUTUBE_URL,
  TWITTER_DEV_URL
} from './constants'
import { V2_FAQ_ITEMS } from '../v2/data/landing-v2-data'
import { noteGuideMeta } from './note-guide-meta'
import { inboxGuideMeta } from './inbox-guide-meta'
import { journalGuideMeta } from './journal-guide-meta'
import { taskGuideMeta } from './task-guide-meta'

export const BASE_URL = 'https://memrynote.com'
export const SITE_NAME = 'memrynote'
export const ALTERNATE_SITE_NAMES = ['Memrynote', 'memrynote.com'] as const
// Brand handle (matches index.html). The founder's personal handle is TWITTER_DEV_URL in constants.
export const TWITTER_HANDLE = '@memrynote'
// Versioned by FILENAME, not a `?v=` query: Facebook and several scrapers ignore
// query strings on og:image, so a query bust is unreliable — a distinct path is not.
// To refresh the social card: export the new image to og-image-v3.png, bump this path
// and index.html, then FORCE a re-scrape. X/Facebook cache the preview per page URL for
// ~7 days and X retired its Card Validator, so editing the image URL alone won't refresh
// an already-cached card — share the page URL once with a throwaway query (e.g.
// memrynote.com/?r=1) to make the scraper treat it as new, or wait out the TTL.
const SOCIAL_IMAGE_PATH = '/og-image-v3.png'
export const SOCIAL_IMAGE_URL = `${BASE_URL}${SOCIAL_IMAGE_PATH}`
export const SOCIAL_IMAGE_WIDTH = '1200'
export const SOCIAL_IMAGE_HEIGHT = '630'
export const SOCIAL_IMAGE_ALT =
  'memrynote social preview with the headline Everything, in one private place.'

interface PageMeta {
  title: string
  description: string
  path: string
}

export const PAGE_META: Record<string, PageMeta> = {
  home: {
    title: 'memrynote: Notes, tasks & journal in one local-first app',
    description:
      'A local-first PKM that replaces your note app, task manager, and journal. Open source, end-to-end encrypted, yours forever.',
    path: '/'
  },
  testimonials: {
    title: 'User Testimonials | memrynote',
    description:
      'Read what people say about using memrynote for their notes, tasks, and daily journals.',
    path: '/testimonials'
  },
  features: {
    title: 'All Features A–Z — Notes, Tasks, Journal, Calendar & Local AI | memrynote',
    description:
      'Browse memrynote features and step-by-step guides for notes, inbox, tasks, journal, calendar, canvas and optional AI.',
    path: '/features'
  },
  slashCommands: {
    title: 'Insert blocks with slash commands — memrynote desktop guide',
    description:
      'Type / in a desktop note to find a block or turn an existing line into a checklist item without retyping it.',
    path: '/features/insert-blocks-with-slash-commands'
  },
  markdownShortcuts: {
    title: 'Format text with Markdown shortcuts — memrynote desktop guide',
    description:
      'Use two hash marks to start a heading and asterisks to make a word bold as you type in a desktop note.',
    path: '/features/format-text-with-markdown-shortcuts'
  },
  codeBlock: {
    title: 'Add a code block — memrynote desktop guide',
    description:
      'Insert a code block with /code, add a snippet and choose its language for syntax highlighting in a desktop note.',
    path: '/features/add-a-code-block'
  },
  buildDiagram: {
    title: 'Build a diagram — memrynote desktop guide',
    description:
      'Insert a Mermaid diagram in a desktop note and turn a travel plan into a flowchart with two branches.',
    path: '/features/build-a-diagram'
  },
  noteWhiteboard: {
    title: 'Draw on a whiteboard inside a note — memrynote desktop guide',
    description:
      'Use /whiteboard to sketch a bookshop route inside a desktop note, then save it or open the same drawing in its own tab.',
    path: '/features/draw-on-a-whiteboard-inside-a-note'
  },
  embedViewInNote: {
    title: 'Embed a view in a note — memrynote desktop guide',
    description:
      'Use /view in a desktop note to show a live list from an existing folder and open the original notes from its rows.',
    path: '/features/embed-a-view-in-a-note'
  },
  writeADailyJournalEntry: {
    title: 'Write a daily journal entry — memrynote desktop guide',
    description:
      'Open today’s Journal on desktop, write under the date, link a source note, and find the saved entry again.',
    path: '/features/write-a-daily-journal-entry'
  },
  chartAPropertyOverTime: {
    title: 'Chart a property over time — memrynote desktop guide',
    description:
      'Plot a Journal Number property in a desktop note, leave gaps for missing days, and open the Journal entry behind a point.',
    path: '/features/chart-a-property-over-time'
  },
  createNote: {
    title: 'Create a note — memrynote desktop guide',
    description:
      'Create a note on Mac, Windows or Linux, choose its folder and find the Markdown file that memrynote saves on your computer.',
    path: '/features/create-a-note'
  },
  createAndEditTable: {
    title: 'Create and edit a table — memrynote desktop guide',
    description:
      'Insert a table with /table in a desktop note, label the first row, then add rows and columns from the cell border menu.',
    path: '/features/create-and-edit-a-table'
  },
  callouts: {
    title: 'Highlight important text with callouts — memrynote desktop guide',
    description:
      'Turn a paragraph into a callout in a desktop note, change it to a Warning, and fold or reopen it without losing the text.',
    path: '/features/highlight-important-text-with-callouts'
  },
  createToggleList: {
    title: 'Create a toggle list — memrynote desktop guide',
    description:
      'Insert a toggle list with /toggle in a desktop note, add details under its label, and collapse it to keep the main plan visible.',
    path: '/features/create-a-toggle-list'
  },
  arrangeBlocksInColumns: {
    title: 'Arrange blocks in columns — memrynote desktop guide',
    description:
      'Arrange note blocks side by side in memrynote on desktop. Insert columns, move existing blocks beside each other, and resize the layout.',
    path: '/features/arrange-blocks-in-columns'
  },
  writeEquationsInLatex: {
    title: 'Write equations in LaTeX — memrynote desktop guide',
    description:
      'Insert an equation block with /math in a desktop note, enter LaTeX, and reopen the typeset formula to edit its source.',
    path: '/features/write-equations-in-latex'
  },
  moveBlocksWithinANote: {
    title: 'Move blocks within a note — memrynote desktop guide',
    description:
      'Drag a block to a new position inside a memrynote desktop note, then reopen the note to check the saved order.',
    path: '/features/move-blocks-within-a-note'
  },
  checkSpellingAndManageDictionaryEntries: {
    title: 'Check spelling and manage dictionary entries — memrynote desktop guide',
    description:
      'Turn on spell check in memrynote, correct typos in desktop notes, and learn where your personal dictionary keeps words.',
    path: '/features/check-spelling-and-manage-dictionary-entries'
  },
  previewWebLink: {
    title: 'Preview a web link — memrynote desktop guide',
    description:
      'Paste a web address as a mention in a memrynote desktop note and hover to check the page title without leaving the note.',
    path: '/features/preview-a-web-link'
  },
  addCommentsToNote: {
    title: 'Add comments to a note — memrynote desktop guide',
    description:
      'Attach a comment to selected text in a memrynote desktop note, find it again later, and resolve it without changing the note text.',
    path: '/features/add-comments-to-a-note'
  },
  attachFilesToNote: {
    title: 'Attach files to a note — memrynote desktop guide',
    description:
      'Attach a PDF to a memrynote desktop note, read it inline, or reuse a file already in your vault without making another copy.',
    path: '/features/attach-files-to-a-note'
  },
  readPdfInsideNote: {
    title: 'Read a PDF inside a note — memrynote desktop guide',
    description:
      'Show a PDF attachment inside a memrynote desktop note, read it beside your notes, and switch it back to a file link when you need less space.',
    path: '/features/read-a-pdf-inside-a-note'
  },
  addAndPlayAudioInANote: {
    title: 'Add and play audio in a note — memrynote desktop guide',
    description:
      'Embed an audio file from your vault beside your notes, then play and pause it without leaving the editor.',
    path: '/features/add-and-play-audio-in-a-note'
  },
  ...noteGuideMeta,
  notes: {
    title: 'Markdown Notes App with Wiki-Links & Backlinks — memrynote',
    description:
      'A Markdown notes app that saves every note as a plain .md file in a folder you own. Wiki-links, backlinks, typed properties, version history, and encrypted sync.',
    path: '/features/notes'
  },
  inbox: {
    title: 'Quick Capture Inbox for Notes & Tasks — memrynote',
    description:
      'A contemplative space for processing what comes in. Quick capture, voice memos, web clips, PDF extraction, and optional AI-powered filing — all on your device.',
    path: '/features/inbox'
  },
  ...inboxGuideMeta,
  journal: {
    title: 'Journaling App for a Private Daily Journal — memrynote',
    description:
      'memrynote is a private journal app: one Markdown file per day, templates per weekday, On this day, and your tasks beside each entry. Encrypted sync, free locally.',
    path: '/features/journal'
  },
  ...journalGuideMeta,
  tasks: {
    title: 'Task Manager Built Into Your Notes, Kanban & Due Dates',
    description:
      'A multi-dimensional task system. Projects, custom statuses, subtasks, recurring schedules, Kanban / Calendar / List views, smart filters. From thought to done.',
    path: '/features/tasks'
  },
  ...taskGuideMeta,
  calendar: {
    title: 'Calendar That Knows Your Tasks & Journal — memrynote',
    description:
      'The calendar view that knows your tasks, deadlines, and journal entries. Drag-drop rescheduling, due and start dates, day overviews — all local.',
    path: '/features/calendar'
  },
  switchCalendarViews: {
    title: 'Switch Calendar Views — memrynote',
    description:
      'Switch between Day, Week, Month, Year, and Timeline in the MemryNote desktop calendar. Choose a view for appointments, deadlines, or scheduled tasks.',
    path: '/features/switch-calendar-views'
  },
  aiAgent: {
    title: 'AI Agent — memrynote (Coming soon)',
    description:
      'Optional AI for your second brain. Turn it on or off anytime. Local-first, BYOK, MCP-native, approval-gated writes, and local-model support.',
    path: '/features/ai-agent'
  },
  webClipper: {
    title: 'Web Clipper for Chrome & Firefox — Save Pages to memrynote',
    description:
      'Clip and save any link into memrynote. One click sends the page, text, and URL to your Inbox. Live on Chrome Web Store and Firefox Add-ons.',
    path: '/features/web-clipper'
  },
  download: {
    // No iPhone in the title: the beta is an invite list until TestFlight opens.
    title: 'Download memrynote — Mac, Windows & Linux',
    description:
      'Download memrynote for macOS, Windows, and Linux, add the Web Clipper to Chrome or Firefox, or join the iPhone beta list. The CLI ships with the desktop app.',
    path: '/download'
  },
  cli: {
    title: 'memrynote CLI — Your vault from the terminal',
    description:
      'Notes, tasks, journal, calendar, and sync — scriptable from the command line. Local-first, JSON-native. Ships with memrynote for Desktop.',
    path: '/cli'
  },
  useCases: {
    title: 'memrynote for Students, Researchers, Makers & Freelancers',
    description:
      'Built for knowledge workers, students, freelancers, and personal productivity. One app that adapts to how you think.',
    path: '/use-cases'
  },
  about: {
    title: 'About memrynote — The Private, Local-First Notes App and Its Founder',
    description:
      'memrynote is a local-first, end-to-end encrypted workspace for notes, tasks, journal, and calendar, built independently by Kaan Karaca. Key facts, pricing, and FAQ.',
    path: '/about'
  },
  security: {
    title: 'Security: End-to-End Encrypted, Zero-Knowledge Sync',
    description:
      'Local-first storage, XChaCha20-Poly1305 encryption, zero-knowledge sync, optional on-device AI. Your data never leaves your device unencrypted.',
    path: '/security'
  },
  pricing: {
    title: 'Pricing — Free Local Vault, Encrypted Sync from $5/mo',
    description:
      'Local-first stays free, forever. Plus adds 1 GB sync, Pro adds 10 GB and 10 vaults, and Believer supports independent software with 50 GB and unlimited vaults.',
    path: '/pricing'
  },
  faq: {
    title: 'FAQ — memrynote',
    description:
      'Answers about memrynote: what is free, what works without sync, bringing your own AI, where your vault lives, encryption, platforms, and importing.',
    path: '/faq'
  },
  changelog: {
    title: 'memrynote Changelog — Release Notes & Shipped Features',
    description:
      'Follow the latest memrynote product updates, release notes, fixes, and shipped features.',
    path: '/changelog'
  },
  roadmap: {
    title: "memrynote Roadmap — What's Shipping Next",
    description:
      'What is shipping now, what is planned next, and what we have already launched. We update this page as we ship.',
    path: '/roadmap'
  },
  terms: {
    title: 'Terms of Service — memrynote',
    description:
      'The agreement between you and memrynote for the local app and Sync service. Plain-English terms on accounts, billing, lapse policy, and acceptable use.',
    path: '/terms'
  },
  privacy: {
    title: 'Privacy Policy — memrynote',
    description:
      'How memrynote handles your data. The local app collects nothing. Sync uploads only ciphertext encrypted on your device. Keys never touch our servers.',
    path: '/privacy'
  },
  refund: {
    title: 'Refund Policy — memrynote',
    description:
      'Fourteen-day money-back guarantee on every paid Sync plan, including Believer. Requests processed through Paddle, refunded to your original payment method.',
    path: '/refund'
  },
  blog: {
    title: 'Blog & Editorial Guides — memrynote',
    description:
      'Essays, deep dives, and technical guides on local-first software, zero-knowledge encryption, plain-text longevity, and developer workflows.',
    path: '/blog'
  },
  blogJournalLongevity: {
    title: 'How to keep a plain-text daily journal that outlives any app — memrynote',
    description:
      'Why proprietary journaling apps eventually fail your memories, and how to structure a durable, file-based daily journal in plain Markdown with YAML frontmatter.',
    path: '/blog/how-to-keep-a-plain-text-daily-journal-that-outlives-any-app'
  },
  blogE2EEncryption: {
    title:
      'What end-to-end encrypted notes actually means (and which apps really do it) — memrynote',
    description:
      'Demystifying encryption claims in note apps. Learn the real technical difference between in-transit TLS, at-rest server encryption, and genuine zero-knowledge client-side encryption.',
    path: '/blog/what-end-to-end-encrypted-notes-actually-means'
  },
  blogLocalFirstOffline: {
    title: 'Local-first vs cloud-first note apps: what breaks when you go offline — memrynote',
    description:
      'Why cloud-first note taking apps stutter on slow connections, drop offline edits, and create sync conflicts, and how local-first architecture fixes productivity software.',
    path: '/blog/local-first-vs-cloud-first-note-taking-apps'
  },
  blogTerminalPkm: {
    title: 'Running a PKM from the terminal: scriptable notes, tasks, and journal — memrynote',
    description:
      'Run your personal knowledge base from a CLI: query notes, capture tasks from git hooks, append to your daily journal, and script workflows with Unix pipes.',
    path: '/blog/running-a-pkm-from-the-terminal'
  },
  blogMarkdownMigration: {
    title: 'Migrating from Evernote or Notion to Markdown without losing structure — memrynote',
    description:
      'A practical, step-by-step guide to exporting your knowledge base from Evernote or Notion into clean, portable Markdown with frontmatter, wiki-links, and attachments intact.',
    path: '/blog/migrating-from-evernote-notion-to-markdown'
  },
  blogBestE2EENotes: {
    title: 'The best end-to-end encrypted notes apps in 2026 — memrynote',
    description:
      'Joplin, Anytype, Notesnook, Standard Notes, Obsidian, Proton Docs, and MemryNote compared: what the server can see, offline use, price, and where each falls short.',
    path: '/blog/best-end-to-end-encrypted-notes-apps'
  },
  blogPrivateNotionAlternatives: {
    title: 'Notion alternatives that are private and work offline — memrynote',
    description:
      'Notion alternatives that keep your notes private and work offline: memrynote, AppFlowy, AFFiNE, Anytype, and Obsidian compared, including which are open source.',
    path: '/blog/private-notion-alternatives-that-work-offline'
  },
  blogPrivateJournalingApps: {
    title: 'Private journal apps: the most private journaling apps in 2026 — memrynote',
    description:
      'Which private journal app keeps entries readable only by you? Encryption, offline use, open source code, and plain files compared for memrynote, Day One, Apple Journal, and more.',
    path: '/blog/most-private-journaling-apps'
  },
  blogBestJournalingApps: {
    title: 'The best journaling apps in 2026 — memrynote',
    description:
      'Day One, Apple Journal, Journey, Diarium, Obsidian daily notes, and memrynote compared: platforms, privacy, where entries live, price, and where each falls short.',
    path: '/blog/best-journaling-apps'
  },
  blogOpenSourceNoteApps: {
    title: 'The best open source note-taking apps in 2026 — memrynote',
    description:
      'Joplin, Logseq, Standard Notes, Notesnook, Trilium, SiYuan, and memrynote compared: license, platforms, where notes live, encryption, and what sync costs.',
    path: '/blog/open-source-note-taking-apps'
  },
  encryptedNotesApp: {
    title: 'Encrypted notes app for private, secure notes — memrynote',
    description:
      'memrynote is an end-to-end encrypted notes app. Notes stay on your device as Markdown files, and sync uploads only ciphertext the server cannot read. Free locally.',
    path: '/encrypted-notes-app'
  },
  compare: {
    title: 'Compare memrynote — how it stacks up',
    description:
      'Compare memrynote to Obsidian, Notion, Evernote, and 16 more — a private, local-first notes, tasks, calendar, and journal app with Markdown files you own.',
    path: '/compare'
  },
  obsidianAlternative: {
    title: 'Obsidian alternative — memrynote',
    description:
      'Looking for an Obsidian alternative with built-in tasks, a calendar, and E2E encrypted sync? memrynote keeps notes as local Markdown files — no plugin tax.',
    path: '/obsidian-alternative'
  },
  notionAlternative: {
    title: 'Private Notion alternative that works offline — memrynote',
    description:
      'A private Notion alternative: notes, tasks, and a journal as local Markdown files, end-to-end encrypted sync, and a built-in Notion importer. Free for local use.',
    path: '/notion-alternative'
  },
  noteplanAlternative: {
    title: 'NotePlan Alternative for Markdown Notes and Tasks — memrynote',
    description:
      'A cross-platform NotePlan alternative for Windows, macOS, and Linux — notes, tasks, calendar, and journal in one local-first app with E2E sync.',
    path: '/noteplan-alternative'
  },
  capacitiesAlternative: {
    title: 'Capacities alternative — memrynote',
    description:
      'memrynote is the local-first Capacities alternative: plain Markdown files you own, built-in tasks, calendar, journal, and end-to-end encrypted sync.',
    path: '/capacities-alternative'
  },
  evernoteAlternative: {
    title: 'Evernote alternative with end-to-end encryption — memrynote',
    description:
      'Comparing Evernote alternatives? memrynote imports your .enex files as Markdown, encrypts sync end to end, and has no note cap. Tasks, calendar, and journal built in.',
    path: '/evernote-alternative'
  },
  logseqAlternative: {
    title: 'Logseq alternative — memrynote',
    description:
      'A local-first Logseq alternative — notes as Markdown files, built-in tasks, calendar, and zero-knowledge E2E encrypted sync. Open source.',
    path: '/logseq-alternative'
  },
  anytypeAlternative: {
    title: 'Anytype alternative — memrynote',
    description:
      'Local-first Anytype alternative — open Markdown files, built-in tasks, calendar, and E2E encrypted sync. Free on macOS, Windows, and Linux.',
    path: '/anytype-alternative'
  },
  appleNotesAlternative: {
    title: 'Apple Notes alternative — memrynote',
    description:
      'A cross-platform Apple Notes alternative: plain Markdown files, real tasks and calendar, E2E encrypted sync. Free on macOS, Windows, and Linux.',
    path: '/apple-notes-alternative'
  },
  bearAlternative: {
    title: 'Bear Alternative for Windows & Linux — memrynote',
    description:
      'The Bear alternative for Windows and Linux — plain Markdown files, built-in tasks, calendar, journal, and zero-knowledge encrypted sync.',
    path: '/bear-alternative'
  },
  roamAlternative: {
    title: 'Roam Research alternative — memrynote',
    description:
      'Free local Markdown notes, tasks, and calendar with E2E encrypted sync from $5/mo. Switch from Roam Research and own your files.',
    path: '/roam-research-alternative'
  },
  onenoteAlternative: {
    title: 'OneNote alternative with a built-in OneNote importer — memrynote',
    description:
      'Comparing OneNote alternatives? memrynote imports your OneNote notebooks into Markdown files you own, with encrypted sync and built-in tasks, calendar, and journal.',
    path: '/onenote-alternative'
  },
  upnoteAlternative: {
    title: 'UpNote alternative — memrynote',
    description:
      'An UpNote alternative with plain Markdown files you own, end-to-end encrypted sync, and built-in tasks, calendar, and journal. Open source.',
    path: '/upnote-alternative'
  },
  joplinAlternative: {
    title: 'Joplin alternative — memrynote',
    description:
      'An open-source Joplin alternative with E2E encryption, built-in tasks, calendar, and journal. Local-first, offline, plain Markdown files.',
    path: '/joplin-alternative'
  },
  googleKeepAlternative: {
    title: 'Google Keep alternative — memrynote',
    description:
      'A private Google Keep alternative with local Markdown files, end-to-end encrypted sync, tasks, a calendar, and a daily journal. Free for local use.',
    path: '/google-keep-alternative'
  },
  tanaAlternative: {
    title: 'Tana Alternative — Local Markdown, No Cloud Database',
    description:
      'A private, local-first Tana alternative — plain Markdown files you own, E2E encrypted sync, and built-in tasks, calendar, and journal. Offline.',
    path: '/tana-alternative'
  },
  heptabaseAlternative: {
    title: 'Heptabase alternative — memrynote',
    description:
      'A local-first Heptabase alternative with plain Markdown files you own, E2E encrypted sync, and built-in tasks, calendar, and journal. Open source.',
    path: '/heptabase-alternative'
  },
  standardNotesAlternative: {
    title: 'Standard Notes alternative — memrynote',
    description:
      'An end-to-end encrypted Standard Notes alternative that keeps notes as plain Markdown files you own, with built-in tasks, calendar, and journal. Open source.',
    path: '/standard-notes-alternative'
  },
  notesnookAlternative: {
    title: 'Notesnook alternative — memrynote',
    description:
      'A Notesnook alternative with zero-knowledge encrypted sync, plain Markdown files on your disk, and built-in tasks, calendar, and journal. Free for local use.',
    path: '/notesnook-alternative'
  },
  dayOneAlternative: {
    title: 'Day One alternative for Windows, Mac & Linux — memrynote',
    description:
      'A private Day One alternative: an end-to-end encrypted daily journal stored as plain Markdown files, next to your notes, tasks, and calendar. Free for local use.',
    path: '/day-one-alternative'
  }
}

export const SITELINK_CANDIDATE_PATHS = [
  '/',
  '/features',
  '/pricing',
  '/download',
  '/changelog',
  '/roadmap'
] as const

export function getCanonicalUrl(path: string): string {
  return `${BASE_URL}${path}`
}

const ORGANIZATION_ID = `${BASE_URL}/#organization`

function getWebsiteJsonLdObject() {
  return {
    '@id': `${BASE_URL}/#website`,
    name: 'memrynote',
    alternateName: ALTERNATE_SITE_NAMES,
    url: `${BASE_URL}/`
  }
}

function getOrganizationJsonLdObject() {
  return {
    '@type': 'Organization',
    '@id': ORGANIZATION_ID,
    name: 'memrynote',
    alternateName: ALTERNATE_SITE_NAMES,
    url: `${BASE_URL}/`,
    logo: {
      '@type': 'ImageObject',
      url: `${BASE_URL}/favicon.svg`
    },
    sameAs: [GITHUB_URL, TWITTER_DEV_URL, REDDIT_URL, DISCORD_URL, YOUTUBE_URL],
    foundingDate: '2025',
    founder: {
      '@type': 'Person',
      name: 'Kaan Karaca',
      sameAs: ['https://x.com/h4yfans', 'https://github.com/h4yfans']
    }
  }
}

const SCREENSHOT_CAPTIONS: ReadonlyArray<readonly [string, string]> = [
  ['inbox', 'memrynote inbox'],
  ['journal', 'memrynote daily journal'],
  ['note', 'memrynote notes editor'],
  ['task', 'memrynote task management'],
  ['calendar', 'memrynote calendar view']
]

function getSoftwareApplicationJsonLdObject() {
  return {
    '@type': 'SoftwareApplication',
    '@id': `${BASE_URL}/#app`,
    name: 'memrynote',
    applicationCategory: 'ProductivityApplication',
    applicationSubCategory: 'Personal Knowledge Management',
    operatingSystem: 'macOS, Windows, Linux',
    description: PAGE_META.home.description,
    url: `${BASE_URL}/`,
    downloadUrl: `${BASE_URL}/download`,
    screenshot: SCREENSHOT_CAPTIONS.map(([id, caption]) => ({
      '@type': 'ImageObject',
      url: `${BASE_URL}/screenshots/${id}_white.webp`,
      caption
    })),
    featureList: [
      ...FEATURES.map((feature) => `${feature.title} — ${feature.tagline}`),
      'End-to-end encrypted sync',
      'Open source'
    ],
    creator: { '@id': ORGANIZATION_ID },
    publisher: { '@id': ORGANIZATION_ID },
    // aggregateRating and softwareVersion are intentionally omitted until a real rating
    // source and release tag exist — fabricating either violates Google's policies.
    offers: [
      {
        '@type': 'Offer',
        name: 'Free',
        price: '0',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        description: 'Free tier — notes, tasks, journal, inbox, and local vault'
      },
      {
        '@type': 'Offer',
        name: 'Plus',
        price: '5',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        description: 'Plus — 1 GB encrypted sync and 1 vault'
      },
      {
        '@type': 'Offer',
        name: 'Pro',
        price: '10',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        description: 'Pro — 10 GB encrypted sync and 10 vaults'
      },
      {
        '@type': 'Offer',
        name: 'Believer',
        price: '500',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        description: 'Believer — supporter package with 50 GB and unlimited vaults'
      }
    ]
  }
}

function getFaqPageJsonLdObject() {
  return {
    '@type': 'FAQPage',
    '@id': `${BASE_URL}/#faq`,
    // Google retired FAQ rich results (May 2026); this stays for AI-search citation
    // (Perplexity / ChatGPT / AI Overviews), since on-page answers live in a JS accordion.
    mainEntity: V2_FAQ_ITEMS.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer
      }
    }))
  }
}

// FAQPage graph for /faq: the full list, matching what the page renders.
export function getFaqPageJsonLd(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${BASE_URL}${PAGE_META.faq.path}#faq`,
    mainEntity: FAQ_ITEMS.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer }
    }))
  })
}

export function getWebsiteJsonLd(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    ...getWebsiteJsonLdObject(),
    '@type': 'WebSite'
  })
}

// Per-page graph for competitor alternative pages: the product (SoftwareApplication) plus
// the page's named-competitor FAQ. Google retired FAQ rich results (May 2026), but this
// still feeds AI-search citation (AI Overviews / ChatGPT / Perplexity) on high-intent pages.
export function getAlternativeJsonLd(
  faqs: readonly { question: string; answer: string }[]
): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      getSoftwareApplicationJsonLdObject(),
      {
        '@type': 'FAQPage',
        mainEntity: faqs.map((faq) => ({
          '@type': 'Question',
          name: faq.question,
          acceptedAnswer: { '@type': 'Answer', text: faq.answer }
        }))
      }
    ]
  })
}

export function getJsonLd(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        ...getWebsiteJsonLdObject(),
        '@type': 'WebSite',
        publisher: { '@id': ORGANIZATION_ID }
      },
      getOrganizationJsonLdObject(),
      getSoftwareApplicationJsonLdObject(),
      getFaqPageJsonLdObject()
    ]
  })
}

// AboutPage graph for /about: the page, the Organization it describes, and the page's FAQ.
export function getAboutPageJsonLd(faqs: readonly { question: string; answer: string }[]): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'AboutPage',
        '@id': `${BASE_URL}${PAGE_META.about.path}#page`,
        url: `${BASE_URL}${PAGE_META.about.path}`,
        name: PAGE_META.about.title,
        description: PAGE_META.about.description,
        about: { '@id': ORGANIZATION_ID },
        isPartOf: { '@id': `${BASE_URL}/#website` }
      },
      getOrganizationJsonLdObject(),
      {
        '@type': 'FAQPage',
        mainEntity: faqs.map((faq) => ({
          '@type': 'Question',
          name: faq.question,
          acceptedAnswer: { '@type': 'Answer', text: faq.answer }
        }))
      }
    ]
  })
}

function breadcrumbLabel(title: string): string {
  return title.split(' — ')[0]
}

// BreadcrumbList for inner pages. Intermediate segments without their own PAGE_META
// entry are skipped so no crumb links to a non-existent page.
export function getBreadcrumbJsonLd(page: keyof typeof PAGE_META): string | null {
  const meta = PAGE_META[page]
  if (!meta || meta.path === '/') return null

  const items: Array<{ '@type': 'ListItem'; position: number; name: string; item: string }> = [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${BASE_URL}/` }
  ]

  const segments = meta.path.split('/').filter(Boolean)
  let position = 2
  let acc = ''
  for (let i = 0; i < segments.length; i++) {
    acc += `/${segments[i]}`
    const isLeaf = i === segments.length - 1
    if (isLeaf) {
      items.push({
        '@type': 'ListItem',
        position: position++,
        name: breadcrumbLabel(meta.title),
        item: `${BASE_URL}${meta.path}`
      })
      continue
    }
    const parent = Object.values(PAGE_META).find((m) => m.path === acc)
    if (parent) {
      items.push({
        '@type': 'ListItem',
        position: position++,
        name: breadcrumbLabel(parent.title),
        item: `${BASE_URL}${acc}`
      })
    }
  }

  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items
  })
}

export function getArticleJsonLd(post: {
  slug: string
  title: string
  description: string
  datePublished: string
  dateModified?: string
  author: { name: string; url?: string }
  faqs?: readonly { question: string; answer: string }[]
}): string {
  const canonical = getCanonicalUrl(`/blog/${post.slug}`)

  const article = {
    '@type': 'Article',
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': canonical
    },
    headline: post.title,
    description: post.description,
    image: [SOCIAL_IMAGE_URL],
    datePublished: post.datePublished,
    dateModified: post.dateModified || post.datePublished,
    author: {
      '@type': 'Person',
      name: post.author.name,
      url: post.author.url || 'https://x.com/h4yfans'
    },
    publisher: {
      '@type': 'Organization',
      '@id': ORGANIZATION_ID,
      name: SITE_NAME,
      url: `${BASE_URL}/`,
      logo: {
        '@type': 'ImageObject',
        url: `${BASE_URL}/favicon.svg`
      }
    }
  }

  if (!post.faqs || post.faqs.length === 0) {
    return JSON.stringify({ '@context': 'https://schema.org', ...article })
  }

  // Posts with an on-page FAQ also emit FAQPage, for AI-search citation (Google retired
  // FAQ rich results in May 2026). The questions match what the post renders.
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      article,
      {
        '@type': 'FAQPage',
        '@id': `${canonical}#faq`,
        mainEntity: post.faqs.map((faq) => ({
          '@type': 'Question',
          name: faq.question,
          acceptedAnswer: { '@type': 'Answer', text: faq.answer }
        }))
      }
    ]
  })
}

export function getBlogIndexJsonLd(
  posts: readonly { slug: string; title: string; description: string; datePublished: string }[]
): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${BASE_URL}/blog#collection`,
    name: 'memrynote Blog & Editorial Guides',
    description: PAGE_META.blog.description,
    url: `${BASE_URL}/blog`,
    publisher: { '@id': ORGANIZATION_ID },
    hasPart: posts.map((post) => ({
      '@type': 'Article',
      headline: post.title,
      description: post.description,
      url: `${BASE_URL}/blog/${post.slug}`,
      datePublished: post.datePublished
    }))
  })
}
