import { lazyPage } from './lazy-page'

export const csvNotesGuideRoute = {
  path: '/features/turn-csv-rows-into-notes',
  Component: lazyPage(() => import('@/pages/TurnCsvRowsIntoNotes'), 'TurnCsvRowsIntoNotesPage')
}

export const todoistImportGuideRoute = {
  path: '/features/import-tasks-from-todoist',
  Component: lazyPage(() => import('@/pages/ImportTasksFromTodoist'), 'ImportTasksFromTodoistPage')
}
