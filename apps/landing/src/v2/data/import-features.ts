import type { AllFeatureItem } from './all-features-data'

export const GOOGLE_KEEP_IMPORT_GUIDE = {
  id: 'import-from-google-keep',
  title: 'Import from Google Keep',
  description:
    'Import a local Google Takeout ZIP or Keep JSON files, then check your labels, checklists, and attachments on desktop.',
  pillar: 'privacy',
  guide: '/features/import-from-google-keep'
} satisfies AllFeatureItem

export const IMPORTERS_FEATURE = {
  id: 'importers',
  title: 'Importers',
  description:
    'Bring vaults from Notion, Obsidian, Apple Notes, Evernote, Bear, Roam, Todoist and TickTick with folders and dates intact.',
  pillar: 'privacy',
  tag: '17 formats',
  guide: '/features/import-from-notion'
} satisfies AllFeatureItem
