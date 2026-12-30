import * as importGuides from './import-guides'
import * as calendarGuides from './calendar-guides'
import * as canvasGuides from './canvas-guides'
import { IMPORT_FROM_EVERNOTE_GUIDE } from './evernote-import-guide'
import { FIND_NOTE_GUIDES } from './find-note-guides'
import { GOOGLE_KEEP_IMPORT_GUIDE } from './import-features'
import { IMPORT_FROM_NOTEPLAN_GUIDE } from './import-from-noteplan-guide'
import { IMPORT_FROM_RAINDROP_GUIDE } from './raindrop-import-guide'
import { IMPORT_FROM_ROAM_RESEARCH_GUIDE } from './import-from-roam-research-guide'
import { CAPTURE_EDITABLE_TEXT_WITH_LENS_GUIDE } from './lens-guides'
import * as searchGuides from './search-guides'
import * as vaultGuides from './vault-guides'
import * as workspaceGuides from './workspace-guides'
import * as inboxFeatures from './inbox-features'
import { IPHONE_IPAD_WIDGETS, SET_UP_AN_IPHONE_ACTION_BUTTON_SHORTCUT_GUIDE } from './ios-guides'
import * as journalGuides from './journal-guides'
import {
  BROWSE_NOTES_IN_A_GALLERY_GUIDE,
  CREATE_A_NOTE_TEMPLATE_GUIDE,
  EDIT_MULTIPLE_NOTES_AT_ONCE_GUIDE,
  FOLDER_VIEWS_GUIDE,
  NESTED_FOLDERS_GUIDE,
  ORGANIZE_WITH_TAGS_GUIDE,
  SET_A_DEFAULT_TEMPLATE_FOR_A_FOLDER_GUIDE,
  SUGGEST_TAG_FIELD_VALUES_WITH_AI_GUIDE,
  TAGS_WITH_FIELDS_GUIDE,
  TURN_AN_EXISTING_NOTE_INTO_A_TEMPLATE_GUIDE,
  USE_A_CUSTOM_ICON_GUIDE,
  USE_VARIABLES_IN_TEMPLATES_GUIDE,
  VISUALIZE_A_FOLDER_AS_A_CHART_GUIDE
} from './organize-note-guides'
import * as taskGuides from './task-guides'

export type FeaturePillarId =
  | 'notes'
  | 'inbox'
  | 'tasks'
  | 'journal'
  | 'calendar'
  | 'canvas'
  | 'agent'
  | 'privacy'
  | 'workspace'
  | 'ios'

export type FeatureBadgeTone = 'sage' | 'peach' | 'sky' | 'lilac' | 'rose' | 'mint' | 'stone'

export type FeaturePillarSpec = {
  readonly id: FeaturePillarId
  readonly label: string
  readonly tone: FeatureBadgeTone
}

export type AllFeatureItem = {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly pillar: FeaturePillarId
  readonly tag?: string
  readonly guide?: `/features/${string}`
}

export const ALPHABET_LETTERS = [
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
  'M',
  'N',
  'O',
  'P',
  'Q',
  'R',
  'S',
  'T',
  'U',
  'V',
  'W',
  'X',
  'Y',
  'Z'
] as const

export type AlphabetLetter = (typeof ALPHABET_LETTERS)[number]

export type FeatureLetterGroup = {
  readonly letter: AlphabetLetter
  readonly items: readonly AllFeatureItem[]
}

export const FEATURE_PILLARS: readonly FeaturePillarSpec[] = [
  { id: 'notes', label: 'Notes', tone: 'sage' },
  { id: 'inbox', label: 'Inbox', tone: 'peach' },
  { id: 'tasks', label: 'Tasks', tone: 'sky' },
  { id: 'journal', label: 'Journal', tone: 'lilac' },
  { id: 'calendar', label: 'Calendar', tone: 'sky' },
  { id: 'canvas', label: 'Canvas', tone: 'lilac' },
  { id: 'agent', label: 'Agent', tone: 'rose' },
  { id: 'privacy', label: 'Privacy', tone: 'mint' },
  { id: 'workspace', label: 'Workspace', tone: 'stone' },
  { id: 'ios', label: 'iOS', tone: 'stone' }
] as const

export const FEATURE_PILLAR_BY_ID: Readonly<Record<FeaturePillarId, FeaturePillarSpec>> = {
  notes: FEATURE_PILLARS[0],
  inbox: FEATURE_PILLARS[1],
  tasks: FEATURE_PILLARS[2],
  journal: FEATURE_PILLARS[3],
  calendar: FEATURE_PILLARS[4],
  canvas: FEATURE_PILLARS[5],
  agent: FEATURE_PILLARS[6],
  privacy: FEATURE_PILLARS[7],
  workspace: FEATURE_PILLARS[8],
  ios: FEATURE_PILLARS[9]
}

export const ALL_FEATURES: readonly AllFeatureItem[] = [
  // A
  journalGuides.MONTHLY_JOURNAL_HEATMAP_GUIDE,
  {
    id: 'add-a-code-block',
    title: 'Add a code block',
    description:
      'Insert a code block with /code, add a snippet and choose its language for syntax highlighting in a desktop note.',
    pillar: 'notes',
    guide: '/features/add-a-code-block'
  },
  {
    id: 'add-a-cover-image',
    title: 'Add a cover image',
    description: 'Put a picture above a desktop note’s title and choose which part stays in view.',
    pillar: 'notes',
    guide: '/features/add-a-cover-image'
  },
  {
    id: 'add-comments-to-a-note',
    title: 'Add comments to a note',
    description:
      'Leave a question beside specific words in a desktop note, then resolve it when you’re done.',
    pillar: 'notes',
    guide: '/features/add-comments-to-a-note'
  },
  journalGuides.ADD_DAILY_READWISE_HIGHLIGHTS_TO_YOUR_JOURNAL_GUIDE,
  canvasGuides.ADD_VAULT_ITEMS_TO_A_CANVAS_GUIDE,
  {
    id: 'agent-chat',
    title: 'Agent Chat',
    description:
      'Run Claude Code, Codex, Antigravity or a local model against your vault with approval-gated edits.',
    pillar: 'agent',
    tag: 'Approval-gated',
    guide: '/features/start-an-agent-chat'
  },
  {
    id: 'aliases',
    title: 'Aliases',
    description:
      'Give any note alternative names so search and wiki-links find it however you remember it.',
    pillar: 'notes',
    guide: '/features/give-a-note-an-alias'
  },
  inboxFeatures.ARCHIVE_A_CAPTURE_GUIDE,
  {
    id: 'arrange-blocks-in-columns',
    title: 'Arrange blocks in columns',
    description: 'Put related blocks side by side in a desktop note, then resize the columns.',
    pillar: 'notes',
    guide: '/features/arrange-blocks-in-columns'
  },
  canvasGuides.ARRANGE_CARDS_BY_PROPERTY_GUIDE,
  {
    id: 'attach-files-to-a-note',
    title: 'Attach files to a note',
    description:
      'Put a source file beside your notes. Read a PDF inline or reuse a file already in your vault.',
    pillar: 'notes',
    guide: '/features/attach-files-to-a-note'
  },
  {
    id: 'audio-voice-blocks',
    title: 'Audio & voice blocks',
    description: 'Add and play audio in a note by embedding a recording from your vault.',
    pillar: 'notes',
    tag: 'On-device',
    guide: '/features/add-and-play-audio-in-a-note'
  },

  // B
  {
    id: 'back-up-your-recovery-phrase',
    title: 'Back up your recovery phrase',
    description: 'Save the 24 words in order during desktop setup and check three from your copy.',
    pillar: 'privacy',
    guide: '/features/back-up-your-recovery-phrase'
  },
  {
    id: 'backlinks',
    title: 'Backlinks',
    description: 'Find notes and journal entries that link to the current note, with excerpts.',
    pillar: 'notes',
    guide: '/features/find-notes-that-link-to-this-note'
  },
  vaultGuides.BOOKMARK_FREQUENTLY_USED_ITEMS_GUIDE,
  taskGuides.BREAK_A_TASK_INTO_SUBTASKS_GUIDE,
  BROWSE_NOTES_IN_A_GALLERY_GUIDE,
  {
    id: 'build-a-diagram',
    title: 'Build a diagram',
    description:
      'Insert a Mermaid diagram in a desktop note and turn a travel plan into a flowchart with two branches.',
    pillar: 'notes',
    guide: '/features/build-a-diagram'
  },
  taskGuides.BUILD_AND_SAVE_A_TASK_FILTER_GUIDE,

  // C
  {
    id: 'calendar-views',
    title: 'Calendar views',
    description:
      'Switch between Day, Week, Month, Year, and Timeline to see appointments, deadlines, and scheduled work.',
    pillar: 'calendar',
    guide: '/features/switch-calendar-views'
  },
  canvasGuides.CANVAS_BOARDS_GUIDE,
  inboxFeatures.CAPTURE_IDEA_GUIDE,
  CAPTURE_EDITABLE_TEXT_WITH_LENS_GUIDE,
  {
    id: 'chart-blocks',
    title: 'Chart blocks',
    description:
      'Chart a property over time in a desktop note, leave gaps for missing days, and open the Journal entry behind a point.',
    pillar: 'notes',
    guide: '/features/chart-a-property-over-time'
  },
  {
    id: 'check-spelling-and-manage-dictionary-entries',
    title: 'Check spelling and manage dictionary entries',
    description:
      'Correct typos in desktop notes or keep an intentional spelling with your personal dictionary.',
    pillar: 'notes',
    guide: '/features/check-spelling-and-manage-dictionary-entries'
  },
  vaultGuides.CHECK_WHETHER_A_NOTE_HAS_SYNCED_GUIDE,
  taskGuides.CHOOSE_A_DEFAULT_PROJECT_GUIDE,
  vaultGuides.CHOOSE_VAULTS_TO_DOWNLOAD_GUIDE,
  inboxFeatures.WEB_CLIPPER_GUIDE,
  {
    id: 'command-line-cli',
    title: 'Command line (CLI)',
    description:
      'Script your vault from the terminal: create notes, add tasks, log journal entries and search.',
    pillar: 'workspace',
    guide: '/features/use-memrynote-from-the-command-line'
  },
  {
    id: 'command-palette',
    title: 'Command palette',
    description: 'Find an action by name and run it without leaving your note.',
    pillar: 'workspace',
    tag: '⌘P',
    guide: '/features/run-a-command-from-the-palette'
  },

  calendarGuides.CONNECT_A_CALDAV_ACCOUNT_GUIDE,
  searchGuides.CONNECT_A_CLOUD_AI_PROVIDER_GUIDE,
  ...taskGuides.withObsidianCheckboxGuide(canvasGuides.CONNECT_CARDS_ON_A_CANVAS_GUIDE),
  calendarGuides.CREATE_A_CALENDAR_EVENT_GUIDE,
  {
    id: 'create-a-note',
    title: 'Create a note',
    description: 'Start a new note, give it a title and find the Markdown file in your vault.',
    pillar: 'notes',
    guide: '/features/create-a-note'
  },
  CREATE_A_NOTE_TEMPLATE_GUIDE,
  taskGuides.CREATE_A_TASK_INSIDE_A_NOTE_GUIDE,
  {
    id: 'create-a-toggle-list',
    title: 'Create a toggle list',
    description: 'Use /toggle to hide extra details under a short label in a desktop note.',
    pillar: 'notes',
    guide: '/features/create-a-toggle-list'
  },
  {
    id: 'create-and-edit-a-table',
    title: 'Create and edit a table',
    description:
      'Use /table to put a grid in a desktop note, then add rows and columns without starting over.',
    pillar: 'notes',
    guide: '/features/create-and-edit-a-table'
  },
  taskGuides.CUSTOMIZE_PROJECT_STATUSES_GUIDE,

  // D
  {
    id: 'daily-journal',
    title: 'Daily journal',
    description:
      'Write a daily journal entry in your vault and return to the saved Markdown page by date.',
    pillar: 'journal',
    guide: '/features/write-a-daily-journal-entry'
  },
  {
    id: 'day-panel',
    title: 'Day panel',
    description: 'Pick a date and plan your day by giving due tasks a time beside calendar events.',
    pillar: 'workspace',
    tag: '⇧⌘B',
    guide: '/features/plan-your-day-in-the-day-panel'
  },
  {
    id: 'display-density-themes',
    title: 'Display density & themes',
    description:
      'Change the theme and color mode on desktop. This guide does not cover accent tint, font family, or row density.',
    pillar: 'workspace',
    guide: '/features/change-the-theme-and-color-mode'
  },

  searchGuides.DOWNLOAD_ADDITIONAL_OCR_LANGUAGES_GUIDE,
  {
    id: 'draw-on-a-whiteboard-inside-a-note',
    title: 'Draw on a whiteboard inside a note',
    description: 'Use /whiteboard to draw with arrows, labels or freehand strokes right in a note.',
    pillar: 'notes',
    guide: '/features/draw-on-a-whiteboard-inside-a-note'
  },

  // E
  EDIT_MULTIPLE_NOTES_AT_ONCE_GUIDE,
  {
    id: 'embed-a-view-in-a-note',
    title: 'Embed a view in a note',
    description:
      'Use /view to put a live list from an existing folder inside a desktop note and open the original notes from its rows.',
    pillar: 'notes',
    guide: '/features/embed-a-view-in-a-note'
  },
  {
    id: 'end-to-end-encryption',
    title: 'End-to-end encryption',
    description:
      'Every synced note, task, journal and attachment is encrypted on your device before leaving it.',
    pillar: 'privacy',
    tag: 'XChaCha20',
    guide: '/features/understand-what-encryption-protects'
  },
  {
    id: 'export-a-note-as-markdown-with-the-cli',
    title: 'Export a note as Markdown with the CLI',
    description: 'Find a note ID and save a separate Markdown copy from your terminal.',
    pillar: 'notes',
    guide: '/features/export-a-note-as-markdown-with-the-cli'
  },
  {
    id: 'export-pdf-markdown',
    title: 'Export to PDF & Markdown',
    description:
      'Save a note as a PDF on Mac for sharing or printing, or use the original Markdown file from your vault.',
    pillar: 'notes',
    guide: '/features/export-a-note-to-pdf'
  },

  // F
  inboxFeatures.FILTER_AND_SEARCH_INBOX_GUIDE,
  ...FIND_NOTE_GUIDES,
  FOLDER_VIEWS_GUIDE,
  {
    id: 'format-text-with-markdown-shortcuts',
    title: 'Format text with Markdown shortcuts',
    description:
      'Use two hash marks to start a heading and asterisks to make a word bold as you type in a desktop note.',
    pillar: 'notes',
    guide: '/features/format-text-with-markdown-shortcuts'
  },
  {
    id: 'formula-columns',
    title: 'Formula columns',
    description: 'Compute live values from note properties right inside folder and tag views.',
    pillar: 'notes'
  },
  {
    id: 'full-text-search',
    title: 'Full-text search',
    description:
      'Instant local SQLite FTS5 search across notes, journals, tasks, inbox items and PDF text.',
    pillar: 'workspace',
    tag: '⌘K',
    guide: '/features/search-the-full-text-of-your-vault'
  },

  // G
  {
    id: 'google-calendar-sync',
    title: 'Google Calendar sync',
    description:
      'Connect Google Calendar, choose which calendars to show, and decide whether to send events back.',
    pillar: 'calendar',
    guide: '/features/connect-google-calendar'
  },
  {
    id: 'graph-view',
    title: 'Graph view',
    description: 'See how notes, journal days, tasks and tags link in a vault or local graph.',
    pillar: 'notes',
    guide: '/features/explore-your-notes-in-graph-view'
  },
  taskGuides.GROUP_AND_SORT_TASKS_GUIDE,
  canvasGuides.GROUP_CARDS_BY_SIMILARITY_GUIDE,
  {
    id: 'group-notes-by-property',
    title: 'Group notes by property',
    description:
      'Split a desktop folder table by a property such as Stage, with counts and a group for notes without a value.',
    pillar: 'notes',
    guide: '/features/group-notes-by-property'
  },

  // H
  {
    id: 'highlight-important-text-with-callouts',
    title: 'Highlight important text with callouts',
    description:
      'Use /callout to set a warning, tip or instruction apart in a desktop note without retyping it.',
    pillar: 'notes',
    guide: '/features/highlight-important-text-with-callouts'
  },
  {
    id: 'home-dashboard',
    title: 'Home dashboard',
    description: 'Arrange and resize widgets for folders, tasks, and more on your Home board.',
    pillar: 'workspace',
    guide: '/features/customize-your-home-dashboard'
  },

  // I
  importGuides.IMPORT_FROM_APPLE_JOURNAL_GUIDE,
  importGuides.IMPORT_FROM_APPLE_NOTES_GUIDE,
  importGuides.IMPORT_FROM_BEAR_GUIDE,
  IMPORT_FROM_EVERNOTE_GUIDE,
  GOOGLE_KEEP_IMPORT_GUIDE,
  vaultGuides.IMPORT_FROM_HTML_GUIDE,
  vaultGuides.IMPORT_FROM_MARKDOWN_GUIDE,
  IMPORT_FROM_NOTEPLAN_GUIDE,
  vaultGuides.IMPORT_FROM_ONENOTE_GUIDE,
  IMPORT_FROM_RAINDROP_GUIDE,
  IMPORT_FROM_ROAM_RESEARCH_GUIDE,
  taskGuides.IMPORT_TASKS_FROM_TICKTICK_GUIDE,
  ...importGuides.IMPORTER_FEATURES,
  inboxFeatures.INBOX_TRIAGE,
  {
    id: 'inline-ai-menu',
    title: 'Inline AI menu',
    description:
      'Edit selected text with AI in a desktop note. Use Fix Grammar or Improve Writing and review the suggestion before keeping it.',
    pillar: 'agent',
    tag: 'Opt-in',
    guide: '/features/edit-selected-text-with-ai'
  },
  {
    id: 'insert-blocks-with-slash-commands',
    title: 'Insert blocks with slash commands',
    description:
      'Type / in a desktop note to find a block or turn an existing line into a checklist item without retyping it.',
    pillar: 'notes',
    guide: '/features/insert-blocks-with-slash-commands'
  },
  IPHONE_IPAD_WIDGETS,

  // J
  journalGuides.JOURNAL_TEMPLATES_GUIDE,

  // K
  {
    id: 'kanban-list-views',
    title: 'Kanban & list views',
    description: 'Switch between grouped task rows and a Kanban board in desktop Tasks.',
    pillar: 'tasks',
    guide: '/features/switch-between-list-and-kanban-views'
  },
  workspaceGuides.KEYBOARD_SHORTCUTS_FEATURE,

  // L
  {
    id: 'lens-document-scanner',
    title: 'Lens document scanner',
    description:
      'Scan paper pages, receipts and whiteboards on iPhone and iPad into searchable PDFs with on-device OCR.',
    pillar: 'ios',
    tag: 'OCR',
    guide: '/features/scan-a-paper-document-with-lens'
  },
  {
    id: 'device-linking-qr',
    title: 'Link a new device with a QR code',
    description:
      'Device linking via QR: Scan a code from your unlocked computer to open your synced vault on an iPhone.',
    pillar: 'privacy',
    guide: '/features/link-a-new-device-with-a-qr-code'
  },
  canvasGuides.LINK_A_SHAPE_TO_A_VAULT_ITEM_GUIDE,
  taskGuides.LINK_A_TASK_TO_A_CANVAS_GUIDE,
  {
    id: 'link-to-a-specific-heading',
    title: 'Link to a specific heading',
    description: 'Use a wiki link to open the exact section you need inside a desktop note.',
    pillar: 'notes',
    guide: '/features/link-to-a-specific-heading'
  },
  {
    id: 'local-ai-filing',
    title: 'Local AI filing',
    description:
      'Choose a folder from local suggestions in the desktop Inbox, or search for another destination before filing.',
    pillar: 'inbox',
    guide: '/features/choose-a-folder-with-local-ai-suggestions'
  },
  {
    id: 'local-markdown-vault',
    title: 'Local Markdown vault',
    description:
      'Every note lives as a plain .md file in a folder you choose. Open, back up or move it anytime.',
    pillar: 'privacy',
    tag: '.md files',
    guide: '/features/create-a-local-markdown-vault'
  },
  {
    id: 'localhost-mcp-server',
    title: 'Localhost MCP server',
    description:
      'Connect an external client over MCP for read-only access to notes in your desktop vault.',
    pillar: 'agent',
    tag: 'Read-only',
    guide: '/features/connect-an-external-client-over-mcp'
  },

  // M
  workspaceGuides.MANAGE_AND_PIN_TABS_GUIDE,
  canvasGuides.MIND_MAP_VIEW_GUIDE,
  journalGuides.MOVE_A_BLOCK_TO_ANOTHER_JOURNAL_DAY_GUIDE,
  {
    id: 'move-blocks-within-a-note',
    title: 'Move blocks within a note',
    description:
      'Drag a paragraph, heading or list item to a new position in the same desktop note.',
    pillar: 'notes',
    guide: '/features/move-blocks-within-a-note'
  },
  {
    id: 'multi-device-crdt-sync',
    title: 'Multi-device CRDT sync',
    description:
      'Conflict-free Yjs and vector-clock sync merges simultaneous edits across desktop and iOS automatically.',
    pillar: 'privacy',
    tag: 'Yjs',
    guide: '/features/sync-a-vault-across-devices'
  },

  // N
  searchGuides.NARROW_SEARCH_RESULTS_WITH_FILTERS_GUIDE,
  workspaceGuides.NAVIGATE_WITH_KEYBOARD_HINTS_GUIDE,
  NESTED_FOLDERS_GUIDE,

  // O
  {
    id: 'offline-first-storage',
    title: 'Offline-first storage',
    description:
      'Read, edit notes offline, search and organize without internet. Changes sync when you’re back online if the vault is set up to sync.',
    pillar: 'privacy',
    guide: '/features/edit-notes-offline-and-sync-later'
  },
  inboxFeatures.ON_DEVICE_TRANSCRIPTION_GUIDE,

  vaultGuides.OPEN_AN_EXISTING_FOLDER_AS_A_VAULT_GUIDE,
  canvasGuides.ORGANIZE_CANVASES_IN_FOLDERS_GUIDE,
  canvasGuides.ORGANIZE_CARDS_INTO_SECTIONS_GUIDE,
  ORGANIZE_WITH_TAGS_GUIDE,

  // P
  {
    id: 'pdf-image-ocr-search',
    title: 'PDF & image OCR search',
    description: 'Search inside PDFs and images using on-device text extraction and OCR.',
    pillar: 'workspace',
    guide: '/features/search-inside-pdfs-and-images'
  },
  {
    id: 'portals',
    title: 'Portals',
    description:
      'Show a live block inside another desktop note and edit the original text from either place.',
    pillar: 'notes',
    tag: '((',
    guide: '/features/reuse-a-live-block-with-a-portal'
  },
  {
    id: 'preview-a-web-link',
    title: 'Preview a web link',
    description: 'Preview a website from a desktop note without opening another browser tab.',
    pillar: 'notes',
    guide: '/features/preview-a-web-link'
  },
  inboxFeatures.PROCESS_MULTIPLE_CAPTURES_GUIDE,
  {
    id: 'projects-hub',
    title: 'Projects hub',
    description:
      'Create a project and keep its tasks, notes, files, events and progress together in one tab.',
    pillar: 'tasks',
    guide: '/features/create-a-project'
  },
  {
    id: 'properties',
    title: 'Properties',
    description:
      'Attach typed YAML frontmatter fields — text, number, date, checkbox, rating, select and relations.',
    pillar: 'notes',
    guide: '/features/add-properties-to-a-note'
  },

  // Q
  taskGuides.QUICK_ADD_TASK_GUIDE,

  // R
  {
    id: 'read-a-note-at-different-levels-of-detail',
    title: 'Read a note at different levels of detail',
    description: 'Skim a long desktop note in Brief, then open just the paragraph you need.',
    pillar: 'notes',
    guide: '/features/read-a-note-at-different-levels-of-detail'
  },
  {
    id: 'read-a-pdf-inside-a-note',
    title: 'Read a PDF inside a note',
    description: 'Show the pages of a PDF attachment inline, or switch back to a file link.',
    pillar: 'notes',
    guide: '/features/read-a-pdf-inside-a-note'
  },
  {
    id: 'read-only-note-locks',
    title: 'Read-only note locks',
    description: 'Make a reference note read-only on desktop without hiding it from view.',
    pillar: 'notes',
    guide: '/features/lock-a-note-against-edits'
  },
  {
    id: 'readwise-reader-sync',
    title: 'Readwise & Reader sync',
    description:
      'Pull Kindle, book, article and podcast highlights automatically into your vault as plain Markdown notes.',
    pillar: 'inbox'
  },
  inboxFeatures.RECORD_A_VOICE_MEMO_GUIDE,
  {
    id: 'recover-access-with-your-recovery-phrase',
    title: 'Recover access with your recovery phrase',
    description:
      'Use your saved 24-word recovery phrase to reopen a synced vault. Vault key rotation is not supported.',
    pillar: 'privacy',
    guide: '/features/recover-access-with-your-recovery-phrase'
  },
  inboxFeatures.REMINDERS_SNOOZE,
  calendarGuides.RESCHEDULE_A_CALENDAR_EVENT_GUIDE,
  taskGuides.REVIEW_A_PROJECT_IN_THE_PROJECT_HUB_GUIDE,
  taskGuides.REVIEW_CHANGES_TO_A_TASK_GUIDE,
  {
    id: 'on-this-day',
    title: 'Revisit entries from previous years',
    description: 'Use On this day to read journal entries from the same date in other years.',
    pillar: 'journal',
    guide: '/features/revisit-entries-from-previous-years'
  },
  searchGuides.RUN_A_CUSTOM_PROMPT_ON_SELECTED_TEXT_GUIDE,
  searchGuides.RUN_A_LOCAL_AI_MODEL_WITH_OLLAMA_GUIDE,

  // S
  inboxFeatures.SAVE_READABLE_ARTICLE_GUIDE,
  inboxFeatures.SAVE_A_SOCIAL_POST_GUIDE,
  {
    id: 'saved-filter-presets',
    title: 'Saved filter presets',
    description:
      'Filter notes and save a view in a folder. Tasks uses a separate saved filter system.',
    pillar: 'tasks',
    guide: '/features/filter-notes-and-save-a-view'
  },
  calendarGuides.SCHEDULE_A_TASK_ON_THE_CALENDAR_GUIDE,
  inboxFeatures.SCHEDULE_INBOX_REVIEW_REMINDER_GUIDE,
  searchGuides.SEARCH_BY_MEANING_GUIDE,
  {
    id: 'semantic-connections',
    title: 'Semantic connections',
    description:
      'Discover related notes on desktop from the local similarity index, even when no link connects them.',
    pillar: 'agent',
    tag: 'On-device',
    guide: '/features/discover-related-notes'
  },
  SET_A_DEFAULT_TEMPLATE_FOR_A_FOLDER_GUIDE,
  taskGuides.SET_A_REMINDER_ON_A_NOTE_GUIDE,
  taskGuides.SET_A_START_DATE_FOR_A_TASK_GUIDE,
  taskGuides.SET_TASK_DATES_GUIDE,
  taskGuides.SET_UP_A_RECURRING_TASK_GUIDE,
  SET_UP_AN_IPHONE_ACTION_BUTTON_SHORTCUT_GUIDE,
  calendarGuides.SHOW_CALENDARS_FROM_YOUR_MAC_GUIDE,
  calendarGuides.SHOW_DATED_NOTES_ON_THE_CALENDAR_GUIDE,
  inboxFeatures.STICKY_QUICK_NOTE_GUIDE,
  calendarGuides.SUBSCRIBE_TO_AN_ICS_CALENDAR_GUIDE,
  SUGGEST_TAG_FIELD_VALUES_WITH_AI_GUIDE,
  inboxFeatures.SYNC_ARTICLES_FROM_READWISE_READER_GUIDE,

  // T
  TAGS_WITH_FIELDS_GUIDE,
  taskGuides.TASK_NOTE_LINKING_GUIDE,
  journalGuides.TRACK_HABITS_WITH_JOURNAL_PROPERTIES_GUIDE,

  canvasGuides.TURN_A_MIND_MAP_INTO_A_CANVAS_GUIDE,
  TURN_AN_EXISTING_NOTE_INTO_A_TEMPLATE_GUIDE,
  importGuides.TURN_CSV_ROWS_INTO_NOTES_GUIDE,
  {
    id: 'feature-toggles',
    title: 'Turn optional features on or off',
    description:
      'Find feature toggles in Settings → Modules. Hide Tasks from the desktop rail and bring it back without deleting your tasks.',
    pillar: 'workspace',
    guide: '/features/turn-optional-features-on-or-off'
  },

  // U
  taskGuides.UPDATE_MULTIPLE_TASKS_AT_ONCE_GUIDE,
  USE_A_CUSTOM_ICON_GUIDE,
  searchGuides.USE_AN_AGENT_FROM_YOUR_TERMINAL_GUIDE,
  canvasGuides.USE_THE_SHAPE_LIBRARY_GUIDE,
  USE_VARIABLES_IN_TEMPLATES_GUIDE,

  // V
  {
    id: 'version-history',
    title: 'Version history',
    description:
      'Preview and restore an earlier version of a note from its local history on desktop.',
    pillar: 'notes',
    guide: '/features/restore-an-earlier-version-of-a-note'
  },
  VISUALIZE_A_FOLDER_AS_A_CHART_GUIDE,

  // W
  {
    id: 'wiki-links',
    title: 'Wiki-links',
    description:
      'Link notes as you think, with instant autocomplete, aliases and automatic rename tracking.',
    pillar: 'notes',
    tag: '[[',
    guide: '/features/link-two-notes'
  },
  workspaceGuides.WORK_IN_SPLIT_PANES_GUIDE,
  {
    id: 'write-equations-in-latex',
    title: 'Write equations in LaTeX',
    description: 'Typeset editable LaTeX equations on their own lines in desktop notes.',
    pillar: 'notes',
    guide: '/features/write-equations-in-latex'
  }
] as const

export const FEATURE_SUMMARY_STATS = [
  { value: String(ALL_FEATURES.length), label: 'Shipped features' },
  { value: '0', label: 'Plugins required' },
  { value: '100%', label: 'Works offline' },
  { value: '17', label: 'App importers' }
] as const

export const REASSURANCE_TOGGLES = [
  { id: 'journal', label: 'Journal', defaultOn: true },
  { id: 'calendar', label: 'Calendar', defaultOn: false },
  { id: 'ai', label: 'AI', defaultOn: false }
] as const

export type ReassuranceToggleId = (typeof REASSURANCE_TOGGLES)[number]['id']

function isAlphabetLetter(char: string): char is AlphabetLetter {
  return char.length === 1 && char >= 'A' && char <= 'Z'
}

export function getFeatureLetter(title: string): AlphabetLetter {
  const first = title.trim().charAt(0).toUpperCase()
  return isAlphabetLetter(first) ? first : 'A'
}

export function filterFeatures(
  features: readonly AllFeatureItem[],
  options: { readonly pillar: FeaturePillarId | 'all'; readonly query: string }
): readonly AllFeatureItem[] {
  const normalizedQuery = options.query.trim().toLowerCase()

  return features.filter((feature) => {
    if (options.pillar !== 'all' && feature.pillar !== options.pillar) {
      return false
    }
    if (!normalizedQuery) return true

    const pillarLabel = FEATURE_PILLAR_BY_ID[feature.pillar].label.toLowerCase()
    const tagText = feature.tag?.toLowerCase() ?? ''

    return (
      feature.title.toLowerCase().includes(normalizedQuery) ||
      feature.description.toLowerCase().includes(normalizedQuery) ||
      pillarLabel.includes(normalizedQuery) ||
      tagText.includes(normalizedQuery)
    )
  })
}

export function groupFeaturesByLetter(
  features: readonly AllFeatureItem[]
): readonly FeatureLetterGroup[] {
  const buckets = new Map<AlphabetLetter, AllFeatureItem[]>()

  for (const feature of features) {
    const letter = getFeatureLetter(feature.title)
    const bucket = buckets.get(letter)
    if (bucket) {
      bucket.push(feature)
    } else {
      buckets.set(letter, [feature])
    }
  }

  const groups: FeatureLetterGroup[] = []
  for (const letter of ALPHABET_LETTERS) {
    const items = buckets.get(letter)
    if (items && items.length > 0) {
      groups.push({ letter, items })
    }
  }

  return groups
}

export function countFeaturesByPillar(
  features: readonly AllFeatureItem[]
): Readonly<Record<FeaturePillarId, number>> {
  const counts: Record<FeaturePillarId, number> = {
    notes: 0,
    inbox: 0,
    tasks: 0,
    journal: 0,
    calendar: 0,
    canvas: 0,
    agent: 0,
    privacy: 0,
    workspace: 0,
    ios: 0
  }

  for (const feature of features) {
    counts[feature.pillar] += 1
  }

  return counts
}
