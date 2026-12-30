import { lazyPage } from '@/lib/lazy-page'

export const cloudAiProviderGuideRoute = {
  path: '/features/connect-a-cloud-ai-provider',
  Component: lazyPage(
    () => import('@/pages/ConnectACloudAiProvider'),
    'ConnectACloudAiProviderPage'
  )
}
