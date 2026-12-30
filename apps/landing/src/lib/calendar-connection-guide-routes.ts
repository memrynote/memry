import { icsSubscriptionGuideRoute } from './ics-subscription-guide-route'
import { lazyPage } from './lazy-page'

export const calendarConnectionGuideRoutes = [
  {
    path: '/features/connect-a-caldav-account',
    Component: lazyPage(() => import('@/pages/ConnectACaldavAccount'), 'ConnectACaldavAccountPage')
  },
  {
    path: '/features/connect-google-calendar',
    Component: lazyPage(() => import('@/pages/ConnectGoogleCalendar'), 'ConnectGoogleCalendarPage')
  },
  icsSubscriptionGuideRoute,
  {
    path: '/features/show-calendars-from-your-mac',
    Component: lazyPage(
      () => import('@/pages/ShowCalendarsFromYourMac'),
      'ShowCalendarsFromYourMacPage'
    )
  }
]
