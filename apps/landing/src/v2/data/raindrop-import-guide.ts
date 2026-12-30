import type { AllFeatureItem } from './all-features-data'
import { IMPORT_FROM_ROAM_RESEARCH_GUIDE } from './import-from-roam-research-guide'

const IMPORT_FROM_RAINDROP_GUIDE: AllFeatureItem = {
  id: 'import-from-raindrop',
  title: 'Import from Raindrop',
  description: 'Preview a Raindrop CSV export and bring its bookmarks into the Inbox as links.',
  pillar: 'inbox',
  guide: '/features/import-from-raindrop'
}

export const RAINDROP_AND_ROAM_IMPORT_GUIDES: readonly AllFeatureItem[] = [
  IMPORT_FROM_RAINDROP_GUIDE,
  IMPORT_FROM_ROAM_RESEARCH_GUIDE
]
