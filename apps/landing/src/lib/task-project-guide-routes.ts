import { lazyPage } from '@/lib/lazy-page'

export const taskProjectGuideRoutes = [
  {
    path: '/features/link-a-task-to-a-note',
    Component: lazyPage(() => import('@/pages/LinkTaskToNote'), 'LinkTaskToNotePage')
  },
  {
    path: '/features/create-a-task-inside-a-note',
    Component: lazyPage(
      () => import('@/pages/CreateATaskInsideANote'),
      'CreateATaskInsideANotePage'
    )
  },
  {
    path: '/features/break-a-task-into-subtasks',
    Component: lazyPage(
      () => import('@/pages/BreakATaskIntoSubtasks'),
      'BreakATaskIntoSubtasksPage'
    )
  },
  {
    path: '/features/build-and-save-a-task-filter',
    Component: lazyPage(
      () => import('@/pages/BuildAndSaveATaskFilter'),
      'BuildAndSaveATaskFilterPage'
    )
  },
  {
    path: '/features/choose-a-default-project',
    Component: lazyPage(() => import('@/pages/ChooseADefaultProject'), 'ChooseADefaultProjectPage')
  },
  {
    path: '/features/group-and-sort-tasks',
    Component: lazyPage(() => import('@/pages/GroupAndSortTasks'), 'GroupAndSortTasksPage')
  },
  {
    path: '/features/set-up-a-recurring-task',
    Component: lazyPage(() => import('@/pages/SetUpARecurringTask'), 'SetUpARecurringTaskPage')
  },
  {
    path: '/features/update-multiple-tasks-at-once',
    Component: lazyPage(
      () => import('@/pages/UpdateMultipleTasksAtOnce'),
      'UpdateMultipleTasksAtOncePage'
    )
  },
  {
    path: '/features/customize-project-statuses',
    Component: lazyPage(
      () => import('@/pages/CustomizeProjectStatuses'),
      'CustomizeProjectStatusesPage'
    )
  },
  {
    path: '/features/review-a-project-in-the-project-hub',
    Component: lazyPage(
      () => import('@/pages/ReviewAProjectInTheProjectHub'),
      'ReviewAProjectInTheProjectHubPage'
    )
  }
]
