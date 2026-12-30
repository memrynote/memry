import { lazyPage } from './lazy-page'

export const customPromptGuideRoute = {
  path: '/features/run-a-custom-prompt-on-selected-text',
  Component: lazyPage(
    () => import('@/pages/RunACustomPromptOnSelectedText'),
    'RunACustomPromptOnSelectedTextPage'
  )
}
