import { lazyPage } from './lazy-page'

export const keyboardHintsGuideRoute = {
  path: '/features/navigate-with-keyboard-hints',
  Component: lazyPage(
    () => import('@/pages/NavigateWithKeyboardHints'),
    'NavigateWithKeyboardHintsPage'
  )
}
