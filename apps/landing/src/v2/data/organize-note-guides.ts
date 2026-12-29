import type { AllFeatureItem } from './all-features-data'

export const BROWSE_NOTES_IN_A_GALLERY_GUIDE = {
  id: 'browse-notes-in-a-gallery',
  title: 'Browse notes in a gallery',
  description:
    'Switch a desktop folder to Gallery and recognize notes by their cover images, icons, and tags.',
  pillar: 'notes',
  guide: '/features/browse-notes-in-a-gallery'
} satisfies AllFeatureItem

export const NESTED_FOLDERS_GUIDE = {
  id: 'nested-folders-tags',
  title: 'Nested folders & tags',
  description:
    'Organize notes in real folders on disk alongside hierarchical #parent/child tags and custom icons.',
  pillar: 'notes',
  guide: '/features/organize-notes-in-nested-folders'
} satisfies AllFeatureItem

export const ORGANIZE_WITH_TAGS_GUIDE = {
  id: 'organize-notes-with-tags',
  title: 'Organize notes with tags',
  description:
    'Find desktop notes that share a tag across folders, then narrow the results with a second tag.',
  pillar: 'notes',
  guide: '/features/organize-notes-with-tags'
} satisfies AllFeatureItem
