import type { AllFeatureItem } from './all-features-data'

export const DAILY_JOURNAL_GUIDE: AllFeatureItem = {
  id: 'daily-journal',
  title: 'Daily journal',
  description:
    'Write a daily journal entry in your vault and return to the saved Markdown page by date.',
  pillar: 'journal',
  guide: '/features/write-a-daily-journal-entry'
}

export const MOVE_A_BLOCK_TO_ANOTHER_JOURNAL_DAY_GUIDE: AllFeatureItem = {
  id: 'move-a-block-to-another-journal-day',
  title: 'Move a block to another journal day',
  description: 'Send an unfinished checklist item or another block to a different day on desktop.',
  pillar: 'journal',
  guide: '/features/move-a-block-to-another-journal-day'
}

export const TRACK_HABITS_WITH_JOURNAL_PROPERTIES_GUIDE: AllFeatureItem = {
  id: 'track-habits-with-journal-properties',
  title: 'Track habits with journal properties',
  description: 'Log a habit in Journal and open its 13-week history from the property row.',
  pillar: 'journal',
  guide: '/features/track-habits-with-journal-properties'
}
