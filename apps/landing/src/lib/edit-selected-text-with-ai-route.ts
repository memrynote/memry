import { lazyPage } from './lazy-page'

export const editSelectedTextWithAiRoute = {
  path: '/features/edit-selected-text-with-ai',
  Component: lazyPage(() => import('@/pages/EditSelectedTextWithAi'), 'EditSelectedTextWithAiPage')
}
