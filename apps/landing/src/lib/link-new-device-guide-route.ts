import { lazyPage } from './lazy-page'
import { syncMeta } from './sync-meta'

export const linkNewDeviceGuideRoute = {
  path: syncMeta.linkNewDeviceWithQrCode.path,
  Component: lazyPage(
    () => import('@/pages/LinkANewDeviceWithAQRCode'),
    'LinkANewDeviceWithAQRCodePage'
  )
}
