import type { AllFeatureItem } from './all-features-data'

export const IMPORT_FROM_BEAR_GUIDE = {
  id: 'import-from-bear',
  title: 'Import from Bear',
  description:
    'Move Bear notes into your desktop vault and check the imported tags, attachments, and links.',
  pillar: 'privacy',
  tag: '.bear2bk',
  guide: '/features/import-from-bear'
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
