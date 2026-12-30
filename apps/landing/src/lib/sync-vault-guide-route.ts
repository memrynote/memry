import { lazyPage } from './lazy-page'

export const syncVaultGuideRoute = {
  path: '/features/sync-a-vault-across-devices',
  Component: lazyPage(
    () => import('@/pages/SyncAVaultAcrossDevices'),
    'SyncAVaultAcrossDevicesPage'
  )
}
