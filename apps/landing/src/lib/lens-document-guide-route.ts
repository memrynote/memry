import '@/v2/pages/guides/lens-document-illustration.css'
import { lazyPage } from './lazy-page'

export const lensDocumentGuideRoute = {
  path: '/features/scan-a-paper-document-with-lens',
  Component: lazyPage(
    () => import('@/pages/ScanAPaperDocumentWithLens'),
    'ScanAPaperDocumentWithLensPage'
  )
}
