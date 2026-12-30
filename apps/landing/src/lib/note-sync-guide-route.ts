import { lazyPage } from './lazy-page'

export const noteSyncGuideRoute = {
  path: '/features/check-whether-a-note-has-synced',
  Component: lazyPage(
    () => import('@/pages/CheckWhetherANoteHasSynced'),
    'CheckWhetherANoteHasSyncedPage'
  )
}
