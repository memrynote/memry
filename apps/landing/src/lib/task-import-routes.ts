import { lazyPage, type PageComponent } from '@/lib/lazy-page'

const tickTickImportRoute = {
  path: '/features/import-tasks-from-ticktick',
  Component: lazyPage(
    () => import('@/pages/ImportTasksFromTickTick'),
    'ImportTasksFromTickTickPage'
  )
} satisfies { path: string; Component: PageComponent }

const todoistImportRoute = {
  path: '/features/import-tasks-from-todoist',
  Component: lazyPage(() => import('@/pages/ImportTasksFromTodoist'), 'ImportTasksFromTodoistPage')
} satisfies { path: string; Component: PageComponent }

export const taskImportRoutes = [tickTickImportRoute, todoistImportRoute] as const
