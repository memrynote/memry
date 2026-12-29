import { lazyPage } from './lazy-page'

export const inboxFilingGuideRoutes = [
  {
    path: '/features/process-an-inbox-item',
    Component: lazyPage(() => import('@/pages/ProcessInboxItem'), 'ProcessInboxItemPage')
  },
  {
    path: '/features/choose-a-folder-with-local-ai-suggestions',
    Component: lazyPage(
      () => import('@/pages/ChooseAFolderWithLocalAiSuggestions'),
      'ChooseAFolderWithLocalAiSuggestionsPage'
    )
  },
  {
    path: '/features/process-multiple-captures-together',
    Component: lazyPage(
      () => import('@/pages/ProcessMultipleCapturesTogether'),
      'ProcessMultipleCapturesTogetherPage'
    )
  }
]
