import { lazyPage } from './lazy-page'

export const journalGuideRoutes = [
  {
    path: '/features/move-a-block-to-another-journal-day',
    Component: lazyPage(
      () => import('@/pages/MoveABlockToAnotherJournalDay'),
      'MoveABlockToAnotherJournalDayPage'
    )
  },
  {
    path: '/features/add-daily-readwise-highlights-to-your-journal',
    Component: lazyPage(
      () => import('@/pages/AddDailyReadwiseHighlightsToYourJournal'),
      'AddDailyReadwiseHighlightsToYourJournalPage'
    )
  }
]
