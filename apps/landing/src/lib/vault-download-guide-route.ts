import { lazyPage } from './lazy-page'

export const vaultDownloadGuideRoute = {
  path: '/features/choose-which-vaults-to-download-on-a-new-device',
  Component: lazyPage(() => import('@/pages/ChooseVaultsToDownload'), 'ChooseVaultsToDownloadPage')
}
