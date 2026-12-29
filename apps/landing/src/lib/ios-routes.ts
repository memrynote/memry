import { lazyPage } from './lazy-page'

export const iosRoutes = [
  { path: '/ios-beta', Component: lazyPage(() => import('@/pages/IosBeta'), 'IosBetaPage') },
  { path: '/tablet', Component: lazyPage(() => import('@/pages/Tablet'), 'TabletPage') },
  {
    path: '/features/capture-editable-text-with-lens',
    Component: lazyPage(
      () => import('@/pages/CaptureEditableTextWithLens'),
      'CaptureEditableTextWithLensPage'
    )
  }
]
