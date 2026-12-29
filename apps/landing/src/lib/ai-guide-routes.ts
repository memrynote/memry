import { lazyPage } from './lazy-page'

export const aiGuideRoutes = [
  {
    path: '/features/ai-agent',
    Component: lazyPage(() => import('@/pages/AIAgent'), 'AIAgentFeaturePage')
  },
  {
    path: '/features/run-a-local-ai-model-with-ollama',
    Component: lazyPage(
      () => import('@/pages/RunALocalAiModelWithOllama'),
      'RunALocalAiModelWithOllamaPage'
    )
  }
]
