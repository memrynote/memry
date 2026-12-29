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
    path: '/features/download-additional-ocr-languages',
    Component: lazyPage(
      () => import('@/pages/DownloadAdditionalOcrLanguages'),
      'DownloadAdditionalOcrLanguagesPage'
    )
  },
  {
    path: '/features/search-by-meaning',
    Component: lazyPage(() => import('@/pages/SearchByMeaning'), 'SearchByMeaningPage')
  },
  {
    path: searchGuideMeta.discoverRelatedNotes.path,
    Component: lazyPage(() => import('@/pages/DiscoverRelatedNotes'), 'DiscoverRelatedNotesPage')
  },
  {
    path: '/features/use-an-agent-from-your-terminal',
    Component: lazyPage(
      () => import('@/pages/UseAnAgentFromYourTerminal'),
      'UseAnAgentFromYourTerminalPage'
    )
  }
]
