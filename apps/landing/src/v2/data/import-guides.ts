import type { AllFeatureItem } from './all-features-data'

export const IMPORT_FROM_APPLE_JOURNAL_GUIDE: AllFeatureItem = {
  id: 'import-from-apple-journal',
  title: 'Import from Apple Journal',
  description: 'Bring text from an Apple Journal HTML export into MemryNote as dated notes.',
  pillar: 'privacy',
  guide: '/features/import-from-apple-journal'
}

export const IMPORT_FROM_APPLE_NOTES_GUIDE = {
  id: 'import-from-apple-notes',
  title: 'Import from Apple Notes',
  description:
    'Bring selected folders from a local Apple Notes library (NoteStore.sqlite) into MemryNote on macOS.',
  pillar: 'privacy',
  tag: 'macOS',
  guide: '/features/import-from-apple-notes'
} satisfies AllFeatureItem

export const IMPORT_FROM_BEAR_GUIDE = {
  id: 'import-from-bear',
  title: 'Import from Bear',
  description:
    'Move Bear notes into your desktop vault and check the imported tags, attachments, and links.',
  pillar: 'privacy',
  tag: '.bear2bk',
  guide: '/features/import-from-bear'
} satisfies AllFeatureItem

export const TURN_CSV_ROWS_INTO_NOTES_GUIDE = {
  id: 'turn-csv-rows-into-notes',
  title: 'Turn CSV rows into notes',
  description: 'Import a spreadsheet CSV on desktop and keep the other columns as note properties.',
  pillar: 'notes',
  guide: '/features/turn-csv-rows-into-notes'
} satisfies AllFeatureItem

const IMPORT_TASKS_FROM_TODOIST_GUIDE = {
  id: 'import-tasks-from-todoist',
  title: 'Import tasks from Todoist',
  description: 'Bring Todoist project CSVs into MemryNote as separate desktop projects.',
  pillar: 'tasks',
  guide: '/features/import-tasks-from-todoist'
} satisfies AllFeatureItem

const IMPORTERS_FEATURE = {
  id: 'importers',
  title: 'Importers',
  description:
    'Bring vaults from Notion, Obsidian, Apple Notes, Evernote, Bear, Roam, Todoist and TickTick with folders and dates intact.',
  pillar: 'privacy',
  tag: '17 formats',
  guide: '/features/import-from-notion'
} satisfies AllFeatureItem

export const IMPORTER_FEATURES = [IMPORT_TASKS_FROM_TODOIST_GUIDE, IMPORTERS_FEATURE] as const
