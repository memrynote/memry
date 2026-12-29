import { lazyPage } from './lazy-page'
import { searchGuideMeta } from './search-guide-meta'

export const searchGuideRoutes = [
  {
    path: '/features/search-inside-pdfs-and-images',
    Component: lazyPage(
      () => import('@/pages/SearchInsidePdfsAndImages'),
      'SearchInsidePdfsAndImagesPage'
    )
  },
  {
    path: '/features/search-the-full-text-of-your-vault',
    Component: lazyPage(
      () => import('@/pages/SearchTheFullTextOfYourVault'),
      'SearchTheFullTextOfYourVaultPage'
    )
  },
  {
    path: '/features/narrow-search-results-with-filters',
    Component: lazyPage(
      () => import('@/pages/NarrowSearchResultsWithFilters'),
      'NarrowSearchResultsWithFiltersPage'
    )
  },
  {
    path: searchGuideMeta.discoverRelatedNotes.path,
    Component: lazyPage(() => import('@/pages/DiscoverRelatedNotes'), 'DiscoverRelatedNotesPage')
  }
]
