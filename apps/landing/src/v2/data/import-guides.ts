import type { AllFeatureItem } from './all-features-data'

export const IMPORT_FEATURES = [
  {
    id: 'import-from-apple-notes',
    title: 'Import from Apple Notes',
    description:
      'Bring selected folders from a local Apple Notes library (NoteStore.sqlite) into MemryNote on macOS.',
    pillar: 'privacy',
    tag: 'macOS',
    guide: '/features/import-from-apple-notes'
  },
  {
    id: 'importers',
    title: 'Importers',
    description:
      'Bring vaults from Notion, Obsidian, Apple Notes, Evernote, Bear, Roam, Todoist and TickTick with folders and dates intact.',
    pillar: 'privacy',
    tag: '17 formats',
    guide: '/features/import-from-notion'
  }
] satisfies readonly AllFeatureItem[]
