import { lazyPage } from './lazy-page'

export const keyboardShortcutsGuideRoute = {
  path: '/features/customize-keyboard-shortcuts',
  Component: lazyPage(
    () => import('@/pages/CustomizeKeyboardShortcuts'),
    'CustomizeKeyboardShortcutsPage'
  )
}
