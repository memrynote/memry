import { lazyPage } from './lazy-page'

export const workspaceGuideRoutes = [
  {
    path: '/features/turn-optional-features-on-or-off',
    Component: lazyPage(
      () => import('@/pages/TurnOptionalFeaturesOnOrOff'),
      'TurnOptionalFeaturesOnOrOffPage'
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
    path: '/features/navigate-with-keyboard-hints',
    Component: lazyPage(
      () => import('@/pages/NavigateWithKeyboardHints'),
      'NavigateWithKeyboardHintsPage'
    )
  },
  {
    path: '/features/work-in-split-panes',
    Component: lazyPage(() => import('@/pages/WorkInSplitPanes'), 'WorkInSplitPanesPage')
  },
  {
    path: '/features/run-a-command-from-the-palette',
    Component: lazyPage(
      () => import('@/pages/RunACommandFromThePalette'),
      'RunACommandFromThePalettePage'
    )
  }
]
