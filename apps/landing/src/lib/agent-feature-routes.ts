import { lazyPage } from './lazy-page'

export const agentFeatureRoutes = [
  {
    path: '/features/ai-agent',
    Component: lazyPage(() => import('@/pages/AIAgent'), 'AIAgentFeaturePage')
  },
  {
    path: '/features/start-an-agent-chat',
    Component: lazyPage(() => import('@/pages/StartAnAgentChat'), 'StartAnAgentChatPage')
  },
  {
    path: '/features/run-a-local-ai-model-with-ollama',
    Component: lazyPage(
      () => import('@/pages/RunALocalAiModelWithOllama'),
      'RunALocalAiModelWithOllamaPage'
    )
  }
]
