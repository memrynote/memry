import { lazyPage } from './lazy-page'

export const icsSubscriptionGuideRoute = {
  path: '/features/subscribe-to-an-ics-calendar',
  Component: lazyPage(
    () => import('@/pages/SubscribeToAnIcsCalendar'),
    'SubscribeToAnIcsCalendarPage'
  )
}
