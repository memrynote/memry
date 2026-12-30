import { CHANGELOG_RELEASES, type ChangelogRelease } from '../../../lib/changelog'

export type RoadmapBadgeTone = 'stone' | 'sky' | 'lilac' | 'sage' | 'peach'

export interface RoadmapItem {
  readonly title: string
  readonly caption?: string
  readonly badge?: string
  readonly badgeTone?: RoadmapBadgeTone
  readonly changelogTag?: string
}

export interface LaunchedGroup {
  readonly id: string
  readonly period: string
  readonly shortMonth: string
  readonly shortYear?: string
  readonly milestone?: string
  readonly items: readonly RoadmapItem[]
}

const active: readonly RoadmapItem[] = [
  {
    title: 'Desktop moves from Electron to Tauri',
    caption:
      'Moving the desktop app to Tauri for a smaller download, lower memory use, and a faster start, on the same encrypted vault and sync.',
    badge: 'Desktop',
    badgeTone: 'stone'
  },
  {
    title: 'iPad and Android apps',
    caption: 'The iPhone app’s encrypted vault and sync, on a tablet layout and on Android.',
    badge: 'iPad & Android',
    badgeTone: 'sky'
  },
  {
    title: 'iPad handwriting and PDF annotation',
    caption:
      'Apple Pencil writing, searchable handwritten notes, and markup for PDFs inside the vault.',
    badge: 'iPadOS',
    badgeTone: 'lilac'
  }
] as const

const planned: readonly RoadmapItem[] = [
  {
    title: 'Raycast extension',
    caption: 'Reach memrynote from your Mac launcher, one keystroke away.'
  },
  {
    title: 'WhatsApp integration',
    caption: 'Send a message to save it as a note.'
  },
  {
    title: 'Telegram integration',
    caption: 'Capture notes straight from your Telegram chats.'
  },
  {
    title: 'Email integration',
    caption: 'Forward emails into your vault.'
  },
  {
    title: 'Collaboration',
    caption: 'Work on notes together with other people.'
  },
  {
    title: 'Publish',
    caption: 'Share notes on the web, on memrynote or your own custom domain.'
  },
  {
    title: 'Self-hosted sync server',
    caption: 'Run the encrypted sync layer on your own infrastructure.'
  },
  {
    title: 'Outlook and Microsoft 365 calendars',
    caption: 'The next provider after Google, CalDAV, ICS subscriptions, and macOS Calendar.'
  }
] as const

const history: readonly LaunchedGroup[] = [
  {
    id: '2026-12',
    period: 'December 2026',
    shortMonth: 'Dec',
    items: [
      {
        title: 'iPhone widgets, controls, and a Live Activity',
        caption:
          'Home Screen and Lock Screen widgets for tasks, events, journal, notes, and inbox, controls for Control Center and the Action button, and a countdown to your next event. In the TestFlight beta.',
        badge: 'iOS',
        changelogTag: 'v2026-12-02'
      }
    ]
  },
  {
    id: '2026-11',
    period: 'November 2026',
    shortMonth: 'Nov',
    milestone: 'iPhone beta',
    items: [
      {
        title: 'Native iPhone app, in TestFlight beta',
        caption:
          'Notes, tasks, journal, inbox with a share extension, and calendar on the same end-to-end encrypted vault and offline-first sync as desktop.',
        badge: 'iOS'
      },
      {
        title: 'Graph and canvas you can edit from',
        caption:
          'Link and tag notes straight from the graph, saved graph views, pinned layouts, canvas sections bound to a tag or property, and similar-note and tag suggestions from local embeddings.',
        badge: 'Desktop'
      }
    ]
  },
  {
    id: '2026-09',
    period: 'September 2026',
    shortMonth: 'Sep',
    items: [
      {
        title: 'Calendars beyond Google',
        caption:
          'Connect CalDAV servers, subscribe to any ICS or webcal link, and see macOS Calendar read-only without signing in. Plus a Gantt Timeline view, Google Calendar colours, and Google changes that arrive within seconds.',
        badge: 'Calendar'
      },
      {
        title: 'Agent Chat asks before it writes',
        caption:
          'Every vault write shows a real preview and waits for approval, agent edits can be reviewed inside the note, and the agent can add sandboxed HTML artifacts. Antigravity CLI joins as a backend, and Gemini as an inline AI provider.',
        badge: 'AI'
      },
      {
        title: 'New devices open in seconds',
        caption:
          'Notes and attachments download in the background while you work, pending changes survive restarts, and items created on two devices at once no longer go missing.',
        badge: 'Sync'
      },
      {
        title: 'Whiteboard, math, and Mermaid blocks',
        caption:
          'Draw inside a note or embed an existing canvas with @, render formulas with KaTeX, and write Mermaid diagrams.'
      },
      {
        title: 'Edit tasks inline',
        caption:
          'Every task property from the task line in a note or journal, quick-add shorthand like #tag @friday !high, start dates in Today, grouping by source note, and archived tasks you can bring back.'
      },
      {
        title: 'Block side menu, foldable bullets, and themed code blocks',
        caption:
          'Change, colour, duplicate, or move any block from its handle, fold nested bullets, and copy code with a language picker.'
      },
      {
        title: 'Note cover images and video attachments',
        caption:
          'Cover photos from Unsplash, a link, or your vault, and video files that play inline.'
      },
      {
        title: 'Templates from your own notes',
        caption:
          'Save any note as a template and insert a template at the cursor from the slash menu.'
      },
      {
        title: 'Make it yours',
        caption:
          'Colour themes, rebindable shortcuts that work in the editor, an app-wide zoom level, any installed font, and settings regrouped into searchable pages.'
      },
      {
        title: 'Saved multi-tag filters and richer relations',
        caption:
          'Filter by several tags at once and save the result, relate notes to canvases and journal days, and place projects and files on a canvas as live cards.'
      },
      {
        title: 'One attachment picker, reusable across notes',
        caption: 'Upload a new file or embed one the vault already stores, all from the keyboard.'
      },
      {
        title: 'Vaults: icons, swipe switching, an activity log, and clearer setup',
        caption:
          'Switch with a swipe or Cmd+Shift+O, see what Memrynote added, skipped, or failed to sync, and pick create, open, or sync on first run.'
      },
      {
        title: 'Better imports',
        caption:
          'Pick Apple Notes folders and keep their tables, bring Obsidian Tasks lines in as real tasks, and turn imported checklists into tasks.'
      },
      { title: 'Journal header actions and weekday names in journal filenames' },
      { title: 'Minimize to tray' },
      { title: 'Switch plan or billing cadence without cancelling' },
      {
        title: 'Windows updates through Velopack',
        caption:
          'A signed installer, and failed or interrupted updates roll back to the previous version.'
      },
      {
        title: 'Stability and fixes',
        caption:
          'Markdown written in other apps is no longer rewritten, deleted notes stay deleted, vaults stay with their account after sign-out, keychain stalls no longer freeze pages, and the graph renders without a GPU.'
      }
    ]
  },
  {
    id: '2026-08',
    period: 'August 2026',
    shortMonth: 'Aug',
    items: [
      {
        title: 'Note mind map',
        caption:
          'See a note as a live map of its headings, lists, tasks, and wiki links. Fold what runs past the caps, export it as an image, or save it as a canvas you own.'
      },
      {
        title: 'Real table editing',
        caption:
          'Handles on the border lines, row, column, and cell menus, cell colours that survive a save, and images inside cells.'
      },
      {
        title: 'Tabs come back the way you left them',
        caption:
          'Reuse the current tab on a plain click, restore scroll position and view state after a restart, and open any sidebar row in a new tab or beside this one.'
      },
      {
        title: 'Home boards sync across devices',
        caption:
          'Plus a manager for renaming, reordering, and deleting boards, a Project widget, a Recently opened widget, and the full due-date filter set in Tasks.'
      },
      {
        title: 'A sidebar you can order yourself',
        caption:
          'Drag the five sections into your own order and give each one a sort mode, synced per vault.'
      },
      {
        title: 'Custom icons for folders and notes',
        caption:
          'Use your own image, or pull one from a link. The bytes live in the vault and travel with it.'
      },
      { title: 'Tag categories, a tag hub, and single-tag pages' },
      {
        title: 'Project hub redesign and relation properties',
        caption:
          'Link notes, files, tasks, and events from a property, and assign a note to a project.'
      },
      {
        title: 'Canvases are plain .excalidraw files in your vault',
        caption:
          'With their own folder tree, and shapes that can link to any item in the vault by name.'
      },
      {
        title: 'Links that point inside a note',
        caption:
          'Pick a heading while you are still writing the link, give any link its own name, and address a place inside a note with a memry:// link.'
      },
      {
        title: 'PDF viewer rework',
        caption:
          'Scroll continuously through an embedded PDF, one toolbar with an editable page number, and documents that open fitted to their pane.'
      },
      { title: 'Tasks: per-task activity log, natural-language dates, and repeats in quick-add' },
      { title: 'Per-weekday journal templates, synced per day' },
      { title: 'Importers for NotePlan 3 and Microsoft OneNote' },
      { title: 'Multiple Google accounts in Calendar, with per-account calendar selection' },
      {
        title: 'Agent Chat composer rebuild',
        caption:
          'Voice dictation, a turn of tool activity collapsed into one row, and agents that can draw on a canvas over MCP.'
      },
      {
        title: 'Web clipper live on the Chrome Web Store',
        caption:
          'One click from any page to your Inbox, automated Firefox add-on publishing, and real PDF capture when the tab is a PDF.'
      },
      { title: 'Live force simulation with node dragging in graph view' },
      {
        title: 'Stability and fixes',
        caption:
          'A long sync and CRDT reliability sweep, tabs that survive a restart, quitting that saves your latest edits, attachments that resolve on a second device, folder renames without a phantom row, a search index that repairs itself, and Windows updates that install over a running binary.'
      }
    ]
  },
  {
    id: '2026-07',
    period: 'July 2026',
    shortMonth: 'Jul',
    milestone: 'Public launch',
    items: [
      {
        title: 'Public launch',
        caption:
          'Direct downloads for macOS, Windows, and Linux, with purchases open and the waitlist retired.'
      },
      {
        title: 'Spatial canvas',
        caption:
          'Drag notes, tasks, and events onto an infinite board, edit the cards in place, and sync the whole scene end-to-end encrypted.'
      },
      { title: 'Web clipper for Firefox and Edge' },
      { title: 'Chrome Web Store publish pipeline' },
      {
        title: 'Renamed to memrynote',
        caption:
          'Runtime identity, logs, stored secrets, and app data moved over, with a migration for existing installs.'
      },
      {
        title: 'Your vault files stay yours',
        caption:
          'No write without a semantic change, app keys out of your frontmatter, and filenames that avoid Obsidian-forbidden characters.'
      },
      { title: 'Resizable, alignable inline PDF embeds' },
      { title: 'Drag a task onto the calendar to schedule it' },
      { title: 'Tag tasks from the UI' },
      { title: 'Per-note and per-journal width, over a single global default' },
      { title: 'Darker two-tone dark theme' },
      {
        title: 'Landing site rebuild',
        caption: 'New homepage, pricing grid, dedicated /login, a /compare hub, and a clipper page.'
      },
      {
        title: 'Motion pass across calendar, home, editor, and landing',
        caption: 'Floating chrome, spring view transitions, and press feedback.'
      },
      {
        title: 'Vault recovery and deletion',
        caption:
          'Recover an orphaned vault with your recovery phrase, or delete a vault from your account while keeping the files on disk.'
      },
      { title: 'Secrets moved from keytar to Electron safeStorage' },
      { title: 'Daily inbox review reminder' },
      { title: 'Persistent Connect Google Calendar prompt' },
      { title: 'Property-type icon doubles as a drag handle in properties' },
      {
        title: 'Update flow rework',
        caption:
          'Short-interval polling, silent opt-in downloads, an in-app prompt, and a dedicated install screen on restart.'
      },
      {
        title: 'Stability and fixes',
        caption:
          'Attachments survive cross-device sync, notes stop arriving as Untitled, undo works from Ctrl+Z on Windows and Linux, opening a vault no longer waits on embeddings, and Google Calendar data is isolated from AI surfaces.'
      }
    ]
  },
  {
    id: '2026-06',
    period: 'June 2026',
    shortMonth: 'Jun',
    items: [
      {
        title: 'Web clipper',
        caption: 'Capture pages, highlights, and snippets straight into your Inbox from Chrome.'
      },
      {
        title: 'Importers',
        caption:
          'Bring your vault over from Obsidian, Notion, Roam, Bear, Evernote, Apple Notes, Google Keep, Todoist, TickTick, Raindrop, and CSV.'
      },
      {
        title: 'Folder views redesigned',
        caption:
          'List, Board, and Gallery layouts beside the table, with sorting, bulk actions, and multi-select.'
      },
      {
        title: 'A Home dashboard you can arrange',
        caption:
          'Drag and resize the widgets, including a tasks widget driven by your own saved filters.'
      },
      {
        title: 'Multiple vaults per account',
        caption:
          'A vault switcher, an account vault directory, and device linking that adopts the right vault instead of guessing.'
      },
      {
        title: 'Web account area on memrynote.com',
        caption: 'Passwordless sign-in with a billing and sync dashboard.'
      },
      { title: 'Task reminders with an upcoming and past panel in Inbox' },
      { title: 'One-way Google Calendar sync, for reading it without writing back' },
      { title: 'Inbox conversion: turn a captured item into an event, reminder, or task' },
      { title: 'Inline date and reminder mentions with /date' },
      { title: 'Custom tag colours and a per-tag icon picker' },
      { title: 'Flat vault root for Obsidian compatibility' },
      { title: 'Optional per-module toggles to turn features on or off' },
      { title: 'First-run interactive onboarding tour' },
      { title: 'Account and sync settings redesign' },
      { title: 'Agent provider auto-save with inline connection checks' },
      { title: 'Calendar drag-and-drop event reschedule and resize' },
      { title: 'Broad native application menu bar' },
      { title: 'Default white theme for new users' },
      {
        title: 'Stability and fixes',
        caption:
          'The auto-update restart loop is broken for good, Windows builds stopped failing on a locked env file, submenus escape their parent menu, and pending CRDT writes flush on shutdown instead of being dropped.'
      }
    ]
  },
  {
    id: '2026-05',
    period: 'May 2026',
    shortMonth: 'May',
    milestone: 'Agent Chat',
    items: [
      {
        title: 'Agent Chat',
        caption:
          'A vault-aware assistant inside the app, backed by a local MCP server that exposes notes, tasks, journals, inbox, and calendar as read tools with approval-gated writes.'
      },
      {
        title: 'Agent Chat: per-turn permissions',
        caption: 'Vault-only, computer access, and web search controls in the composer.'
      },
      { title: 'Agent Chat: inline mention tags for notes, tasks, journals, inbox, and calendar' },
      { title: 'Agent inbox snooze write tool' },
      {
        title: 'Voice memos with transcription and related items',
        caption: 'Inline recorder, transcript previews, and audio-aware mention picker.'
      },
      { title: 'Every AI feature is optional, and off until you turn it on' },
      { title: 'Memrynote CLI' },
      {
        title: 'Paid sync tiers',
        caption:
          'A three-tier pricing page, account-linked checkout, per-vault storage accounting, and sync gated on a real entitlement.'
      },
      {
        title: 'Product telemetry you can switch off',
        caption: 'Anonymous usage and sync-reliability metrics, with a toggle in General settings.'
      },
      { title: 'Landing demo refresh, founder story, feature pages, and this roadmap' },
      { title: 'Terms, Privacy, and Refund pages' },
      { title: 'Date-based release versions with humanized release notes' },
      {
        title: 'Stability and fixes',
        caption:
          'Certificate pins scoped by hostname, a hardened Paddle checkout, dev profiles isolated per worktree, and agent runs that stop cleanly instead of duplicating their final result.'
      }
    ]
  },
  {
    id: '2026-04',
    period: 'April 2026',
    shortMonth: 'Apr',
    items: [
      {
        title: 'Multi-language support',
        caption: 'English, Turkish, and Arabic — full RTL layout, ICU plurals, localized menus.'
      },
      { title: 'Calendar week view with infinite horizontal scroll' },
      { title: 'Google Calendar sync triggers and OAuth diagnostics' },
      { title: 'Calendar inbox-snooze chips with open / unsnooze / reschedule actions' },
      { title: 'Vim hint mode' },
      { title: 'Inline subtasks and inline task blocks in notes' },
      { title: 'Inbox redesign with triage, snooze, and folder creation' },
      { title: 'Sync adapter registry and architecture reset' }
    ]
  },
  {
    id: '2026-03',
    period: 'March 2026',
    shortMonth: 'Mar',
    items: [
      { title: 'White theme and settings panel polish' },
      { title: 'Optional inline AI editing in the editor' },
      { title: 'Graph view' },
      { title: 'Global search' },
      { title: 'Journal redesign with day context and templates' },
      { title: 'Note page with link autocomplete and embeds' }
    ]
  },
  {
    id: '2026-02',
    period: 'February 2026',
    shortMonth: 'Feb',
    milestone: 'Encrypted sync',
    items: [
      {
        title: 'End-to-end encrypted sync',
        caption:
          'XChaCha20-Poly1305, Ed25519, and Argon2id via libsodium. Server never sees plaintext.'
      },
      { title: 'CRDT sync for notes and journals (Yjs)' },
      { title: 'Field-level vector clocks for tasks and projects' },
      { title: 'Sync E2EE rollout: Phases 1 through 15' }
    ]
  },
  {
    id: '2026-01',
    period: 'January 2026',
    shortMonth: 'Jan',
    shortYear: '’26',
    items: [
      { title: 'Folder view with table layout, columns, filters, and formulas' },
      { title: 'Advanced search with operators and filters' },
      { title: 'Reminders for notes, journals, and highlights' },
      { title: 'Templates with folder defaults and version history' },
      { title: 'Optional AI filing suggestions with feedback tracking' },
      { title: 'Local embedding vector search via sqlite-vec' },
      { title: 'Property drag-and-drop, renaming, and unified API' },
      { title: 'Test infrastructure: Vitest and Playwright with seeded fixtures' },
      { title: 'Sync E2EE architecture and specification' }
    ]
  },
  {
    id: '2025-12',
    period: 'December 2025',
    shortMonth: 'Dec',
    shortYear: '’25',
    items: [
      { title: 'Initial app scaffold and sidebar navigation' },
      {
        title: 'Task system v1',
        caption:
          'List, Kanban, subtasks, due dates, priorities, recurring rules, drag-and-drop, and bulk actions.'
      },
      { title: 'Split-view tab system with drag-and-drop between panes' },
      {
        title: 'Rich-text note editor',
        caption:
          'Slash commands, callouts, wiki-links, tags, properties, attachments, and version history.'
      },
      {
        title: 'Journal v1',
        caption: 'Day cards, calendar heatmap, focus mode, and optional AI suggestions.'
      },
      {
        title: 'Inbox capture: text, URLs, images, and voice',
        caption: 'Quick-capture window with a global shortcut.'
      },
      { title: 'Vault management and full-text search (Drizzle + SQLite + FTS5)' }
    ]
  }
] as const

export function roadmapFor(releases: readonly ChangelogRelease[]) {
  const shipped = new Set<string>()
  const months = new Map(history.map((group) => [group.id, group]))
  for (const release of releases) {
    if (!release.shipped?.length) continue
    const id = release.date.slice(0, 7)
    const date = new Date(release.date + 'T12:00:00Z')
    const group = months.get(id) ?? {
      id,
      period: date.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      shortMonth: date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }),
      items: []
    }
    const additions = release.shipped.map(({ title, caption }) => {
      const item = [...active, ...planned].find((entry) => entry.title === title)
      if (!item || shipped.has(title)) throw new Error('Unknown or repeated roadmap item: ' + title)
      shipped.add(title)
      return { ...item, caption, changelogTag: release.tag }
    })
    months.set(id, { ...group, items: [...group.items, ...additions] })
  }
  const launched = [...months.values()]
  launched.sort((a, b) => b.id.localeCompare(a.id))
  return {
    active: active.filter((item) => !shipped.has(item.title)),
    planned: planned.filter((item) => !shipped.has(item.title)),
    launched
  }
}

export const {
  active: ACTIVE_ITEMS,
  planned: PLANNED_ITEMS,
  launched: LAUNCHED_GROUPS
} = roadmapFor(CHANGELOG_RELEASES)

export const TOTAL_LAUNCHED = LAUNCHED_GROUPS.reduce((sum, group) => sum + group.items.length, 0)

export interface TimelineBar {
  readonly id: string | null
  readonly month: string
  readonly year?: string
  readonly count: number
  readonly milestone?: string
}

const GROUP_BY_ID = new Map(LAUNCHED_GROUPS.map((g) => [g.id, g]))

const additionalMonths = LAUNCHED_GROUPS.filter((group) => group.id > '2026-12')
additionalMonths.reverse()

const TIMELINE_ORDER: readonly { id: string; month: string; year?: string }[] = [
  { id: '2025-12', month: 'Dec', year: '’25' },
  { id: '2026-01', month: 'Jan', year: '’26' },
  { id: '2026-02', month: 'Feb' },
  { id: '2026-03', month: 'Mar' },
  { id: '2026-04', month: 'Apr' },
  { id: '2026-05', month: 'May' },
  { id: '2026-06', month: 'Jun' },
  { id: '2026-07', month: 'Jul' },
  { id: '2026-08', month: 'Aug' },
  { id: '2026-09', month: 'Sep' },
  { id: '2026-10', month: 'Oct' },
  { id: '2026-11', month: 'Nov' },
  { id: '2026-12', month: 'Dec' },
  ...additionalMonths.map((group) => ({
    id: group.id,
    month: group.shortMonth,
    year: '’' + group.id.slice(2, 4)
  }))
]

export const TIMELINE_BARS: readonly TimelineBar[] = TIMELINE_ORDER.map(({ id, month, year }) => {
  const group = GROUP_BY_ID.get(id)
  return {
    id: group ? group.id : null,
    month,
    year,
    count: group ? group.items.length : 0,
    milestone: group?.milestone
  }
})

export const MAX_TIMELINE_COUNT = Math.max(...TIMELINE_BARS.map((b) => b.count), 1)

const CHANGELOG_TAGS = new Set(CHANGELOG_RELEASES.map((release) => release.tag))

const LATEST_RELEASE_BY_MONTH = new Map<string, string>()
for (const release of CHANGELOG_RELEASES) {
  const monthId = release.date.slice(0, 7)
  if (!LATEST_RELEASE_BY_MONTH.has(monthId)) {
    LATEST_RELEASE_BY_MONTH.set(monthId, release.tag)
  }
}

export function resolveRoadmapChangelogHref(groupId: string, item?: RoadmapItem): string {
  if (item?.changelogTag && CHANGELOG_TAGS.has(item.changelogTag)) {
    return `/changelog#${item.changelogTag}`
  }
  const monthTag = LATEST_RELEASE_BY_MONTH.get(groupId)
  if (monthTag) {
    return `/changelog#${monthTag}`
  }
  return '/changelog'
}
