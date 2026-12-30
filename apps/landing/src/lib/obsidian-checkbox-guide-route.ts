import { lazyPage } from './lazy-page'

export const obsidianCheckboxGuideRoute = {
  path: '/features/convert-obsidian-checkboxes-to-tasks',
  Component: lazyPage(
    () => import('@/pages/ConvertObsidianCheckboxesToTasks'),
    'ConvertObsidianCheckboxesToTasksPage'
  )
}
