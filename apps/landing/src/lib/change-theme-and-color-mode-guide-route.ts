import { lazyPage } from './lazy-page'

export const changeThemeAndColorModeGuideRoute = {
  path: '/features/change-the-theme-and-color-mode',
  Component: lazyPage(
    () => import('@/pages/ChangeTheThemeAndColorMode'),
    'ChangeTheThemeAndColorModePage'
  )
}
