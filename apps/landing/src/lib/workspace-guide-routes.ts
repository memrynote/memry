import { lazyPage } from './lazy-page'

export const workspaceGuideRoutes = [
  {
    path: '/features/create-a-local-markdown-vault',
    Component: lazyPage(
      () => import('@/pages/CreateLocalMarkdownVault'),
      'CreateLocalMarkdownVaultPage'
    )
  },
  {
    path: '/features/open-an-existing-folder-as-a-vault',
    Component: lazyPage(
      () => import('@/pages/OpenAnExistingFolderAsAVault'),
      'OpenAnExistingFolderAsAVaultPage'
    )
  },
  {
    path: '/features/customize-your-home-dashboard',
    Component: lazyPage(
      () => import('@/pages/CustomizeYourHomeDashboard'),
      'CustomizeYourHomeDashboardPage'
    )
  },
  {
    path: '/features/bookmark-frequently-used-items',
    Component: lazyPage(
      () => import('@/pages/BookmarkFrequentlyUsedItems'),
      'BookmarkFrequentlyUsedItemsPage'
    )
  },
  {
    path: '/features/manage-and-pin-tabs',
    Component: lazyPage(() => import('@/pages/ManageAndPinTabs'), 'ManageAndPinTabsPage')
  },
  {
    path: '/features/run-a-command-from-the-palette',
    Component: lazyPage(
      () => import('@/pages/RunACommandFromThePalette'),
      'RunACommandFromThePalettePage'
    )
  },
  {
    path: '/features/turn-optional-features-on-or-off',
    Component: lazyPage(
      () => import('@/pages/TurnOptionalFeaturesOnOrOff'),
      'TurnOptionalFeaturesOnOrOffPage'
    )
  }
]
