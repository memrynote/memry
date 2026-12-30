import { lazyPage } from './lazy-page'

export const todoistImportGuideRoute = {
  path: '/features/import-tasks-from-todoist',
  Component: lazyPage(() => import('@/pages/ImportTasksFromTodoist'), 'ImportTasksFromTodoistPage')
}
