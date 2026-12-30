import { lazyPage, type PageComponent } from '@/lib/lazy-page'

export const tickTickImportRoute = {
  path: '/features/import-tasks-from-ticktick',
  Component: lazyPage(
    () => import('@/pages/ImportTasksFromTickTick'),
    'ImportTasksFromTickTickPage'
  )
} satisfies { path: string; Component: PageComponent }
