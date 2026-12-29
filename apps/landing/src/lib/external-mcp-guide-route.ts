import { lazyPage } from './lazy-page'

export const externalMcpGuideRoute = {
  path: '/features/connect-an-external-client-over-mcp',
  Component: lazyPage(
    () => import('@/pages/ConnectAnExternalClientOverMcp'),
    'ConnectAnExternalClientOverMcpPage'
  )
}
