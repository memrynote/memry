import { lazyPage } from './lazy-page'

export const csvNotesGuideRoute = {
  path: '/features/turn-csv-rows-into-notes',
  Component: lazyPage(() => import('@/pages/TurnCsvRowsIntoNotes'), 'TurnCsvRowsIntoNotesPage')
}

export const oneNoteImportGuideRoute = {
  path: '/features/import-from-onenote',
  Component: lazyPage(() => import('@/pages/ImportFromOneNote'), 'ImportFromOneNotePage')
}

export const raindropImportGuideRoute = {
  path: '/features/import-from-raindrop',
  Component: lazyPage(() => import('@/pages/ImportFromRaindrop'), 'ImportFromRaindropPage')
}

export const todoistImportGuideRoute = {
  path: '/features/import-tasks-from-todoist',
  Component: lazyPage(() => import('@/pages/ImportTasksFromTodoist'), 'ImportTasksFromTodoistPage')
}
