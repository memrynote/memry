import { lazyPage } from './lazy-page'

export const importHighlightsFromReadwiseGuideRoute = {
  path: '/features/import-highlights-from-readwise',
  Component: lazyPage(
    () => import('@/pages/ImportHighlightsFromReadwise'),
    'ImportHighlightsFromReadwisePage'
  )
}
