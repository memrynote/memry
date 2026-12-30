import { lazyPage } from './lazy-page'

export const noteReminderGuideRoute = {
  path: '/features/set-a-reminder-on-a-note',
  Component: lazyPage(() => import('@/pages/SetAReminderOnANote'), 'SetAReminderOnANotePage')
}
