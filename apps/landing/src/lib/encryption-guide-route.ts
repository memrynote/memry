import { lazyPage } from './lazy-page'
import { securityPageMeta } from './security-page-meta'

export const encryptionGuideRoute = {
  path: securityPageMeta.understandWhatEncryptionProtects.path,
  Component: lazyPage(
    () => import('@/pages/UnderstandWhatEncryptionProtects'),
    'UnderstandWhatEncryptionProtectsPage'
  )
}
