import { lazyPage } from './lazy-page'

export const csvImportRoute = {
  path: '/features/turn-csv-rows-into-notes',
  Component: lazyPage(() => import('@/pages/TurnCsvRowsIntoNotes'), 'TurnCsvRowsIntoNotesPage')
}

export const raindropImportRoute = {
  path: '/features/import-from-raindrop',
  Component: lazyPage(() => import('@/pages/ImportFromRaindrop'), 'ImportFromRaindropPage')
}

export const oneNoteImportRoute = {
  path: '/features/import-from-onenote',
  Component: lazyPage(() => import('@/pages/ImportFromOneNote'), 'ImportFromOneNotePage')
}

export const noteFileGuideRoutes = [
  {
    path: '/features/restore-an-earlier-version-of-a-note',
    Component: lazyPage(
      () => import('@/pages/RestoreAnEarlierVersionOfANote'),
      'RestoreAnEarlierVersionOfANotePage'
    )
  },
  {
    path: '/features/convert-obsidian-checkboxes-to-tasks',
    Component: lazyPage(
      () => import('@/pages/ConvertObsidianCheckboxesToTasks'),
      'ConvertObsidianCheckboxesToTasksPage'
    )
  },
  {
    path: '/features/export-a-note-as-markdown-with-the-cli',
    Component: lazyPage(
      () => import('@/pages/ExportANoteAsMarkdownWithTheCli'),
      'ExportANoteAsMarkdownWithTheCliPage'
    )
  },
  {
    path: '/features/export-a-note-to-pdf',
    Component: lazyPage(() => import('@/pages/ExportANoteToPdf'), 'ExportANoteToPdfPage')
  },
  {
    path: '/features/organize-notes-in-nested-folders',
    Component: lazyPage(
      () => import('@/pages/OrganizeNotesInNestedFolders'),
      'OrganizeNotesInNestedFoldersPage'
    )
  },
  {
    path: '/features/link-two-notes',
    Component: lazyPage(() => import('@/pages/LinkTwoNotes'), 'LinkTwoNotesPage')
  },
  {
    path: '/features/link-to-a-specific-heading',
    Component: lazyPage(
      () => import('@/pages/LinkToASpecificHeading'),
      'LinkToASpecificHeadingPage'
    )
  },
  {
    path: '/features/use-memrynote-from-the-command-line',
    Component: lazyPage(
      () => import('@/pages/UseMemryNoteFromTheCommandLine'),
      'UseMemryNoteFromTheCommandLinePage'
    )
  }
]
