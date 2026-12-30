import type { AllFeatureItem } from './all-features-data'

export const FIND_NOTE_GUIDES = [
  {
    id: 'find-and-repair-broken-links',
    title: 'Find and repair broken links',
    description:
      'Spot an unresolved wiki link in a desktop note and point it at the note you meant to open.',
    pillar: 'notes',
    guide: '/features/find-and-repair-broken-links'
  },
  {
    id: 'find-text-in-the-current-note',
    title: 'Find text in the current note',
    description: 'Highlight a word or phrase and jump between matches in the open desktop note.',
    pillar: 'notes',
    guide: '/features/find-text-in-the-current-note'
  },
  {
    id: 'find-unlinked-mentions',
    title: 'Find unlinked mentions',
    description: 'Find plain-text mentions of a note and turn them into wiki links.',
    pillar: 'notes',
    guide: '/features/find-unlinked-mentions'
  }
] satisfies readonly AllFeatureItem[]
