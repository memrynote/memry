import { lazyPage } from './lazy-page'

export const iphoneActionButtonGuideRoute = {
  path: '/features/set-up-an-iphone-action-button-shortcut',
  Component: lazyPage(
    () => import('@/pages/SetUpAnIphoneActionButtonShortcut'),
    'SetUpAnIphoneActionButtonShortcutPage'
  )
}
